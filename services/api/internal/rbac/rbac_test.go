package rbac

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"testing"
	"time"

	"github.com/Shivu384/TANDEM/services/api/internal/db"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type fakeStore struct {
	workspaces map[uuid.UUID]db.Workspace
	members    map[string]db.WorkspaceMember
	docs       map[uuid.UUID]db.GetDocumentByIDRow
	shares     map[string]db.ShareLink
}

func memberKey(wsID, userID uuid.UUID) string { return wsID.String() + ":" + userID.String() }
func hashKey(hash []byte) string              { return hex.EncodeToString(hash) }

func (f *fakeStore) GetWorkspaceByID(_ context.Context, id uuid.UUID) (db.Workspace, error) {
	ws, ok := f.workspaces[id]
	if !ok {
		return db.Workspace{}, pgx.ErrNoRows
	}
	return ws, nil
}

func (f *fakeStore) GetWorkspaceMember(_ context.Context, arg db.GetWorkspaceMemberParams) (db.WorkspaceMember, error) {
	m, ok := f.members[memberKey(arg.WorkspaceID, arg.UserID)]
	if !ok {
		return db.WorkspaceMember{}, pgx.ErrNoRows
	}
	return m, nil
}

func (f *fakeStore) GetDocumentByID(_ context.Context, id uuid.UUID) (db.GetDocumentByIDRow, error) {
	d, ok := f.docs[id]
	if !ok {
		return db.GetDocumentByIDRow{}, pgx.ErrNoRows
	}
	return d, nil
}

func (f *fakeStore) GetShareLinkByTokenHash(_ context.Context, tokenHash []byte) (db.ShareLink, error) {
	s, ok := f.shares[hashKey(tokenHash)]
	if !ok {
		return db.ShareLink{}, pgx.ErrNoRows
	}
	return s, nil
}

func TestRoleAllowsActionMatrix(t *testing.T) {
	tests := []struct {
		role     Role
		action   Action
		viaShare bool
		want     bool
	}{
		{RoleOwner, ActionWorkspaceDelete, false, true},
		{RoleOwner, ActionWorkspaceManageMembers, false, true},
		{RoleEditor, ActionWorkspaceUpdate, false, false},
		{RoleEditor, ActionWorkspaceManageInvites, false, false},
		{RoleEditor, ActionDocCreate, false, true},
		{RoleEditor, ActionDocUpdate, false, true},
		{RoleEditor, ActionDocManageShares, false, true},
		{RoleCommenter, ActionDocUpdate, false, false},
		{RoleCommenter, ActionDocComment, false, true},
		{RoleCommenter, ActionDocRead, false, true},
		{RoleViewer, ActionDocComment, false, false},
		{RoleViewer, ActionDocRead, false, true},
		{RoleViewer, ActionDocFavorite, false, true},
		// Share link constraints
		{RoleEditor, ActionDocRead, true, true},
		{RoleEditor, ActionDocComment, true, true},
		{RoleEditor, ActionDocUpdate, true, true},
		{RoleEditor, ActionDocTrash, true, false},
		{RoleEditor, ActionDocDelete, true, false},
		{RoleEditor, ActionDocManageShares, true, false},
		{RoleEditor, ActionDocFavorite, true, false},
		{RoleEditor, ActionWorkspaceRead, true, false},
		{RoleCommenter, ActionDocComment, true, true},
		{RoleCommenter, ActionDocUpdate, true, false},
		{RoleViewer, ActionDocRead, true, true},
		{RoleViewer, ActionDocComment, true, false},
		{Role("invalid"), ActionDocRead, false, false},
	}

	for _, tc := range tests {
		got := RoleAllowsAction(tc.role, tc.action, tc.viaShare)
		if got != tc.want {
			t.Errorf("RoleAllowsAction(%q, %q, viaShare=%v) = %v, want %v", tc.role, tc.action, tc.viaShare, got, tc.want)
		}
	}
}

func TestAuthorizeMembershipAndShareLinks(t *testing.T) {
	ctx := context.Background()
	wsID := uuid.New()
	docID := uuid.New()
	trashedDocID := uuid.New()
	ownerID := uuid.New()
	viewerID := uuid.New()
	outsiderID := uuid.New()
	now := time.Now().UTC()
	future := now.Add(time.Hour)
	past := now.Add(-time.Hour)

	editorToken := "share-editor-token"
	revokedToken := "share-revoked-token"
	expiredToken := "share-expired-token"

	hash := func(s string) []byte {
		sum := sha256.Sum256([]byte(s))
		return sum[:]
	}

	store := &fakeStore{
		workspaces: map[uuid.UUID]db.Workspace{
			wsID: {ID: wsID, Name: "Acme"},
		},
		members: map[string]db.WorkspaceMember{
			memberKey(wsID, ownerID):  {WorkspaceID: wsID, UserID: ownerID, Role: string(RoleOwner)},
			memberKey(wsID, viewerID): {WorkspaceID: wsID, UserID: viewerID, Role: string(RoleViewer)},
		},
		docs: map[uuid.UUID]db.GetDocumentByIDRow{
			docID:        {ID: docID, WorkspaceID: wsID, Type: "doc", Title: "Spec"},
			trashedDocID: {ID: trashedDocID, WorkspaceID: wsID, Type: "doc", Title: "Old", TrashedAt: &now},
		},
		shares: map[string]db.ShareLink{
			hashKey(hash(editorToken)):  {ID: uuid.New(), DocID: docID, Role: string(RoleEditor), ExpiresAt: &future},
			hashKey(hash(revokedToken)): {ID: uuid.New(), DocID: docID, Role: string(RoleEditor), RevokedAt: &now},
			hashKey(hash(expiredToken)): {ID: uuid.New(), DocID: docID, Role: string(RoleEditor), ExpiresAt: &past},
		},
	}

	// Owner can manage workspace
	dec, err := Authorize(ctx, store, Principal{UserID: ownerID}, wsID, uuid.Nil, ActionWorkspaceManageMembers)
	if err != nil || !dec.Allowed || dec.Role != RoleOwner {
		t.Fatalf("expected owner allowed, got dec=%+v err=%v", dec, err)
	}

	// Viewer cannot update doc via membership alone
	dec, err = Authorize(ctx, store, Principal{UserID: viewerID}, uuid.Nil, docID, ActionDocUpdate)
	if err != nil || dec.Allowed {
		t.Fatalf("expected viewer denied doc update, got dec=%+v err=%v", dec, err)
	}

	// Viewer WITH editor share link gets higher role for doc update
	dec, err = Authorize(ctx, store, Principal{UserID: viewerID, ShareToken: editorToken}, uuid.Nil, docID, ActionDocUpdate)
	if err != nil || !dec.Allowed || !dec.ViaShare || dec.Role != RoleEditor {
		t.Fatalf("expected viewer+editor share allowed via share, got dec=%+v err=%v", dec, err)
	}

	// Anonymous with valid editor share token can update doc, cannot trash doc
	dec, err = Authorize(ctx, store, Principal{ShareToken: editorToken}, uuid.Nil, docID, ActionDocUpdate)
	if err != nil || !dec.Allowed || !dec.ViaShare {
		t.Fatalf("expected anonymous editor share allowed, got dec=%+v err=%v", dec, err)
	}
	dec, err = Authorize(ctx, store, Principal{ShareToken: editorToken}, uuid.Nil, docID, ActionDocTrash)
	if err != nil || dec.Allowed {
		t.Fatalf("expected anonymous editor share denied trash, got dec=%+v err=%v", dec, err)
	}

	// Revoked and expired share tokens are denied
	for _, tok := range []string{revokedToken, expiredToken} {
		dec, err = Authorize(ctx, store, Principal{UserID: outsiderID, ShareToken: tok}, uuid.Nil, docID, ActionDocRead)
		if err != nil || dec.Allowed {
			t.Fatalf("expected token %q denied, got dec=%+v err=%v", tok, dec, err)
		}
	}

	// Trashed doc is not accessible via share link
	dec, err = Authorize(ctx, store, Principal{ShareToken: editorToken}, uuid.Nil, trashedDocID, ActionDocRead)
	if err != nil || dec.Allowed {
		t.Fatalf("expected trashed doc denied via share, got dec=%+v err=%v", dec, err)
	}

	// Missing doc returns ErrNotFound
	_, err = Authorize(ctx, store, Principal{UserID: ownerID}, uuid.Nil, uuid.New(), ActionDocRead)
	if !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound, got %v", err)
	}
}
