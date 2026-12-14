package api

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httputil"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/LUKER2DW/sentinela/internal/auth"
	"github.com/LUKER2DW/sentinela/internal/config"
	"github.com/LUKER2DW/sentinela/internal/store"
)

// Stream ticket kinds: "main" and "sub" watch; "talk" also sends the
// microphone to the camera's speaker.
const (
	streamMain = "main"
	streamSub  = "sub"
	streamTalk = "talk"
)

// streamTicket issues a single-use, 60 s ticket for one camera stream.
// Talking plays sound through the camera's speaker: an operator's right, so
// only operators get a talk ticket, and only the talk stream can reach the
// speaker (config.WriteGo2RTC). Whatever a viewer's client offers to send
// on a watching stream has nowhere to go.
func (s *Server) streamTicket(w http.ResponseWriter, r *http.Request) {
	cam := s.camera(w, r)
	if cam == nil {
		return
	}
	stream := r.URL.Query().Get("stream")
	switch stream {
	case streamMain, streamSub:
	case streamTalk:
		if !auth.RoleAtLeast(userFrom(r).Role, auth.RoleOperator) {
			writeErr(w, http.StatusForbidden, "talking through the camera needs an operator account")
			return
		}
		if !cam.HasTalk() {
			writeErr(w, http.StatusNotFound, "this camera has no speaker")
			return
		}
	default:
		stream = streamMain
	}
	if src := go2rtcSource(auth.Ticket{CameraID: cam.ID, Stream: stream}); s.Cfg.Go2RTCStreamOff(src) {
		writeErr(w, http.StatusConflict, fmt.Sprintf("live view of this stream is off: go2rtc stream %q would be shared with another camera; give one of them a new id", src))
		return
	}
	if s.refuseCooledDown(w, userFrom(r).ID) {
		return
	}
	tok, exp, err := s.tickets.Issue(userFrom(r).ID, cam.ID, stream)
	if err != nil {
		w.Header().Set("Retry-After", "10")
		writeErr(w, http.StatusTooManyRequests, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"url":     "/stream/ws?ticket=" + tok,
		"expires": exp.UTC(),
	})
}

// refuseCooledDown answers 429 while the account may not open live streams
// (livemedia.go: it made go2rtc restart again and again).
func (s *Server) refuseCooledDown(w http.ResponseWriter, user int64) bool {
	wait := s.live.coolDown(user)
	if wait <= 0 {
		return false
	}
	w.Header().Set("Retry-After", strconv.Itoa(int(wait.Seconds())+1))
	writeErr(w, http.StatusTooManyRequests, fmt.Sprintf("live view is paused for this account for %d min: its streams had to be cut by force again and again", int(wait.Minutes())+1))
	return true
}

// go2rtcSource is the go2rtc stream a ticket opens.
func go2rtcSource(tk auth.Ticket) string {
	switch tk.Stream {
	case streamSub:
		return tk.CameraID + config.Go2RTCSubSuffix
	case streamTalk:
		return tk.CameraID + config.Go2RTCTalkSuffix
	}
	return tk.CameraID
}

// streamAllowed reports whether u may still use a ticket's stream: the
// camera is visible to them and, for talk, they are still an operator.
func streamAllowed(u *store.User, tk auth.Ticket) bool {
	if u == nil || !u.CanSee(tk.CameraID) {
		return false
	}
	return tk.Stream != streamTalk || auth.RoleAtLeast(u.Role, auth.RoleOperator)
}

// streamWS validates a ticket and proxies the WebSocket to go2rtc (loopback).
// The browser never learns the go2rtc address or any camera credential.
func (s *Server) streamWS(w http.ResponseWriter, r *http.Request) {
	tk, ok := s.tickets.Redeem(r.URL.Query().Get("ticket"))
	if !ok || tk.UserID != userFrom(r).ID {
		writeErr(w, http.StatusForbidden, "invalid or expired stream ticket")
		return
	}
	// The ticket may be up to 60 s old: the camera (and, for talk, the
	// role) must still be allowed now.
	if !streamAllowed(userFrom(r), tk) {
		writeErr(w, http.StatusForbidden, "invalid or expired stream ticket")
		return
	}
	src := go2rtcSource(tk)
	// The WebSocket outlives this check: re-read the session while it is open
	// and cancel the proxied request (which closes both sides) once the user is
	// signed out, revoked, disabled or no longer allowed to see the camera.
	// A WebRTC consumer can outlive the WebSocket: the live media guard
	// (livemedia.go) follows it by its tag.
	sess := r
	allowed := func(ctx context.Context) bool {
		u, ok := s.reloadUser(ctx, sess)
		return ok && streamAllowed(u, tk)
	}
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	tag, closed, err := s.live.open(tk.UserID, userFrom(r).Username, allowed, cancel)
	switch {
	case errors.Is(err, errLiveCoolDown):
		s.refuseCooledDown(w, tk.UserID)
		return
	case err != nil:
		writeErr(w, http.StatusServiceUnavailable, "too many live streams; try again shortly")
		return
	}
	defer closed()
	r = r.WithContext(ctx)
	go func() {
		t := time.NewTicker(streamRecheckEvery())
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				if !allowed(ctx) {
					cancel()
					s.live.revoke(tag)
					return
				}
			}
		}
	}()
	target := *s.go2rtc
	proxy := &httputil.ReverseProxy{
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.Out.URL.Scheme = target.Scheme
			pr.Out.URL.Host = target.Host
			pr.Out.URL.Path = "/api/ws"
			pr.Out.URL.RawQuery = "src=" + src
			pr.Out.Host = target.Host
			// go2rtc sees a same-host, cookie-less local client, named by
			// the stream's tag (it keeps it on the consumer it creates).
			pr.Out.Header.Del("Origin")
			pr.Out.Header.Del("Cookie")
			s.go2rtcAuth(pr.Out)
			pr.Out.Header.Set("User-Agent", liveTagPrefix+tag)
		},
		// A wrong or missing go2rtc password must not make the browser ask for one.
		ModifyResponse: func(resp *http.Response) error {
			resp.Header.Del("Www-Authenticate")
			return nil
		},
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, err error) {
			s.Log.Warn("go2rtc proxy error", "err", err)
			writeErr(w, http.StatusBadGateway, "live media service unavailable")
		},
	}
	proxy.ServeHTTP(w, r)
}

func parseRange(r *http.Request, maxSpan time.Duration) (time.Time, time.Time, error) {
	q := r.URL.Query()
	from, err1 := time.Parse(time.RFC3339, q.Get("from"))
	to, err2 := time.Parse(time.RFC3339, q.Get("to"))
	if err1 != nil || err2 != nil || !to.After(from) {
		return time.Time{}, time.Time{}, errors.New("from/to must be RFC 3339 with to > from")
	}
	if to.Sub(from) > maxSpan {
		return time.Time{}, time.Time{}, fmt.Errorf("range too long (max %s)", maxSpan)
	}
	return from.UTC(), to.UTC(), nil
}

func (s *Server) timeline(w http.ResponseWriter, r *http.Request) {
	cam := s.camera(w, r)
	if cam == nil {
		return
	}
	from, to, err := parseRange(r, 8*24*time.Hour)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	segs, err := s.Store.SegmentsBetween(r.Context(), cam.ID, from, to)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "database error")
		return
	}
	// Events overlapping the window: look back 10 min for long events.
	events, err := s.Store.EventsBetween(r.Context(), cam.ID, from.Add(-10*time.Minute), to, 5000)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "database error")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"segments": segs, "events": events})
}

func (s *Server) segmentFile(w http.ResponseWriter, r *http.Request) (*store.Segment, string) {
	id, err := strconv.ParseInt(r.PathValue("seg"), 10, 64)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "bad segment id")
		return nil, ""
	}
	seg, err := s.Store.SegmentByID(r.Context(), id)
	if err != nil || !s.canSee(r, seg.CameraID) {
		writeErr(w, http.StatusNotFound, "segment not found")
		return nil, ""
	}
	return seg, s.segmentPath(seg.Path)
}

func (s *Server) segmentPath(rel string) string {
	root := filepath.Join(s.Cfg.DataDir, "recordings")
	p := filepath.Join(root, filepath.FromSlash(rel))
	if !strings.HasPrefix(p, root+string(filepath.Separator)) {
		return "" // defence in depth against a tampered DB row
	}
	if linkLeaves(root, p) {
		return "" // a link the recorder planted (segfile.go)
	}
	return p
}

func (s *Server) recording(w http.ResponseWriter, r *http.Request) {
	seg, path := s.segmentFile(w, r)
	if seg == nil {
		return
	}
	f, err := s.openSegment(seg.Path)
	if err != nil || path == "" {
		writeErr(w, http.StatusNotFound, "file missing")
		return
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "stat failed")
		return
	}
	w.Header().Set("Content-Type", "video/mp4")
	w.Header().Set("Cache-Control", "private, max-age=60")
	// ?at=seconds: start at the keyframe before that instant, so the player
	// does not download what comes before it.
	// ?at=seconds&gop=1: the timeline's hover preview, just the keyframe at
	// that instant (video track only, built once and kept in memory), or
	// the whole keyframe group when the fragment cannot be trimmed.
	if at, err := strconv.ParseFloat(r.URL.Query().Get("at"), 64); err == nil && r.URL.Query().Get("gop") == "1" && at >= 0 && at < 86400 {
		if idx, err := s.segs.index(path, f, info.Size(), info.ModTime()); err == nil {
			d := time.Duration(at * float64(time.Second))
			w.Header().Set("Cache-Control", "private, max-age=3600")
			if b, done, err := s.segs.preview(r.Context(), path, f, idx, d); err == nil {
				defer done()
				http.ServeContent(w, r, filepath.Base(path), info.ModTime(), bytes.NewReader(b))
				return
			}
			if r.Context().Err() != nil {
				return
			}
			if rs, _ := idx.GOP(f, d); rs != nil {
				http.ServeContent(w, r, filepath.Base(path), info.ModTime(), rs)
				return
			}
		}
		// Never the whole segment for a preview.
		w.Header().Set("Cache-Control", "no-store")
		writeErr(w, http.StatusNotFound, "no preview for this segment")
		return
	}
	// Playback, from ?at or the start: served with a fragment index so the
	// player does not read the whole file before the first frame.
	if at, err := strconv.ParseFloat(r.URL.Query().Get("at"), 64); err != nil || at >= 0 && at < 86400 {
		if idx, err := s.segs.index(path, f, info.Size(), info.ModTime()); err == nil {
			if rs, _, _ := idx.Splice(f, time.Duration(max(at, 0)*float64(time.Second))); rs != nil {
				http.ServeContent(w, r, filepath.Base(path), info.ModTime(), rs)
				return
			}
		}
	}
	http.ServeContent(w, r, filepath.Base(path), info.ModTime(), f)
}

func (s *Server) protectSegment(w http.ResponseWriter, r *http.Request) {
	seg, _ := s.segmentFile(w, r)
	if seg == nil {
		return
	}
	var body struct {
		Protected bool `json:"protected"`
	}
	if err := readJSON(r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if !body.Protected {
		if err := s.Store.SetSegmentProtected(r.Context(), seg.ID, false); err != nil {
			writeErr(w, http.StatusInternalServerError, "database error")
			return
		}
		s.audit(r, "segment.protect", strconv.FormatInt(seg.ID, 10), true, "false")
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
		return
	}
	// Protected footage is never freed by retention while anything else is
	// left: it is capped as a share of the recordings disk, per camera and
	// in total, so it can neither fill the disk nor push other cameras'
	// recordings out (config: recording.max_protected_*).
	rec := s.Cfg.Recording
	d, err := s.diskUsage(filepath.Join(s.Cfg.DataDir, "recordings"))
	if err != nil || d.Total == 0 {
		writeErr(w, http.StatusServiceUnavailable, "the recordings disk cannot be checked right now")
		return
	}
	camCap := int64(d.Total / 100 * uint64(rec.MaxProtectedCameraPercent))
	totalCap := int64(d.Total / 100 * uint64(rec.MaxProtectedPercent))
	if s.Cfg.Camera(seg.CameraID) == nil {
		writeErr(w, http.StatusConflict, "the camera of this recording was removed; its recordings are no longer protected")
		return
	}
	configured := make([]string, 0, len(s.Cfg.Cameras))
	for _, c := range s.Cfg.Cameras {
		configured = append(configured, c.ID)
	}
	err = s.Store.ProtectSegmentWithin(r.Context(), seg.ID, camCap, totalCap, configured)
	s.audit(r, "segment.protect", strconv.FormatInt(seg.ID, 10), err == nil, "true")
	switch {
	case errors.Is(err, store.ErrProtectLimit):
		writeErr(w, http.StatusConflict, fmt.Sprintf("protected recordings are limited to %d%% of the disk per camera and %d%% in total; unprotect older clips first",
			rec.MaxProtectedCameraPercent, rec.MaxProtectedPercent))
		return
	case err != nil:
		writeErr(w, http.StatusInternalServerError, "database error")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// export assembles a finalized, copy-only MP4 of [from, to) before sending it.
func (s *Server) export(w http.ResponseWriter, r *http.Request) {
	cam := s.camera(w, r)
	if cam == nil {
		return
	}
	from, to, err := parseRange(r, 30*time.Minute)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	segs, err := s.Store.SegmentsBetween(r.Context(), cam.ID, from, to)
	if err != nil || len(segs) == 0 {
		writeErr(w, http.StatusNotFound, "no recording in this range")
		return
	}
	select {
	case s.exportSem <- struct{}{}:
		defer func() { <-s.exportSem }()
	default:
		writeErr(w, http.StatusTooManyRequests, "other exports are running, try again shortly")
		return
	}
	var list strings.Builder
	var sourceBytes uint64
	var offset time.Duration
	for _, seg := range segs {
		p := s.segmentPath(seg.Path)
		if p == "" {
			continue
		}
		if list.Len() == 0 {
			offset = max(from.Sub(seg.Start), 0)
		}
		sourceBytes += uint64(max(seg.Bytes, 0))
		fmt.Fprintf(&list, "file '%s'\n", strings.ReplaceAll(filepath.ToSlash(p), "'", `'\''`))
	}
	if list.Len() == 0 {
		writeErr(w, http.StatusNotFound, "no recording in this range")
		return
	}
	// /tmp in the deployment is RAM-backed. Keep the complete clip on the
	// recordings disk and leave room for concurrent exports and recording.
	work, err := s.newExportWork()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "temp file failed")
		return
	}
	defer os.RemoveAll(work)
	if d, err := s.diskUsage(work); err == nil && d.Total > 0 && sourceBytes > d.Free/uint64(cap(s.exportSem)+1) {
		writeErr(w, http.StatusInsufficientStorage, "not enough space to prepare the export")
		return
	}
	input := filepath.Join(work, "concat.txt")
	output := filepath.Join(work, "clip.mp4")
	if err := os.WriteFile(input, []byte(list.String()), 0o600); err != nil {
		writeErr(w, http.StatusInternalServerError, "temp file failed")
		return
	}
	args := []string{"-nostdin", "-hide_banner", "-loglevel", "error", "-xerror", "-abort_on", "empty_output_stream",
		"-f", "concat", "-safe", "0",
		"-ss", fmt.Sprintf("%.3f", offset.Seconds()), "-i", input,
		"-t", fmt.Sprintf("%.3f", to.Sub(from).Seconds()),
		"-map", "0:v:0", "-map", "0:a?", "-c", "copy", "-movflags", "+faststart", output}
	ctx, cancel := context.WithTimeout(r.Context(), exportMaxTime)
	defer cancel()
	detail := from.Format(time.RFC3339) + "/" + to.Sub(from).String()
	if err := exec.CommandContext(ctx, s.FFmpeg, args...).Run(); err != nil {
		if r.Context().Err() == nil {
			s.Log.Warn("export failed", "err", err)
			s.audit(r, "recording.export", cam.ID, false, detail)
			writeErr(w, http.StatusInternalServerError, "could not prepare the recording")
		}
		return
	}
	name := fmt.Sprintf("%s_%s.mp4", cam.ID, from.Local().Format("20060102-150405"))
	s.audit(r, "recording.export", cam.ID, true, detail)
	serveFinalMP4(w, r.WithContext(ctx), output, name)
}

func serveFinalMP4(w http.ResponseWriter, r *http.Request, path, name string) {
	f, err := os.Open(path)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "could not open the prepared recording")
		return
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || info.Size() == 0 {
		writeErr(w, http.StatusInternalServerError, "could not read the prepared recording")
		return
	}
	w.Header().Set("Content-Type", "video/mp4")
	w.Header().Set("Content-Disposition", `attachment; filename="`+name+`"`)
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Length", strconv.FormatInt(info.Size(), 10))
	if r.Method == http.MethodHead {
		return
	}
	// This file is rebuilt for each request. Send it whole so a retry cannot
	// splice bytes from two different exports if the available segments change.
	iw := newIdleWriter(w, streamWriteIdle, nil)
	iw.limit, _ = r.Context().Deadline()
	defer iw.Close()
	_, _ = io.Copy(iw, f)
}

func (s *Server) exportDir() string { return filepath.Join(s.Cfg.DataDir, "cache", "exports") }

func (s *Server) newExportWork() (string, error) {
	dir := s.exportDir()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", fmt.Errorf("create export directory: %w", err)
	}
	return os.MkdirTemp(dir, "clip-")
}

func pruneExports(dir string, now time.Time) {
	entries, _ := os.ReadDir(dir)
	for _, e := range entries {
		if !e.IsDir() || !strings.HasPrefix(e.Name(), "clip-") {
			continue
		}
		if info, err := e.Info(); err == nil && now.Sub(info.ModTime()) > 2*exportMaxTime {
			_ = os.RemoveAll(filepath.Join(dir, e.Name()))
		}
	}
}

const (
	// streamWriteIdle is how long one write to the client may block.
	streamWriteIdle = 60 * time.Second
	// exportMaxTime caps one export, however slowly the client reads.
	exportMaxTime = time.Hour
)

// idleWriter gives every write to a response its own deadline, so a client
// that stops reading (the connection stays open) makes the write fail instead
// of blocking ffmpeg and the slot it holds for ever. onErr runs on the first
// failed write (it cancels the command).
type idleWriter struct {
	w     http.ResponseWriter
	rc    *http.ResponseController
	idle  time.Duration
	limit time.Time
	onErr func()
}

func newIdleWriter(w http.ResponseWriter, idle time.Duration, onErr func()) *idleWriter {
	return &idleWriter{w: w, rc: http.NewResponseController(w), idle: idle, onErr: onErr}
}

func (d *idleWriter) Write(p []byte) (int, error) {
	// Not supported by every writer (tests): then there is just no deadline.
	deadline := time.Now().Add(d.idle)
	if !d.limit.IsZero() && d.limit.Before(deadline) {
		deadline = d.limit
	}
	_ = d.rc.SetWriteDeadline(deadline)
	n, err := d.w.Write(p)
	if err != nil && d.onErr != nil {
		d.onErr()
	}
	return n, err
}

// Close flushes what is buffered (still under the deadline) and lifts the
// deadline, so it does not linger on a kept-alive connection.
func (d *idleWriter) Close() {
	_ = d.rc.Flush()
	_ = d.rc.SetWriteDeadline(time.Time{})
}
