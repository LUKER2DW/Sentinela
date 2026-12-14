package api

import (
	"bytes"
	"encoding/binary"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/LUKER2DW/sentinela/internal/store"
)

func TestExportFinalizesMP4(t *testing.T) {
	ff, err := exec.LookPath("ffmpeg")
	if err != nil {
		t.Skip("ffmpeg not installed")
	}
	ts, srv := newTestServer(t)
	first := time.Date(2026, 9, 29, 10, 0, 0, 0, time.UTC)
	rel := "cam1/clip.mp4"
	path := srv.segmentPath(rel)
	if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
		t.Fatal(err)
	}
	out, err := exec.Command(ff, "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=160x90:rate=10",
		"-f", "lavfi", "-i", "sine=sample_rate=8000", "-t", "5", "-c:v", "libx264", "-g", "10", "-pix_fmt", "yuv420p", "-c:a", "aac",
		"-movflags", "frag_keyframe+empty_moov+default_base_moof", path).CombinedOutput()
	if err != nil {
		t.Skipf("ffmpeg cannot create test recording: %v %s", err, out)
	}
	sample, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	next := "cam1/next.mp4"
	if err := os.WriteFile(srv.segmentPath(next), sample, 0o600); err != nil {
		t.Fatal(err)
	}
	for i, name := range []string{rel, next} {
		start := first.Add(time.Duration(i) * 5 * time.Second)
		if err := srv.Store.UpsertSegment(t.Context(), store.Segment{
			CameraID: "cam1", Start: start, End: start.Add(5 * time.Second), Path: name, Bytes: int64(len(sample)),
		}); err != nil {
			t.Fatal(err)
		}
	}
	c := newClient(t, ts.URL)
	c.do("POST", "/api/setup", `{"username":"admin","password":"long enough pw"}`)
	url := ts.URL + "/api/cameras/cam1/export?from=" + first.Add(time.Second).Format(time.RFC3339) + "&to=" + first.Add(8*time.Second).Format(time.RFC3339)
	resp, err := c.hc.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != http.StatusOK || resp.Header.Get("Content-Type") != "video/mp4" || resp.ContentLength != int64(len(b)) {
		t.Fatalf("export: HTTP %d, MIME %s, content length %d, body %d bytes", resp.StatusCode, resp.Header.Get("Content-Type"), resp.ContentLength, len(b))
	}
	if !strings.Contains(resp.Header.Get("Content-Disposition"), "attachment;") {
		t.Fatal("export is missing its attachment header")
	}
	if duration := finalMP4Duration(t, b); duration < 6*time.Second || duration > 8*time.Second {
		t.Fatalf("export duration = %s, want about 7 s across two segments", duration)
	}

	if err := os.WriteFile(path, []byte("incomplete recording"), 0o600); err != nil {
		t.Fatal(err)
	}
	failed, err := c.hc.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	failed.Body.Close()
	if failed.StatusCode != http.StatusInternalServerError || failed.Header.Get("Content-Disposition") != "" {
		t.Fatalf("failed export offered a download: HTTP %d, disposition %q", failed.StatusCode, failed.Header.Get("Content-Disposition"))
	}
	if entries, err := os.ReadDir(srv.exportDir()); err != nil || len(entries) != 0 {
		t.Fatalf("temporary export files left behind: %v %v", entries, err)
	}
}

func finalMP4Duration(t *testing.T, b []byte) time.Duration {
	t.Helper()
	moov, mdat, mvhd := bytes.Index(b, []byte("moov")), bytes.Index(b, []byte("mdat")), bytes.Index(b, []byte("mvhd"))
	if moov < 0 || mvhd < moov || mvhd+24 > mdat || bytes.Contains(b, []byte("moof")) {
		t.Fatal("export does not have a finalized movie header before the media data")
	}
	// A short file has a version-zero movie header with a 32-bit duration.
	scale := binary.BigEndian.Uint32(b[mvhd+16 : mvhd+20])
	duration := binary.BigEndian.Uint32(b[mvhd+20 : mvhd+24])
	if b[mvhd+4] != 0 || scale == 0 || duration == 0 {
		t.Fatal("export has no duration in its movie header")
	}
	return time.Duration(duration) * time.Second / time.Duration(scale)
}
