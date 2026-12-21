package server

import (
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/Shivu384/TANDEM/services/api/internal/config"
	mw "github.com/Shivu384/TANDEM/services/api/internal/middleware"
)

func newTestConfig() *config.Config {
	return &config.Config{
		Env:                "development",
		JWTSecret:          []byte("unit-test-secret-that-is-32-bytes-long!!"),
		CORSAllowedOrigins: []string{"http://localhost:3000"},
		AppBaseURL:         "http://localhost:3000",
		CookieSecure:       false,
	}
}

func TestHealthz(t *testing.T) {
	logger := slog.New(slog.NewJSONHandler(io.Discard, nil))
	srv := New(newTestConfig(), logger, nil, nil)
	router := srv.Router()

	req := httptest.NewRequest(http.MethodGet, "/healthz", nil)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected status %d, got %d", http.StatusOK, rec.Code)
	}

	var body map[string]string
	if err := json.NewDecoder(rec.Body).Decode(&body); err != nil {
		t.Fatalf("failed to decode response body: %v", err)
	}
	if body["status"] != "ok" {
		t.Fatalf("expected status %q, got %q", "ok", body["status"])
	}
}

func TestCORSAllowlist(t *testing.T) {
	logger := slog.New(slog.NewJSONHandler(io.Discard, nil))
	srv := New(newTestConfig(), logger, nil, nil)
	router := srv.Router()

	// Allowed preflight
	req := httptest.NewRequest(http.MethodOptions, "/api/v1/workspaces", nil)
	req.Header.Set("Origin", "http://localhost:3000")
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("expected 204 for allowed origin, got %d", rec.Code)
	}
	if got := rec.Header().Get("Access-Control-Allow-Origin"); got != "http://localhost:3000" {
		t.Fatalf("expected echoed ACAO header, got %q", got)
	}

	// Disallowed preflight
	req = httptest.NewRequest(http.MethodOptions, "/api/v1/workspaces", nil)
	req.Header.Set("Origin", "https://evil.example")
	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for disallowed origin, got %d", rec.Code)
	}
}

func TestCSRFProtection(t *testing.T) {
	logger := slog.New(slog.NewJSONHandler(io.Discard, nil))
	srv := New(newTestConfig(), logger, nil, nil)
	router := srv.Router()

	// Cookie present without CSRF header must be rejected with 403
	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/logout", nil)
	req.AddCookie(&http.Cookie{Name: mw.AccessCookieName, Value: "some-cookie"})
	req.AddCookie(&http.Cookie{Name: mw.CSRFCookieName, Value: "csrf-123"})
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 without X-CSRF-Token, got %d", rec.Code)
	}

	// Mismatched CSRF header must be rejected
	req = httptest.NewRequest(http.MethodPost, "/api/v1/auth/logout", nil)
	req.AddCookie(&http.Cookie{Name: mw.AccessCookieName, Value: "some-cookie"})
	req.AddCookie(&http.Cookie{Name: mw.CSRFCookieName, Value: "csrf-123"})
	req.Header.Set(mw.CSRFHeaderName, "wrong")
	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 with mismatched X-CSRF-Token, got %d", rec.Code)
	}
}

func TestPanicRecoveryJSON(t *testing.T) {
	logger := slog.New(slog.NewJSONHandler(io.Discard, nil))
	handler := mw.Recoverer(logger)(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		panic("boom")
	}))
	req := httptest.NewRequest(http.MethodGet, "/boom", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("expected 500, got %d", rec.Code)
	}
	var env map[string]map[string]any
	if err := json.NewDecoder(rec.Body).Decode(&env); err != nil {
		t.Fatalf("decode error envelope: %v", err)
	}
	if env["error"]["code"] != "internal_error" {
		t.Fatalf("expected internal_error code, got %v", env["error"]["code"])
	}
}
