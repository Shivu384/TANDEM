package server

import (
	"bytes"
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/Shivu384/TANDEM/services/api/internal/realtime"
	"github.com/coder/websocket"
	"github.com/google/uuid"
)

func wsURL(httpBase, path string) string {
	return "ws" + strings.TrimPrefix(httpBase, "http") + path
}

func TestRealtimeIntegration(t *testing.T) {
	_, ts, cleanup := setupIntegrationServer(t)
	defer cleanup()

	// Create owner, editor, viewer, outsider + workspace + doc
	owner := newTestClient(t, ts.URL)
	resp, raw := owner.do(http.MethodPost, "/api/v1/auth/signup", map[string]string{
		"email":    "ws-owner@example.com",
		"password": "strongpassword123",
		"name":     "WS Owner",
	}, nil)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("signup owner failed: %d %s", resp.StatusCode, raw)
	}

	editor := newTestClient(t, ts.URL)
	resp, raw = editor.do(http.MethodPost, "/api/v1/auth/signup", map[string]string{
		"email":    "ws-editor@example.com",
		"password": "strongpassword123",
		"name":     "WS Editor",
	}, nil)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("signup editor failed: %d %s", resp.StatusCode, raw)
	}

	viewer := newTestClient(t, ts.URL)
	resp, raw = viewer.do(http.MethodPost, "/api/v1/auth/signup", map[string]string{
		"email":    "ws-viewer@example.com",
		"password": "strongpassword123",
		"name":     "WS Viewer",
	}, nil)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("signup viewer failed: %d %s", resp.StatusCode, raw)
	}

	resp, raw = owner.do(http.MethodPost, "/api/v1/workspaces", map[string]string{"name": "RT WS"}, nil)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create workspace failed: %d %s", resp.StatusCode, raw)
	}
	wsID := mustDecode[struct {
		Workspace struct {
			ID uuid.UUID `json:"id"`
		} `json:"workspace"`
	}](t, raw).Workspace.ID

	// Invite editor and viewer
	inviteAndAccept := func(c *testClient, email, role string) {
		r, b := owner.do(http.MethodPost, "/api/v1/workspaces/"+wsID.String()+"/invites", map[string]string{
			"email": email, "role": role,
		}, nil)
		if r.StatusCode != http.StatusCreated {
			t.Fatalf("invite %s failed: %d %s", email, r.StatusCode, b)
		}
		tok := mustDecode[struct {
			Token string `json:"token"`
		}](t, b).Token
		r, b = c.do(http.MethodPost, "/api/v1/invites/"+tok+"/accept", nil, nil)
		if r.StatusCode != http.StatusOK {
			t.Fatalf("accept %s failed: %d %s", email, r.StatusCode, b)
		}
	}
	inviteAndAccept(editor, "ws-editor@example.com", "editor")
	inviteAndAccept(viewer, "ws-viewer@example.com", "viewer")

	// Create document
	resp, raw = owner.do(http.MethodPost, "/api/v1/workspaces/"+wsID.String()+"/documents", map[string]string{
		"type": "doc", "title": "RT Doc",
	}, nil)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create doc failed: %d %s", resp.StatusCode, raw)
	}
	docID := mustDecode[struct {
		Document struct {
			ID uuid.UUID `json:"id"`
		} `json:"document"`
	}](t, raw).Document.ID

	getTicket := func(c *testClient) string {
		r, b := c.do(http.MethodPost, "/api/v1/ws-ticket", map[string]string{"doc_id": docID.String()}, nil)
		if r.StatusCode != http.StatusOK {
			t.Fatalf("ws-ticket failed: %d %s", r.StatusCode, b)
		}
		return mustDecode[struct {
			Ticket string `json:"ticket"`
		}](t, b).Ticket
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	// Missing ticket rejected
	if _, resp, err := websocket.Dial(ctx, wsURL(ts.URL, "/ws/docs/"+docID.String()), nil); err == nil || resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 without ticket, resp=%v err=%v", resp, err)
	}

	// Owner connects and receives exact connect sequence: step2(empty) then step1(empty SV)
	ownerTicket := getTicket(owner)
	cOwner, _, err := websocket.Dial(ctx, wsURL(ts.URL, "/ws/docs/"+docID.String()+"?ticket="+ownerTicket), nil)
	if err != nil {
		t.Fatalf("owner dial failed: %v", err)
	}
	defer func() { _ = cOwner.Close(websocket.StatusNormalClosure, "") }()

	// Reusing ticket must fail with 401
	if _, resp, err := websocket.Dial(ctx, wsURL(ts.URL, "/ws/docs/"+docID.String()+"?ticket="+ownerTicket), nil); err == nil || resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 on ticket reuse, resp=%v err=%v", resp, err)
	}

	_, m1, err := cOwner.Read(ctx)
	if err != nil {
		t.Fatalf("owner read step2 failed: %v", err)
	}
	p1, err := realtime.ParseMessage(m1)
	if err != nil || p1.Type != realtime.MsgSync || p1.SyncSubtype != realtime.SyncStep2 || !realtime.IsEmptyYjsUpdate(p1.Payload) {
		t.Fatalf("expected empty sync step2 first, got %+v err=%v", p1, err)
	}

	_, m2, err := cOwner.Read(ctx)
	if err != nil {
		t.Fatalf("owner read step1 failed: %v", err)
	}
	p2, err := realtime.ParseMessage(m2)
	if err != nil || p2.Type != realtime.MsgSync || p2.SyncSubtype != realtime.SyncStep1 || !bytes.Equal(p2.Payload, realtime.EmptyStateVector) {
		t.Fatalf("expected empty-SV sync step1 second, got %+v err=%v", p2, err)
	}

	// Editor connects and consumes initial handshake
	cEditor, _, err := websocket.Dial(ctx, wsURL(ts.URL, "/ws/docs/"+docID.String()+"?ticket="+getTicket(editor)), nil)
	if err != nil {
		t.Fatalf("editor dial failed: %v", err)
	}
	defer func() { _ = cEditor.Close(websocket.StatusNormalClosure, "") }()
	_, _, _ = cEditor.Read(ctx) // step2
	_, _, _ = cEditor.Read(ctx) // step1

	// Owner sends an opaque update -> editor receives it
	fakeOpaqueUpdate := []byte{0x01, 0xaa, 0xbb, 0xcc}
	if err := cOwner.Write(ctx, websocket.MessageBinary, realtime.EncodeSyncUpdate(fakeOpaqueUpdate)); err != nil {
		t.Fatalf("owner write update failed: %v", err)
	}
	_, recBytes, err := cEditor.Read(ctx)
	if err != nil {
		t.Fatalf("editor read update failed: %v", err)
	}
	recMsg, err := realtime.ParseMessage(recBytes)
	if err != nil || recMsg.Type != realtime.MsgSync || recMsg.SyncSubtype != realtime.SyncUpdate || !bytes.Equal(recMsg.Payload, fakeOpaqueUpdate) {
		t.Fatalf("expected opaque update relayed to editor, got %+v err=%v", recMsg, err)
	}

	// Viewer connects -> receives step2(empty), pending update, then step1(empty SV)
	cViewer, _, err := websocket.Dial(ctx, wsURL(ts.URL, "/ws/docs/"+docID.String()+"?ticket="+getTicket(viewer)), nil)
	if err != nil {
		t.Fatalf("viewer dial failed: %v", err)
	}
	defer func() { _ = cViewer.Close(websocket.StatusNormalClosure, "") }()
	_, _, _ = cViewer.Read(ctx) // step2
	_, pendingFrame, err := cViewer.Read(ctx)
	if err != nil {
		t.Fatalf("viewer read pending update failed: %v", err)
	}
	pm, err := realtime.ParseMessage(pendingFrame)
	if err != nil || pm.SyncSubtype != realtime.SyncUpdate || !bytes.Equal(pm.Payload, fakeOpaqueUpdate) {
		t.Fatalf("expected pending opaque update replayed to viewer, got %+v err=%v", pm, err)
	}
	_, _, _ = cViewer.Read(ctx) // step1

	// Viewer attempts to send an update -> dropped, NOT delivered to editor, metric incremented
	badUpdate := []byte{0x01, 0xde, 0xad, 0xbe, 0xef}
	if err := cViewer.Write(ctx, websocket.MessageBinary, realtime.EncodeSyncUpdate(badUpdate)); err != nil {
		t.Fatalf("viewer write failed: %v", err)
	}
	// Send a valid awareness frame from editor right after to act as a barrier
	var aw []byte
	aw = realtime.AppendVarUint(aw, 1)
	aw = realtime.AppendVarUint(aw, 777)
	aw = realtime.AppendVarUint(aw, 1)
	aw = realtime.AppendVarString(aw, `{"name":"Bob"}`)
	if err := cEditor.Write(ctx, websocket.MessageBinary, realtime.EncodeAwareness(aw)); err != nil {
		t.Fatalf("editor write awareness failed: %v", err)
	}
	// Owner must receive awareness frame (and NOT viewer's dropped update)
	_, ownerAwBytes, err := cOwner.Read(ctx)
	if err != nil {
		t.Fatalf("owner read awareness failed: %v", err)
	}
	ownerAw, err := realtime.ParseMessage(ownerAwBytes)
	if err != nil || ownerAw.Type != realtime.MsgAwareness {
		t.Fatalf("expected awareness frame (viewer update must be dropped), got %+v err=%v", ownerAw, err)
	}

	// Disconnect editor -> owner receives awareness removal for clientID 777 with clock 2
	_ = cEditor.Close(websocket.StatusNormalClosure, "bye")
	_, remBytes, err := cOwner.Read(ctx)
	if err != nil {
		t.Fatalf("owner read awareness removal failed: %v", err)
	}
	remMsg, err := realtime.ParseMessage(remBytes)
	if err != nil || remMsg.Type != realtime.MsgAwareness {
		t.Fatalf("expected awareness removal frame, got %+v err=%v", remMsg, err)
	}
	entries, err := realtime.ParseAwarenessUpdates(remMsg.Payload)
	if err != nil || len(entries) != 1 || entries[0].ClientID != 777 || entries[0].Clock != 2 || !entries[0].Removed {
		t.Fatalf("expected removal for clientID 777 clock 2, got %+v err=%v", entries, err)
	}

	// Verify /metrics exposes dropped unauthorized updates counter
	resp, raw = owner.do(http.MethodGet, "/metrics", nil, nil)
	if resp.StatusCode != http.StatusOK || !strings.Contains(string(raw), "tandem_ws_dropped_unauthorized_updates_total 1") {
		t.Fatalf("expected dropped unauthorized updates metric = 1, status=%d body=%s", resp.StatusCode, string(raw))
	}
}

func TestGracefulShutdownCloseCode1012(t *testing.T) {
	_, ts, cleanup := setupIntegrationServer(t)
	defer cleanup()

	// Spin up a separate server instance sharing the same deps with a tiny ping interval for fast testing.
	srv, ts2, cleanup2 := func() (*Server, *httptest.Server, func()) {
		s, _, cl := setupIntegrationServer(t)
		logger := slog.New(slog.NewJSONHandler(io.Discard, nil))
		s2 := NewWithOptions(s.cfg, logger, s.pool, s.redis, realtime.Options{
			PingInterval:   50 * time.Millisecond,
			PongTimeout:    50 * time.Millisecond,
			MaxMissedPongs: 2,
		})
		hs := httptest.NewServer(s2.Router())
		return s2, hs, func() {
			hs.Close()
			cl()
		}
	}()
	defer cleanup2()
	_ = ts

	owner := newTestClient(t, ts2.URL)
	resp, raw := owner.do(http.MethodPost, "/api/v1/auth/signup", map[string]string{
		"email": "drain@example.com", "password": "strongpassword123", "name": "Drain",
	}, nil)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("signup failed: %d %s", resp.StatusCode, raw)
	}
	resp, raw = owner.do(http.MethodPost, "/api/v1/workspaces", map[string]string{"name": "Drain WS"}, nil)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create workspace failed: %d %s", resp.StatusCode, raw)
	}
	wsID := mustDecode[struct {
		Workspace struct {
			ID uuid.UUID `json:"id"`
		} `json:"workspace"`
	}](t, raw).Workspace.ID
	resp, raw = owner.do(http.MethodPost, "/api/v1/workspaces/"+wsID.String()+"/documents", map[string]string{
		"type": "doc", "title": "Drain Doc",
	}, nil)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create doc failed: %d %s", resp.StatusCode, raw)
	}
	docID := mustDecode[struct {
		Document struct {
			ID uuid.UUID `json:"id"`
		} `json:"document"`
	}](t, raw).Document.ID
	resp, raw = owner.do(http.MethodPost, "/api/v1/ws-ticket", map[string]string{"doc_id": docID.String()}, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("ws-ticket failed: %d %s", resp.StatusCode, raw)
	}
	ticket := mustDecode[struct {
		Ticket string `json:"ticket"`
	}](t, raw).Ticket

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, wsURL(ts2.URL, "/ws/docs/"+docID.String()+"?ticket="+ticket), nil)
	if err != nil {
		t.Fatalf("dial failed: %v", err)
	}
	_, _, _ = conn.Read(ctx) // step2
	_, _, _ = conn.Read(ctx) // step1

	// Trigger graceful shutdown concurrently so the client can read the 1012 close frame and complete the handshake.
	shutdownDone := make(chan struct{})
	go func() {
		defer close(shutdownDone)
		srv.Hub().Shutdown(ctx)
	}()

	_, _, readErr := conn.Read(ctx)
	status := websocket.CloseStatus(readErr)
	if status != websocket.StatusServiceRestart {
		t.Fatalf("expected close code 1012 (StatusServiceRestart), got %d (err=%v)", status, readErr)
	}
	<-shutdownDone
}
