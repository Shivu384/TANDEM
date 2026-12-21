package server

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"os"
	"testing"
	"time"

	"github.com/Shivu384/TANDEM/services/api/internal/auth"
	"github.com/Shivu384/TANDEM/services/api/internal/config"
	"github.com/Shivu384/TANDEM/services/api/internal/db"
	mw "github.com/Shivu384/TANDEM/services/api/internal/middleware"
	"github.com/Shivu384/TANDEM/services/api/migrations"
	"github.com/google/uuid"
	"github.com/redis/go-redis/v9"
)

type testClient struct {
	t      *testing.T
	base   string
	client *http.Client
	jar    *cookiejar.Jar
}

func newTestClient(t *testing.T, base string) *testClient {
	t.Helper()
	jar, err := cookiejar.New(nil)
	if err != nil {
		t.Fatalf("cookiejar: %v", err)
	}
	return &testClient{
		t:      t,
		base:   base,
		client: &http.Client{Jar: jar, Timeout: 10 * time.Second},
		jar:    jar,
	}
}

func (c *testClient) csrfToken() string {
	u, _ := url.Parse(c.base)
	for _, ck := range c.jar.Cookies(u) {
		if ck.Name == mw.CSRFCookieName {
			return ck.Value
		}
	}
	return ""
}

func (c *testClient) cookieValue(path, name string) string {
	u, _ := url.Parse(c.base + path)
	for _, ck := range c.jar.Cookies(u) {
		if ck.Name == name {
			return ck.Value
		}
	}
	return ""
}

func (c *testClient) do(method, path string, body any, headers map[string]string) (*http.Response, []byte) {
	c.t.Helper()
	var r io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			c.t.Fatalf("marshal body: %v", err)
		}
		r = bytes.NewReader(b)
	}
	req, err := http.NewRequest(method, c.base+path, r)
	if err != nil {
		c.t.Fatalf("new request: %v", err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if method != http.MethodGet && method != http.MethodHead && method != http.MethodOptions {
		if tok := c.csrfToken(); tok != "" {
			req.Header.Set(mw.CSRFHeaderName, tok)
		}
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := c.client.Do(req)
	if err != nil {
		c.t.Fatalf("%s %s failed: %v", method, path, err)
	}
	raw, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	return resp, raw
}

func mustDecode[T any](t *testing.T, raw []byte) T {
	t.Helper()
	var out T
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatalf("decode JSON %q: %v", string(raw), err)
	}
	return out
}

func setupIntegrationServer(t *testing.T) (*Server, *httptest.Server, func()) {
	t.Helper()
	dbURL := os.Getenv("TEST_DATABASE_URL")
	redisURL := os.Getenv("TEST_REDIS_URL")
	if dbURL == "" || redisURL == "" {
		t.Skip("TEST_DATABASE_URL and TEST_REDIS_URL must be set to run integration tests")
	}

	if err := db.RunMigrations(migrations.FS, ".", dbURL); err != nil {
		t.Fatalf("run migrations: %v", err)
	}

	ctx := context.Background()
	pool, err := db.OpenPool(ctx, dbURL)
	if err != nil {
		t.Fatalf("open pool: %v", err)
	}
	opts, err := redis.ParseURL(redisURL)
	if err != nil {
		pool.Close()
		t.Fatalf("parse redis url: %v", err)
	}
	rdb := redis.NewClient(opts)
	if err := rdb.Ping(ctx).Err(); err != nil {
		pool.Close()
		t.Fatalf("ping redis: %v", err)
	}

	// Clean slate for deterministic tests.
	_, err = pool.Exec(ctx, `TRUNCATE TABLE activity, notifications, comments, comment_threads, doc_versions, doc_snapshots, doc_updates, share_links, favorites, documents, invites, workspace_members, workspaces, refresh_tokens, users CASCADE`)
	if err != nil {
		pool.Close()
		_ = rdb.Close()
		t.Fatalf("truncate tables: %v", err)
	}
	if err := rdb.FlushDB(ctx).Err(); err != nil {
		pool.Close()
		_ = rdb.Close()
		t.Fatalf("flush redis: %v", err)
	}

	cfg := &config.Config{
		Env:                  "development",
		JWTSecret:            []byte("integration-test-secret-32-bytes-long!!"),
		CORSAllowedOrigins:   []string{"http://localhost:3000"},
		AppBaseURL:           "http://localhost:3000",
		CookieSecure:         false,
		AccessTokenTTL:       15 * time.Minute,
		RefreshTokenTTL:      30 * 24 * time.Hour,
		WSTicketTTL:          30 * time.Second,
		InviteTTL:            7 * 24 * time.Hour,
		LoginRateLimitMax:    5,
		LoginRateLimitWindow: 15 * time.Minute,
		LoginIPLimitMax:      50,
	}

	logger := slog.New(slog.NewJSONHandler(io.Discard, nil))
	srv := New(cfg, logger, pool, rdb)
	ts := httptest.NewServer(srv.Router())

	cleanup := func() {
		ts.Close()
		pool.Close()
		_ = rdb.Close()
	}
	return srv, ts, cleanup
}

func TestIntegrationEndToEnd(t *testing.T) {
	srv, ts, cleanup := setupIntegrationServer(t)
	defer cleanup()

	// Readyz + Healthz
	anon := newTestClient(t, ts.URL)
	resp, _ := anon.do(http.MethodGet, "/healthz", nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("healthz expected 200, got %d", resp.StatusCode)
	}
	resp, _ = anon.do(http.MethodGet, "/readyz", nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("readyz expected 200, got %d", resp.StatusCode)
	}

	// Unauthenticated /me rejected
	resp, _ = anon.do(http.MethodGet, "/api/v1/me", nil, nil)
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauthenticated /me, got %d", resp.StatusCode)
	}

	// CSRF bootstrap endpoint
	resp, raw := anon.do(http.MethodGet, "/api/v1/auth/csrf", nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("csrf expected 200, got %d: %s", resp.StatusCode, raw)
	}

	// Signup owner + duplicate rejection
	owner := newTestClient(t, ts.URL)
	resp, raw = owner.do(http.MethodPost, "/api/v1/auth/signup", map[string]string{
		"email":    "Owner@Example.com",
		"password": "strongpassword123",
		"name":     "Alice Owner",
	}, nil)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("signup owner expected 201, got %d: %s", resp.StatusCode, raw)
	}
	ownerID := mustDecode[struct {
		User struct {
			ID    uuid.UUID `json:"id"`
			Email string    `json:"email"`
		} `json:"user"`
	}](t, raw).User.ID

	resp, _ = owner.do(http.MethodPost, "/api/v1/auth/signup", map[string]string{
		"email":    "owner@example.com",
		"password": "strongpassword123",
		"name":     "Dup",
	}, nil)
	if resp.StatusCode != http.StatusConflict {
		t.Fatalf("duplicate signup expected 409, got %d", resp.StatusCode)
	}

	// /me works
	resp, raw = owner.do(http.MethodGet, "/api/v1/me", nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("/me expected 200, got %d: %s", resp.StatusCode, raw)
	}

	// Signup editor, viewer, outsider
	signupUser := func(email, name string) (*testClient, uuid.UUID) {
		c := newTestClient(t, ts.URL)
		resp, raw := c.do(http.MethodPost, "/api/v1/auth/signup", map[string]string{
			"email":    email,
			"password": "strongpassword123",
			"name":     name,
		}, nil)
		if resp.StatusCode != http.StatusCreated {
			t.Fatalf("signup %s expected 201, got %d: %s", email, resp.StatusCode, raw)
		}
		id := mustDecode[struct {
			User struct {
				ID uuid.UUID `json:"id"`
			} `json:"user"`
		}](t, raw).User.ID
		return c, id
	}
	editor, editorID := signupUser("editor@example.com", "Bob Editor")
	viewer, viewerID := signupUser("viewer@example.com", "Carol Viewer")
	outsider, _ := signupUser("outsider@example.com", "Dan Outsider")

	// Login rate limiting
	for i := 0; i < 5; i++ {
		resp, _ = anon.do(http.MethodPost, "/api/v1/auth/login", map[string]string{
			"email":    "owner@example.com",
			"password": "wrongpassword",
		}, nil)
		if resp.StatusCode != http.StatusUnauthorized {
			t.Fatalf("attempt %d expected 401, got %d", i+1, resp.StatusCode)
		}
	}
	resp, _ = anon.do(http.MethodPost, "/api/v1/auth/login", map[string]string{
		"email":    "owner@example.com",
		"password": "wrongpassword",
	}, nil)
	if resp.StatusCode != http.StatusTooManyRequests {
		t.Fatalf("expected 429 after login rate limit exceeded, got %d", resp.StatusCode)
	}

	// Refresh rotation + reuse detection
	oldRefresh := owner.cookieValue("/api/v1/auth", mw.RefreshCookieName)
	if oldRefresh == "" {
		t.Fatal("expected refresh cookie to be set")
	}
	resp, raw = owner.do(http.MethodPost, "/api/v1/auth/refresh", nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("refresh expected 200, got %d: %s", resp.StatusCode, raw)
	}
	newRefresh := owner.cookieValue("/api/v1/auth", mw.RefreshCookieName)
	if newRefresh == "" || newRefresh == oldRefresh {
		t.Fatal("expected refresh token to rotate")
	}

	// Reuse the old refresh token -> must revoke entire family!
	reuser := newTestClient(t, ts.URL)
	u, _ := url.Parse(ts.URL + "/api/v1/auth")
	reuser.jar.SetCookies(u, []*http.Cookie{
		{Name: mw.RefreshCookieName, Value: oldRefresh, Path: "/api/v1/auth"},
		{Name: mw.CSRFCookieName, Value: "reuse-csrf", Path: "/"},
	})
	resp, raw = reuser.do(http.MethodPost, "/api/v1/auth/refresh", nil, map[string]string{mw.CSRFHeaderName: "reuse-csrf"})
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("reused refresh expected 401, got %d: %s", resp.StatusCode, raw)
	}
	// Now even the rotated newRefresh must be revoked!
	resp, raw = owner.do(http.MethodPost, "/api/v1/auth/refresh", nil, nil)
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected rotated token to be revoked after reuse detection, got %d: %s", resp.StatusCode, raw)
	}

	// Log owner back in (after clearing rate limit via fresh test client? Remember owner IP+email bucket hit 5 wrong attempts—clear in redis to test clean login flow)
	_ = srv.authRdb.ClearLoginRateLimit(context.Background(), "ip_email:127.0.0.1:owner@example.com")
	owner = newTestClient(t, ts.URL)
	resp, raw = owner.do(http.MethodPost, "/api/v1/auth/login", map[string]string{
		"email":    "owner@example.com",
		"password": "strongpassword123",
	}, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("owner re-login expected 200, got %d: %s", resp.StatusCode, raw)
	}

	// Workspaces CRUD
	resp, raw = owner.do(http.MethodPost, "/api/v1/workspaces", map[string]string{"name": "Acme"}, nil)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create workspace expected 201, got %d: %s", resp.StatusCode, raw)
	}
	wsID := mustDecode[struct {
		Workspace struct {
			ID uuid.UUID `json:"id"`
		} `json:"workspace"`
	}](t, raw).Workspace.ID

	resp, raw = owner.do(http.MethodGet, "/api/v1/workspaces", nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("list workspaces expected 200, got %d: %s", resp.StatusCode, raw)
	}
	resp, raw = owner.do(http.MethodPatch, "/api/v1/workspaces/"+wsID.String(), map[string]string{"name": "Acme Corp"}, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("rename workspace expected 200, got %d: %s", resp.StatusCode, raw)
	}

	// Outsider denied workspace read
	resp, _ = outsider.do(http.MethodGet, "/api/v1/workspaces/"+wsID.String(), nil, nil)
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("outsider get workspace expected 403, got %d", resp.StatusCode)
	}

	// Sole owner cannot leave workspace
	resp, _ = owner.do(http.MethodPost, "/api/v1/workspaces/"+wsID.String()+"/leave", nil, nil)
	if resp.StatusCode != http.StatusConflict {
		t.Fatalf("sole owner leave expected 409, got %d", resp.StatusCode)
	}

	// Invites: create for editor & viewer
	resp, raw = owner.do(http.MethodPost, "/api/v1/workspaces/"+wsID.String()+"/invites", map[string]string{
		"email": "editor@example.com",
		"role":  "editor",
	}, nil)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create editor invite expected 201, got %d: %s", resp.StatusCode, raw)
	}
	editorInvite := mustDecode[struct {
		Token string `json:"token"`
	}](t, raw)

	// Wrong user cannot accept invite
	resp, _ = viewer.do(http.MethodPost, "/api/v1/invites/"+editorInvite.Token+"/accept", nil, nil)
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("wrong email accept invite expected 403, got %d", resp.StatusCode)
	}

	// Editor accepts invite
	resp, raw = editor.do(http.MethodPost, "/api/v1/invites/"+editorInvite.Token+"/accept", nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("editor accept invite expected 200, got %d: %s", resp.StatusCode, raw)
	}
	// Double accept fails
	resp, _ = editor.do(http.MethodPost, "/api/v1/invites/"+editorInvite.Token+"/accept", nil, nil)
	if resp.StatusCode != http.StatusConflict {
		t.Fatalf("double accept invite expected 409, got %d", resp.StatusCode)
	}

	// Invite and accept viewer
	resp, raw = owner.do(http.MethodPost, "/api/v1/workspaces/"+wsID.String()+"/invites", map[string]string{
		"email": "viewer@example.com",
		"role":  "viewer",
	}, nil)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create viewer invite expected 201, got %d: %s", resp.StatusCode, raw)
	}
	viewerInvite := mustDecode[struct {
		Token string `json:"token"`
	}](t, raw)
	resp, _ = viewer.do(http.MethodPost, "/api/v1/invites/"+viewerInvite.Token+"/accept", nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("viewer accept invite expected 200, got %d", resp.StatusCode)
	}

	// Create + revoke invite
	resp, raw = owner.do(http.MethodPost, "/api/v1/workspaces/"+wsID.String()+"/invites", map[string]string{
		"email": "outsider@example.com",
		"role":  "commenter",
	}, nil)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create outsider invite expected 201, got %d", resp.StatusCode)
	}
	revInv := mustDecode[struct {
		Invite struct {
			ID uuid.UUID `json:"id"`
		} `json:"invite"`
		Token string `json:"token"`
	}](t, raw)
	resp, _ = owner.do(http.MethodDelete, "/api/v1/workspaces/"+wsID.String()+"/invites/"+revInv.Invite.ID.String(), nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("revoke invite expected 200, got %d", resp.StatusCode)
	}
	resp, _ = outsider.do(http.MethodPost, "/api/v1/invites/"+revInv.Token+"/accept", nil, nil)
	if resp.StatusCode != http.StatusGone {
		t.Fatalf("accept revoked invite expected 410, got %d", resp.StatusCode)
	}

	// Non-owner cannot rename workspace or list invites
	resp, _ = editor.do(http.MethodPatch, "/api/v1/workspaces/"+wsID.String(), map[string]string{"name": "Hack"}, nil)
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("editor rename workspace expected 403, got %d", resp.StatusCode)
	}
	resp, _ = editor.do(http.MethodGet, "/api/v1/workspaces/"+wsID.String()+"/invites", nil, nil)
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("editor list invites expected 403, got %d", resp.StatusCode)
	}

	// Documents: create parent doc, child board, test viewer denied create
	resp, _ = viewer.do(http.MethodPost, "/api/v1/workspaces/"+wsID.String()+"/documents", map[string]string{
		"type":  "doc",
		"title": "Forbidden",
	}, nil)
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("viewer create doc expected 403, got %d", resp.StatusCode)
	}

	resp, raw = editor.do(http.MethodPost, "/api/v1/workspaces/"+wsID.String()+"/documents", map[string]string{
		"type":  "doc",
		"title": "Root Spec",
		"icon":  "📄",
	}, nil)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create root doc expected 201, got %d: %s", resp.StatusCode, raw)
	}
	rootDocID := mustDecode[struct {
		Document struct {
			ID uuid.UUID `json:"id"`
		} `json:"document"`
	}](t, raw).Document.ID

	resp, raw = editor.do(http.MethodPost, "/api/v1/workspaces/"+wsID.String()+"/documents", map[string]string{
		"type":      "board",
		"title":     "Sprint Board",
		"icon":      "📋",
		"parent_id": rootDocID.String(),
	}, nil)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create child board expected 201, got %d: %s", resp.StatusCode, raw)
	}
	childBoardID := mustDecode[struct {
		Document struct {
			ID uuid.UUID `json:"id"`
		} `json:"document"`
	}](t, raw).Document.ID

	// Cycle check: cannot move rootDoc under its childBoard
	resp, _ = editor.do(http.MethodPatch, "/api/v1/documents/"+rootDocID.String(), map[string]string{
		"parent_id": childBoardID.String(),
	}, nil)
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("cycle move expected 400, got %d", resp.StatusCode)
	}

	// Favorites
	resp, _ = viewer.do(http.MethodPut, "/api/v1/documents/"+rootDocID.String()+"/favorite", nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("viewer add favorite expected 200, got %d", resp.StatusCode)
	}
	resp, raw = viewer.do(http.MethodGet, "/api/v1/workspaces/"+wsID.String()+"/favorites", nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("list favorites expected 200, got %d", resp.StatusCode)
	}
	favs := mustDecode[struct {
		Favorites []struct {
			ID uuid.UUID `json:"id"`
		} `json:"favorites"`
	}](t, raw)
	if len(favs.Favorites) != 1 || favs.Favorites[0].ID != rootDocID {
		t.Fatalf("expected 1 favorite matching rootDocID, got %+v", favs)
	}

	// Tree listing includes nested child and is_favorite=true
	resp, raw = viewer.do(http.MethodGet, "/api/v1/workspaces/"+wsID.String()+"/documents", nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("list documents tree expected 200, got %d: %s", resp.StatusCode, raw)
	}
	tree := mustDecode[struct {
		Documents []documentNode `json:"documents"`
	}](t, raw)
	if len(tree.Documents) != 1 || len(tree.Documents[0].Children) != 1 || !tree.Documents[0].IsFavorite {
		t.Fatalf("unexpected document tree: %+v", tree.Documents)
	}

	// WS ticket: authenticated + doc read check + single-use enforcement
	resp, raw = viewer.do(http.MethodPost, "/api/v1/ws-ticket", map[string]string{"doc_id": rootDocID.String()}, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("ws-ticket expected 200, got %d: %s", resp.StatusCode, raw)
	}
	ticket := mustDecode[struct {
		Ticket string `json:"ticket"`
	}](t, raw).Ticket
	if payload, err := srv.authRdb.ConsumeWSTicket(context.Background(), ticket); err != nil || payload.UserID != viewerID {
		t.Fatalf("expected valid ws ticket for viewer, got payload=%+v err=%v", payload, err)
	}
	if _, err := srv.authRdb.ConsumeWSTicket(context.Background(), ticket); err != auth.ErrTicketNotFound {
		t.Fatalf("expected ws ticket to be single-use, got err=%v", err)
	}
	// Outsider denied ws-ticket for private doc
	resp, _ = outsider.do(http.MethodPost, "/api/v1/ws-ticket", map[string]string{"doc_id": rootDocID.String()}, nil)
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("outsider ws-ticket for private doc expected 403, got %d", resp.StatusCode)
	}

	// Share links
	resp, _ = viewer.do(http.MethodPost, "/api/v1/documents/"+rootDocID.String()+"/share-links", map[string]string{"role": "viewer"}, nil)
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("viewer create share link expected 403, got %d", resp.StatusCode)
	}
	resp, raw = editor.do(http.MethodPost, "/api/v1/documents/"+rootDocID.String()+"/share-links", map[string]string{"role": "editor"}, nil)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("editor create share link expected 201, got %d: %s", resp.StatusCode, raw)
	}
	shareResp := mustDecode[struct {
		ShareLink struct {
			ID uuid.UUID `json:"id"`
		} `json:"share_link"`
		Token string `json:"token"`
	}](t, raw)

	// Public resolve share link
	resp, raw = anon.do(http.MethodGet, "/api/v1/share-links/"+shareResp.Token, nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("resolve share link expected 200, got %d: %s", resp.StatusCode, raw)
	}
	// Anonymous doc read using share token header
	resp, _ = anon.do(http.MethodGet, "/api/v1/documents/"+rootDocID.String(), nil, map[string]string{mw.ShareTokenHeader: shareResp.Token})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("share token get doc expected 200, got %d", resp.StatusCode)
	}
	// Revoke share link -> resolve 410 and doc read 401
	resp, _ = editor.do(http.MethodDelete, "/api/v1/documents/"+rootDocID.String()+"/share-links/"+shareResp.ShareLink.ID.String(), nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("revoke share link expected 200, got %d", resp.StatusCode)
	}
	resp, _ = anon.do(http.MethodGet, "/api/v1/share-links/"+shareResp.Token, nil, nil)
	if resp.StatusCode != http.StatusGone {
		t.Fatalf("resolved revoked share link expected 410, got %d", resp.StatusCode)
	}
	resp, _ = anon.do(http.MethodGet, "/api/v1/documents/"+rootDocID.String(), nil, map[string]string{mw.ShareTokenHeader: shareResp.Token})
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("revoked share token get doc expected 401, got %d", resp.StatusCode)
	}

	// Trash, restore, permanent delete
	resp, _ = viewer.do(http.MethodPost, "/api/v1/documents/"+rootDocID.String()+"/trash", nil, nil)
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("viewer trash expected 403, got %d", resp.StatusCode)
	}
	// Cannot permanently delete before trashing
	resp, _ = editor.do(http.MethodDelete, "/api/v1/documents/"+rootDocID.String(), nil, nil)
	if resp.StatusCode != http.StatusConflict {
		t.Fatalf("delete active doc expected 409, got %d", resp.StatusCode)
	}
	// Trash root -> child trashed too
	resp, _ = editor.do(http.MethodPost, "/api/v1/documents/"+rootDocID.String()+"/trash", nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("trash doc expected 200, got %d", resp.StatusCode)
	}
	resp, raw = editor.do(http.MethodGet, "/api/v1/workspaces/"+wsID.String()+"/documents/trash", nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("list trash expected 200, got %d", resp.StatusCode)
	}
	trashed := mustDecode[struct {
		Documents []struct {
			ID uuid.UUID `json:"id"`
		} `json:"documents"`
	}](t, raw)
	if len(trashed.Documents) != 2 {
		t.Fatalf("expected 2 trashed docs (root + child), got %d", len(trashed.Documents))
	}
	// Restore child alone detaches from still-trashed root
	resp, raw = editor.do(http.MethodPost, "/api/v1/documents/"+childBoardID.String()+"/restore", nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("restore child expected 200, got %d: %s", resp.StatusCode, raw)
	}
	// Permanent delete trashed root succeeds
	resp, _ = editor.do(http.MethodDelete, "/api/v1/documents/"+rootDocID.String(), nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("permanent delete trashed doc expected 200, got %d", resp.StatusCode)
	}

	// Ownership transfer & leave
	resp, _ = owner.do(http.MethodPatch, "/api/v1/workspaces/"+wsID.String()+"/members/"+editorID.String(), map[string]string{"role": "owner"}, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("promote editor to owner expected 200, got %d", resp.StatusCode)
	}
	// Original owner can now leave
	resp, _ = owner.do(http.MethodPost, "/api/v1/workspaces/"+wsID.String()+"/leave", nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("original owner leave after transfer expected 200, got %d", resp.StatusCode)
	}
	// New owner removes viewer
	resp, _ = editor.do(http.MethodDelete, "/api/v1/workspaces/"+wsID.String()+"/members/"+viewerID.String(), nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("remove viewer expected 200, got %d", resp.StatusCode)
	}

	// Suppress unused check
	_ = ownerID

	// Logout
	resp, _ = editor.do(http.MethodPost, "/api/v1/auth/logout", nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("logout expected 200, got %d", resp.StatusCode)
	}
	resp, _ = editor.do(http.MethodGet, "/api/v1/me", nil, nil)
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 after logout, got %d", resp.StatusCode)
	}
}
