package api

import (
	"crypto/sha256"
	"crypto/subtle"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"sync"
	"time"

	"github.com/LUKER2DW/sentinela/internal/auth"
)

const (
	tvLoginTTL      = 5 * time.Minute
	tvLoginPoll     = 3 * time.Second
	tvLoginCapacity = 64 // one budget for private paths, another for public ones
)

type tvLogins struct {
	sync.Mutex
	items map[string]*tvLogin
}

type tvLogin struct {
	device     [sha256.Size]byte
	host, zone string
	expires    time.Time
	nextPoll   time.Time
	approvedBy []byte // session hash of the phone that approved the request
	denied     bool
}

var tvCodePattern = regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`)

func tvDisplayCode(id string) string {
	sum := sha256.Sum256([]byte(id))
	return fmt.Sprintf("%X", sum[:3])
}

func (p *tvLogin) matches(r *http.Request, now time.Time) bool {
	return p != nil && now.Before(p.expires) && p.host == effectiveHost(r) && p.zone == zoneFrom(r)
}

// tvLoginStart creates a short-lived request. Only the TV receives the
// redemption secret. The QR carries the approval id and the paired origin.
func (s *Server) tvLoginStart(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	lim, src := s.limitsFor(r)
	if !lim.allowAttempt("tv-login", src) {
		writeErr(w, http.StatusTooManyRequests, "too many TV login requests")
		return
	}
	host, zone := effectiveHost(r), zoneFrom(r)
	origin, err := url.Parse("https://" + host)
	if !isHTTPS(r) || err != nil || len(host) > 255 || origin.Hostname() == "" || origin.User != nil || origin.Host != host || origin.Path != "" || origin.RawQuery != "" || origin.Fragment != "" {
		writeErr(w, http.StatusBadRequest, "TV login needs a valid HTTPS address")
		return
	}
	id, device := auth.NewToken(), auth.NewToken()
	params := url.Values{"path": {"/#/tv-approve?c=" + id}, "origin": {origin.String()}}
	svg, err := qrSVG("sentinela://open?" + params.Encode())
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "could not create the TV login QR code")
		return
	}
	now := time.Now()
	p := &tvLogin{device: sha256.Sum256([]byte(device)), host: host, zone: zone, expires: now.Add(tvLoginTTL), nextPoll: now.Add(tvLoginPoll)}
	s.tvLogins.Lock()
	if s.tvLogins.items == nil {
		s.tvLogins.items = make(map[string]*tvLogin)
	}
	count := 0
	for key, item := range s.tvLogins.items {
		if !now.Before(item.expires) {
			delete(s.tvLogins.items, key)
		} else if PublicZone(item.zone) == PublicZone(zone) {
			count++
		}
	}
	if count >= tvLoginCapacity {
		s.tvLogins.Unlock()
		writeErr(w, http.StatusTooManyRequests, "too many TVs are waiting to sign in")
		return
	}
	s.tvLogins.items[id] = p
	s.tvLogins.Unlock()
	writeJSON(w, http.StatusCreated, map[string]any{
		"id": id, "device": device, "code": tvDisplayCode(id), "qr_svg": svg,
		"interval": int(tvLoginPoll.Seconds()), "expires_in": int(tvLoginTTL.Seconds()),
	})
}

// tvLoginDecision reads or decides a request in the already signed-in phone
// session. The authenticated, CSRF-protected POST is the point of approval.
func (s *Server) tvLoginDecision(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var in struct {
		ID      string `json:"id"`
		Approve *bool  `json:"approve"`
	}
	if err := readJSON(r, &in); err != nil || !tvCodePattern.MatchString(in.ID) {
		writeErr(w, http.StatusBadRequest, "invalid TV login request")
		return
	}
	sess := sessionFrom(r)
	if !isHTTPS(r) || sess == nil || (userFrom(r).TOTP && !sess.MFA) {
		writeErr(w, http.StatusForbidden, "sign in again before approving a TV")
		return
	}
	s.tvLogins.Lock()
	p := s.tvLogins.items[in.ID]
	if !p.matches(r, time.Now()) || p.approvedBy != nil || p.denied {
		s.tvLogins.Unlock()
		writeErr(w, http.StatusGone, "this TV login request is no longer available")
		return
	}
	if in.Approve != nil {
		if *in.Approve {
			p.approvedBy = sess.IDHash
		} else {
			p.denied = true
		}
	}
	s.tvLogins.Unlock()
	writeJSON(w, http.StatusOK, map[string]string{"code": tvDisplayCode(in.ID)})
}

func (s *Server) tvLoginRedeem(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var in struct {
		ID     string `json:"id"`
		Device string `json:"device"`
		Cancel bool   `json:"cancel"`
	}
	if err := readJSON(r, &in); err != nil || !tvCodePattern.MatchString(in.ID) || !tvCodePattern.MatchString(in.Device) {
		writeErr(w, http.StatusBadRequest, "invalid TV login request")
		return
	}
	device := sha256.Sum256([]byte(in.Device))
	now := time.Now()
	s.tvLogins.Lock()
	p := s.tvLogins.items[in.ID]
	if !isHTTPS(r) || !p.matches(r, now) || subtle.ConstantTimeCompare(device[:], p.device[:]) != 1 {
		s.tvLogins.Unlock()
		writeErr(w, http.StatusGone, "this TV login request is no longer available")
		return
	}
	if in.Cancel || p.denied {
		delete(s.tvLogins.items, in.ID)
		s.tvLogins.Unlock()
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if now.Before(p.nextPoll) {
		s.tvLogins.Unlock()
		writeErr(w, http.StatusTooManyRequests, "wait before checking again")
		return
	}
	p.nextPoll = now.Add(tvLoginPoll)
	approved := p.approvedBy
	if approved != nil {
		delete(s.tvLogins.items, in.ID)
	}
	s.tvLogins.Unlock()
	if approved == nil {
		writeJSON(w, http.StatusAccepted, map[string]bool{"pending": true})
		return
	}
	// Revocation, expiration and MFA changes on the phone still apply up to
	// redemption. Consume the request before creating the separate TV cookie.
	sess, u, err := s.Store.SessionByHash(r.Context(), approved)
	if err != nil || u.Disabled || u.Pending || (u.TOTP && !sess.MFA) {
		writeErr(w, http.StatusGone, "this TV login request is no longer available")
		return
	}
	ip := clientIP(r)
	_ = s.Store.Audit(r.Context(), u.ID, u.Username, "login", ip, true, zoneFrom(r)+": TV approved by phone")
	if PublicZone(zoneFrom(r)) {
		go s.alertOutsideLogin(u, ip, zoneFrom(r))
	}
	s.startSession(w, r, u.ID, sess.MFA, true)
}
