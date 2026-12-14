package api

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestTVLoginNeedsApprovalAndRedeemsOnce(t *testing.T) {
	home, srv := newTestServer(t)
	creds := `{"username":"admin","password":"long enough pw"}`
	if status, _, _ := newClient(t, home.URL).do("POST", "/api/setup", creds); status != http.StatusOK {
		t.Fatalf("setup status = %d", status)
	}
	if status, _, _ := newClient(t, home.URL).do("POST", "/api/login/tv/start", ""); status != http.StatusBadRequest {
		t.Fatalf("plain HTTP TV login = %d", status)
	}
	public, _ := newPublicTLS(t, srv, 5*time.Second, 5*time.Second)
	newDevice := func() *client {
		c := newClient(t, public.URL)
		c.hc.Transport = public.Client().Transport
		return c
	}
	phone, tv := newDevice(), newDevice()
	if status, _, _ := phone.do("POST", "/api/login", creds); status != http.StatusOK {
		t.Fatalf("phone login = %d", status)
	}
	const poll = "/api/login/tv/poll"
	const decision = "/api/me/tv-login"
	start := func(c *client) (id, payload string, q map[string]any) {
		t.Helper()
		status, data, _ := c.do("POST", "/api/login/tv/start", "")
		if status != http.StatusCreated || !strings.Contains(fmt.Sprint(data["qr_svg"]), "<svg") {
			t.Fatalf("TV code status %d or missing QR image", status)
		}
		id, _ = data["id"].(string)
		return id, fmt.Sprintf(`{"id":%q,"device":%q}`, id, data["device"]), data
	}
	allowPoll := func(id string) {
		srv.tvLogins.Lock()
		defer srv.tvLogins.Unlock()
		srv.tvLogins.items[id].nextPoll = time.Time{}
	}
	id, payload, q := start(tv)
	approve := fmt.Sprintf(`{"id":%q,"approve":true}`, id)
	if status, _, _ := tv.do("POST", decision, approve); status != http.StatusNotFound {
		t.Fatalf("anonymous approval = %d", status)
	}
	if status, _, _ := tv.do("POST", poll, payload); status != http.StatusTooManyRequests {
		t.Fatalf("early TV poll = %d", status)
	}
	allowPoll(id)
	if status, _, _ := tv.do("POST", poll, payload); status != http.StatusAccepted {
		t.Fatalf("unapproved TV poll = %d", status)
	}
	if status, data, _ := phone.do("POST", decision, fmt.Sprintf(`{"id":%q}`, id)); status != http.StatusOK || data["code"] != q["code"] {
		t.Fatalf("phone code check = %d %v", status, data)
	}
	if status, _, _ := phone.do("POST", decision, approve); status != http.StatusOK {
		t.Fatalf("phone approval = %d", status)
	}
	allowPoll(id)
	if status, _, _ := tv.do("POST", poll, fmt.Sprintf(`{"id":%q,"device":%q}`, id, strings.Repeat("a", 43))); status != http.StatusGone {
		t.Fatalf("incorrect redemption secret = %d", status)
	}
	if status, _, _ := tv.do("POST", poll, payload); status != http.StatusOK {
		t.Fatalf("approved TV login = %d", status)
	}
	if status, _, _ := tv.do("GET", "/api/me", ""); status != http.StatusOK {
		t.Fatalf("TV session = %d", status)
	}
	if status, _, _ := tv.do("POST", poll, payload); status != http.StatusGone {
		t.Fatalf("replayed redemption = %d", status)
	}

	other := newDevice()
	id, payload, _ = start(other)
	if status, _, _ := phone.do("POST", decision, fmt.Sprintf(`{"id":%q,"approve":true}`, id)); status != http.StatusOK {
		t.Fatalf("second phone approval = %d", status)
	}
	phone.do("POST", "/api/logout", "")
	allowPoll(id)
	if status, _, _ := other.do("POST", poll, payload); status != http.StatusGone {
		t.Fatalf("redemption after phone signed out = %d", status)
	}
}
