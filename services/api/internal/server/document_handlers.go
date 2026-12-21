package server

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/Shivu384/TANDEM/services/api/internal/auth"
	"github.com/Shivu384/TANDEM/services/api/internal/db"
	"github.com/Shivu384/TANDEM/services/api/internal/httpx"
	mw "github.com/Shivu384/TANDEM/services/api/internal/middleware"
	"github.com/Shivu384/TANDEM/services/api/internal/rbac"
	"github.com/Shivu384/TANDEM/services/api/internal/realtime"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type documentNode struct {
	ID          uuid.UUID      `json:"id"`
	WorkspaceID uuid.UUID      `json:"workspace_id"`
	ParentID    *uuid.UUID     `json:"parent_id"`
	Type        string         `json:"type"`
	Title       string         `json:"title"`
	Icon        string         `json:"icon"`
	CreatedBy   *uuid.UUID     `json:"created_by"`
	TrashedAt   *time.Time     `json:"trashed_at"`
	CreatedAt   time.Time      `json:"created_at"`
	UpdatedAt   time.Time      `json:"updated_at"`
	IsFavorite  bool           `json:"is_favorite"`
	Children    []documentNode `json:"children"`
}

func nullableUUIDPtr(id uuid.NullUUID) *uuid.UUID {
	if !id.Valid {
		return nil
	}
	v := id.UUID
	return &v
}

type createDocumentRequest struct {
	Type     string  `json:"type"`
	Title    string  `json:"title"`
	Icon     string  `json:"icon"`
	ParentID *string `json:"parent_id"`
}

func (s *Server) handleCreateDocument(w http.ResponseWriter, r *http.Request) {
	wsID, ok := parseUUIDParam(w, r, "workspaceID")
	if !ok {
		return
	}
	if _, ok := s.authorize(w, r, wsID, uuid.Nil, rbac.ActionDocCreate); !ok {
		return
	}

	var req createDocumentRequest
	if err := httpx.DecodeJSON(w, r, &req); err != nil {
		httpx.WriteError(w, r, http.StatusBadRequest, "invalid_request", err.Error(), nil)
		return
	}
	req.Type = strings.TrimSpace(req.Type)
	req.Title = strings.TrimSpace(req.Title)
	req.Icon = strings.TrimSpace(req.Icon)

	errs := httpx.ValidationErrors{}
	if req.Type != "doc" && req.Type != "board" {
		errs.Add("type", "must be 'doc' or 'board'")
	}
	if !httpx.ValidLength(req.Title, 1, 200) {
		errs.Add("title", "must be between 1 and 200 characters")
	}
	if utf8.RuneCountInString(req.Icon) > 16 {
		errs.Add("icon", "must be at most 16 characters")
	}

	var parentID uuid.NullUUID
	if req.ParentID != nil && strings.TrimSpace(*req.ParentID) != "" {
		parsed, err := uuid.Parse(strings.TrimSpace(*req.ParentID))
		if err != nil {
			errs.Add("parent_id", "must be a valid UUID")
		} else {
			parentID = uuid.NullUUID{UUID: parsed, Valid: true}
		}
	}
	if errs.HasErrors() {
		httpx.WriteError(w, r, http.StatusBadRequest, "validation_error", "Invalid document request", errs)
		return
	}

	if parentID.Valid {
		parent, err := s.queries.GetDocumentByID(r.Context(), parentID.UUID)
		if err != nil || parent.WorkspaceID != wsID || parent.TrashedAt != nil {
			httpx.WriteError(w, r, http.StatusBadRequest, "invalid_parent", "Parent document must exist in the same workspace and not be trashed", nil)
			return
		}
	}

	uid := mw.UserIDFromContext(r.Context())
	doc, err := s.queries.CreateDocument(r.Context(), db.CreateDocumentParams{
		WorkspaceID: wsID,
		ParentID:    parentID,
		Type:        req.Type,
		Title:       req.Title,
		Icon:        req.Icon,
		CreatedBy:   uuid.NullUUID{UUID: uid, Valid: true},
	})
	if err != nil {
		s.logger.Error("create_document_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to create document", nil)
		return
	}

	httpx.WriteJSON(w, http.StatusCreated, map[string]any{"document": doc})
}

func (s *Server) handleListDocuments(w http.ResponseWriter, r *http.Request) {
	wsID, ok := parseUUIDParam(w, r, "workspaceID")
	if !ok {
		return
	}
	if _, ok := s.authorize(w, r, wsID, uuid.Nil, rbac.ActionWorkspaceRead); !ok {
		return
	}

	uid := mw.UserIDFromContext(r.Context())
	rows, err := s.queries.ListActiveDocumentsWithFavorites(r.Context(), db.ListActiveDocumentsWithFavoritesParams{
		WorkspaceID: wsID,
		UserID:      uid,
	})
	if err != nil {
		s.logger.Error("list_documents_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to list documents", nil)
		return
	}

	tree := buildDocumentTree(rows)
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"documents": tree})
}

func buildDocumentTree(rows []db.ListActiveDocumentsWithFavoritesRow) []documentNode {
	byID := make(map[uuid.UUID]*documentNode, len(rows))
	order := make([]uuid.UUID, 0, len(rows))

	for _, row := range rows {
		n := &documentNode{
			ID:          row.ID,
			WorkspaceID: row.WorkspaceID,
			ParentID:    nullableUUIDPtr(row.ParentID),
			Type:        row.Type,
			Title:       row.Title,
			Icon:        row.Icon,
			CreatedBy:   nullableUUIDPtr(row.CreatedBy),
			TrashedAt:   row.TrashedAt,
			CreatedAt:   row.CreatedAt,
			UpdatedAt:   row.UpdatedAt,
			IsFavorite:  row.IsFavorite,
			Children:    []documentNode{},
		}
		byID[row.ID] = n
		order = append(order, row.ID)
	}

	// Build bottom-up by collecting child pointers, then recursively materializing.
	childrenOf := make(map[uuid.UUID][]uuid.UUID)
	var roots []uuid.UUID
	for _, id := range order {
		n := byID[id]
		if n.ParentID != nil {
			if _, ok := byID[*n.ParentID]; ok {
				childrenOf[*n.ParentID] = append(childrenOf[*n.ParentID], id)
				continue
			}
		}
		roots = append(roots, id)
	}

	var materialize func(id uuid.UUID) documentNode
	materialize = func(id uuid.UUID) documentNode {
		node := *byID[id]
		node.Children = make([]documentNode, 0, len(childrenOf[id]))
		for _, cid := range childrenOf[id] {
			node.Children = append(node.Children, materialize(cid))
		}
		return node
	}

	out := make([]documentNode, 0, len(roots))
	for _, rid := range roots {
		out = append(out, materialize(rid))
	}
	return out
}

func (s *Server) handleListTrashedDocuments(w http.ResponseWriter, r *http.Request) {
	wsID, ok := parseUUIDParam(w, r, "workspaceID")
	if !ok {
		return
	}
	if _, ok := s.authorize(w, r, wsID, uuid.Nil, rbac.ActionWorkspaceRead); !ok {
		return
	}
	docs, err := s.queries.ListTrashedDocuments(r.Context(), wsID)
	if err != nil {
		s.logger.Error("list_trashed_documents_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to list trashed documents", nil)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"documents": docs})
}

func (s *Server) handleGetDocument(w http.ResponseWriter, r *http.Request) {
	docID, ok := parseUUIDParam(w, r, "docID")
	if !ok {
		return
	}
	decision, ok := s.authorize(w, r, uuid.Nil, docID, rbac.ActionDocRead)
	if !ok {
		return
	}

	doc, err := s.queries.GetDocumentByID(r.Context(), docID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			httpx.WriteError(w, r, http.StatusNotFound, "not_found", "Document not found", nil)
			return
		}
		s.logger.Error("get_document_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to fetch document", nil)
		return
	}

	isFav := false
	if uid := mw.UserIDFromContext(r.Context()); uid != uuid.Nil {
		if fav, favErr := s.queries.IsFavorite(r.Context(), db.IsFavoriteParams{UserID: uid, DocID: docID}); favErr == nil {
			isFav = fav
		}
	}

	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"document":    doc,
		"role":        decision.Role,
		"via_share":   decision.ViaShare,
		"is_favorite": isFav,
	})
}

type updateDocumentRequest struct {
	Title          *string `json:"title"`
	Icon           *string `json:"icon"`
	ParentID       *string `json:"parent_id"`
	MoveToRootFlag bool    `json:"move_to_root"`
}

func (s *Server) handleUpdateDocument(w http.ResponseWriter, r *http.Request) {
	docID, ok := parseUUIDParam(w, r, "docID")
	if !ok {
		return
	}
	if _, ok := s.authorize(w, r, uuid.Nil, docID, rbac.ActionDocUpdate); !ok {
		return
	}

	existing, err := s.queries.GetDocumentByID(r.Context(), docID)
	if err != nil {
		httpx.WriteError(w, r, http.StatusNotFound, "not_found", "Document not found", nil)
		return
	}

	var req updateDocumentRequest
	if err := httpx.DecodeJSON(w, r, &req); err != nil {
		httpx.WriteError(w, r, http.StatusBadRequest, "invalid_request", err.Error(), nil)
		return
	}

	title := existing.Title
	icon := existing.Icon
	parentID := existing.ParentID

	errs := httpx.ValidationErrors{}
	if req.Title != nil {
		title = strings.TrimSpace(*req.Title)
		if !httpx.ValidLength(title, 1, 200) {
			errs.Add("title", "must be between 1 and 200 characters")
		}
	}
	if req.Icon != nil {
		icon = strings.TrimSpace(*req.Icon)
		if utf8.RuneCountInString(icon) > 16 {
			errs.Add("icon", "must be at most 16 characters")
		}
	}
	if req.MoveToRootFlag {
		parentID = uuid.NullUUID{}
	} else if req.ParentID != nil {
		raw := strings.TrimSpace(*req.ParentID)
		if raw == "" {
			parentID = uuid.NullUUID{}
		} else {
			parsed, err := uuid.Parse(raw)
			if err != nil {
				errs.Add("parent_id", "must be a valid UUID")
			} else if parsed == docID {
				errs.Add("parent_id", "a document cannot be its own parent")
			} else {
				parentID = uuid.NullUUID{UUID: parsed, Valid: true}
			}
		}
	}
	if errs.HasErrors() {
		httpx.WriteError(w, r, http.StatusBadRequest, "validation_error", "Invalid document update", errs)
		return
	}

	if parentID.Valid && (!existing.ParentID.Valid || existing.ParentID.UUID != parentID.UUID) {
		parent, err := s.queries.GetDocumentByID(r.Context(), parentID.UUID)
		if err != nil || parent.WorkspaceID != existing.WorkspaceID || parent.TrashedAt != nil {
			httpx.WriteError(w, r, http.StatusBadRequest, "invalid_parent", "Parent document must exist in the same workspace and not be trashed", nil)
			return
		}
		createsCycle, err := s.wouldCreateCycle(r.Context(), existing.WorkspaceID, docID, parentID.UUID)
		if err != nil {
			s.logger.Error("cycle_check_failed", "error", err)
			httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to validate document hierarchy", nil)
			return
		}
		if createsCycle {
			httpx.WriteError(w, r, http.StatusBadRequest, "hierarchy_cycle", "Cannot move a document under one of its descendants", nil)
			return
		}
	}

	updated, err := s.queries.UpdateDocument(r.Context(), db.UpdateDocumentParams{
		ID:       docID,
		Title:    title,
		Icon:     icon,
		ParentID: parentID,
	})
	if err != nil {
		s.logger.Error("update_document_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to update document", nil)
		return
	}

	httpx.WriteJSON(w, http.StatusOK, map[string]any{"document": updated})
}

func (s *Server) wouldCreateCycle(ctx context.Context, workspaceID, docID, newParentID uuid.UUID) (bool, error) {
	links, err := s.queries.ListDocumentParentLinks(ctx, workspaceID)
	if err != nil {
		return false, err
	}
	parentOf := make(map[uuid.UUID]uuid.NullUUID, len(links))
	for _, l := range links {
		parentOf[l.ID] = l.ParentID
	}

	cur := newParentID
	visited := make(map[uuid.UUID]bool)
	for cur != uuid.Nil {
		if cur == docID {
			return true, nil
		}
		if visited[cur] {
			return true, nil
		}
		visited[cur] = true
		next, ok := parentOf[cur]
		if !ok || !next.Valid {
			return false, nil
		}
		cur = next.UUID
	}
	return false, nil
}

func (s *Server) handleTrashDocument(w http.ResponseWriter, r *http.Request) {
	docID, ok := parseUUIDParam(w, r, "docID")
	if !ok {
		return
	}
	if _, ok := s.authorize(w, r, uuid.Nil, docID, rbac.ActionDocTrash); !ok {
		return
	}

	now := time.Now().UTC()
	if err := s.queries.TrashDocumentSubtree(r.Context(), db.TrashDocumentSubtreeParams{
		ID:        docID,
		TrashedAt: &now,
	}); err != nil {
		s.logger.Error("trash_document_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to trash document", nil)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"status": "trashed", "trashed_at": now})
}

func (s *Server) handleRestoreDocument(w http.ResponseWriter, r *http.Request) {
	docID, ok := parseUUIDParam(w, r, "docID")
	if !ok {
		return
	}
	if _, ok := s.authorize(w, r, uuid.Nil, docID, rbac.ActionDocRestore); !ok {
		return
	}

	doc, err := s.queries.GetDocumentByID(r.Context(), docID)
	if err != nil {
		httpx.WriteError(w, r, http.StatusNotFound, "not_found", "Document not found", nil)
		return
	}
	if doc.TrashedAt == nil {
		httpx.WriteError(w, r, http.StatusConflict, "not_trashed", "Document is not in trash", nil)
		return
	}

	tx, err := s.pool.Begin(r.Context())
	if err != nil {
		s.logger.Error("restore_document_tx_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to restore document", nil)
		return
	}
	defer func() { _ = tx.Rollback(r.Context()) }()
	q := s.queries.WithTx(tx)

	// Detach from a still-trashed parent so the restored doc appears at the workspace root.
	if doc.ParentID.Valid {
		parent, pErr := q.GetDocumentByID(r.Context(), doc.ParentID.UUID)
		if pErr != nil || parent.TrashedAt != nil {
			if err := q.ClearDocumentParent(r.Context(), docID); err != nil {
				s.logger.Error("clear_parent_failed", "error", err)
				httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to restore document", nil)
				return
			}
		}
	}

	if err := q.RestoreDocumentSubtree(r.Context(), db.RestoreDocumentSubtreeParams{
		ID:        docID,
		TrashedAt: doc.TrashedAt,
	}); err != nil {
		s.logger.Error("restore_document_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to restore document", nil)
		return
	}

	if err := tx.Commit(r.Context()); err != nil {
		s.logger.Error("restore_document_commit_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to restore document", nil)
		return
	}

	restored, err := s.queries.GetDocumentByID(r.Context(), docID)
	if err != nil {
		httpx.WriteJSON(w, http.StatusOK, map[string]string{"status": "restored"})
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"document": restored})
}

func (s *Server) handleDeleteDocument(w http.ResponseWriter, r *http.Request) {
	docID, ok := parseUUIDParam(w, r, "docID")
	if !ok {
		return
	}
	if _, ok := s.authorize(w, r, uuid.Nil, docID, rbac.ActionDocDelete); !ok {
		return
	}

	doc, err := s.queries.GetDocumentByID(r.Context(), docID)
	if err != nil {
		httpx.WriteError(w, r, http.StatusNotFound, "not_found", "Document not found", nil)
		return
	}
	if doc.TrashedAt == nil {
		httpx.WriteError(w, r, http.StatusConflict, "must_be_trashed", "Move the document to trash before deleting permanently", nil)
		return
	}

	if err := s.queries.DeleteDocumentPermanently(r.Context(), docID); err != nil {
		s.logger.Error("delete_document_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to delete document", nil)
		return
	}
	s.hub.CloseRoom(docID, realtime.StatusDocDeleted, "document deleted")
	s.publishDocEvent(r.Context(), docID, map[string]any{"event": "doc_deleted", "doc_id": docID.String()})
	httpx.WriteJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}

func (s *Server) handleListFavorites(w http.ResponseWriter, r *http.Request) {
	wsID, ok := parseUUIDParam(w, r, "workspaceID")
	if !ok {
		return
	}
	if _, ok := s.authorize(w, r, wsID, uuid.Nil, rbac.ActionWorkspaceRead); !ok {
		return
	}
	uid := mw.UserIDFromContext(r.Context())
	docs, err := s.queries.ListFavoriteDocuments(r.Context(), db.ListFavoriteDocumentsParams{
		UserID:      uid,
		WorkspaceID: wsID,
	})
	if err != nil {
		s.logger.Error("list_favorites_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to list favorites", nil)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"favorites": docs})
}

func (s *Server) handleAddFavorite(w http.ResponseWriter, r *http.Request) {
	docID, ok := parseUUIDParam(w, r, "docID")
	if !ok {
		return
	}
	if _, ok := s.authorize(w, r, uuid.Nil, docID, rbac.ActionDocFavorite); !ok {
		return
	}
	uid := mw.UserIDFromContext(r.Context())
	if err := s.queries.AddFavorite(r.Context(), db.AddFavoriteParams{
		UserID: uid,
		DocID:  docID,
	}); err != nil {
		s.logger.Error("add_favorite_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to add favorite", nil)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]string{"status": "favorited"})
}

func (s *Server) handleRemoveFavorite(w http.ResponseWriter, r *http.Request) {
	docID, ok := parseUUIDParam(w, r, "docID")
	if !ok {
		return
	}
	if _, ok := s.authorize(w, r, uuid.Nil, docID, rbac.ActionDocFavorite); !ok {
		return
	}
	uid := mw.UserIDFromContext(r.Context())
	if err := s.queries.RemoveFavorite(r.Context(), db.RemoveFavoriteParams{
		UserID: uid,
		DocID:  docID,
	}); err != nil {
		s.logger.Error("remove_favorite_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to remove favorite", nil)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]string{"status": "unfavorited"})
}

type createShareLinkRequest struct {
	Role      string     `json:"role"`
	ExpiresAt *time.Time `json:"expires_at"`
}

func (s *Server) handleListShareLinks(w http.ResponseWriter, r *http.Request) {
	docID, ok := parseUUIDParam(w, r, "docID")
	if !ok {
		return
	}
	if _, ok := s.authorize(w, r, uuid.Nil, docID, rbac.ActionDocManageShares); !ok {
		return
	}
	links, err := s.queries.ListShareLinksByDoc(r.Context(), docID)
	if err != nil {
		s.logger.Error("list_share_links_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to list share links", nil)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"share_links": links})
}

func (s *Server) handleCreateShareLink(w http.ResponseWriter, r *http.Request) {
	docID, ok := parseUUIDParam(w, r, "docID")
	if !ok {
		return
	}
	if _, ok := s.authorize(w, r, uuid.Nil, docID, rbac.ActionDocManageShares); !ok {
		return
	}

	var req createShareLinkRequest
	if err := httpx.DecodeJSON(w, r, &req); err != nil {
		httpx.WriteError(w, r, http.StatusBadRequest, "invalid_request", err.Error(), nil)
		return
	}
	role := rbac.Role(strings.TrimSpace(req.Role))
	errs := httpx.ValidationErrors{}
	if !rbac.ValidInviteRole(role) {
		errs.Add("role", "must be one of viewer, commenter, editor")
	}
	if req.ExpiresAt != nil && !req.ExpiresAt.After(time.Now().UTC()) {
		errs.Add("expires_at", "must be in the future")
	}
	if errs.HasErrors() {
		httpx.WriteError(w, r, http.StatusBadRequest, "validation_error", "Invalid share link request", errs)
		return
	}

	rawToken, err := auth.GenerateOpaqueToken(32)
	if err != nil {
		s.logger.Error("share_token_gen_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to generate share token", nil)
		return
	}

	uid := mw.UserIDFromContext(r.Context())
	link, err := s.queries.CreateShareLink(r.Context(), db.CreateShareLinkParams{
		DocID:     docID,
		TokenHash: auth.HashToken(rawToken),
		Role:      string(role),
		CreatedBy: uuid.NullUUID{UUID: uid, Valid: true},
		ExpiresAt: req.ExpiresAt,
	})
	if err != nil {
		s.logger.Error("create_share_link_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to create share link", nil)
		return
	}

	shareURL := fmt.Sprintf("%s/share/%s", s.cfg.AppBaseURL, rawToken)
	_ = s.queries.RecordActivity(r.Context(), docID, uid, "shared", map[string]any{"role": string(role)})
	httpx.WriteJSON(w, http.StatusCreated, map[string]any{
		"share_link": map[string]any{
			"id":         link.ID,
			"doc_id":     link.DocID,
			"role":       link.Role,
			"created_by": link.CreatedBy,
			"expires_at": link.ExpiresAt,
			"created_at": link.CreatedAt,
		},
		"token":     rawToken,
		"share_url": shareURL,
	})
}

func (s *Server) handleRevokeShareLink(w http.ResponseWriter, r *http.Request) {
	docID, ok := parseUUIDParam(w, r, "docID")
	if !ok {
		return
	}
	linkID, ok := parseUUIDParam(w, r, "linkID")
	if !ok {
		return
	}
	if _, ok := s.authorize(w, r, uuid.Nil, docID, rbac.ActionDocManageShares); !ok {
		return
	}
	affected, err := s.queries.RevokeShareLink(r.Context(), db.RevokeShareLinkParams{
		ID:    linkID,
		DocID: docID,
	})
	if err != nil {
		s.logger.Error("revoke_share_link_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to revoke share link", nil)
		return
	}
	if affected == 0 {
		httpx.WriteError(w, r, http.StatusNotFound, "not_found", "Active share link not found", nil)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]string{"status": "revoked"})
}

func (s *Server) handleResolveShareLink(w http.ResponseWriter, r *http.Request) {
	rawToken := strings.TrimSpace(chi.URLParam(r, "token"))
	if rawToken == "" {
		httpx.WriteError(w, r, http.StatusBadRequest, "invalid_token", "Share token is required", nil)
		return
	}

	link, err := s.queries.GetShareLinkByTokenHash(r.Context(), auth.HashToken(rawToken))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			httpx.WriteError(w, r, http.StatusNotFound, "not_found", "Share link not found", nil)
			return
		}
		s.logger.Error("resolve_share_link_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to resolve share link", nil)
		return
	}
	if link.RevokedAt != nil {
		httpx.WriteError(w, r, http.StatusGone, "share_link_revoked", "This share link has been revoked", nil)
		return
	}
	if link.ExpiresAt != nil && !link.ExpiresAt.After(time.Now().UTC()) {
		httpx.WriteError(w, r, http.StatusGone, "share_link_expired", "This share link has expired", nil)
		return
	}

	doc, err := s.queries.GetDocumentByID(r.Context(), link.DocID)
	if err != nil || doc.TrashedAt != nil {
		httpx.WriteError(w, r, http.StatusNotFound, "not_found", "Document not found", nil)
		return
	}

	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"document":   doc,
		"role":       link.Role,
		"expires_at": link.ExpiresAt,
	})
}
