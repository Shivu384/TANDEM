package server

import (
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/Shivu384/TANDEM/services/api/internal/auth"
	"github.com/Shivu384/TANDEM/services/api/internal/db"
	"github.com/Shivu384/TANDEM/services/api/internal/httpx"
	mw "github.com/Shivu384/TANDEM/services/api/internal/middleware"
	"github.com/Shivu384/TANDEM/services/api/internal/rbac"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type workspaceRequest struct {
	Name string `json:"name"`
}

func (s *Server) handleListWorkspaces(w http.ResponseWriter, r *http.Request) {
	uid := mw.UserIDFromContext(r.Context())
	rows, err := s.queries.ListWorkspacesForUser(r.Context(), uid)
	if err != nil {
		s.logger.Error("list_workspaces_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to list workspaces", nil)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"workspaces": rows})
}

func (s *Server) handleCreateWorkspace(w http.ResponseWriter, r *http.Request) {
	var req workspaceRequest
	if err := httpx.DecodeJSON(w, r, &req); err != nil {
		httpx.WriteError(w, r, http.StatusBadRequest, "invalid_request", err.Error(), nil)
		return
	}
	req.Name = strings.TrimSpace(req.Name)
	if !httpx.ValidLength(req.Name, 1, 100) {
		httpx.WriteError(w, r, http.StatusBadRequest, "validation_error", "Invalid workspace name", map[string]string{"name": "must be between 1 and 100 characters"})
		return
	}

	uid := mw.UserIDFromContext(r.Context())
	tx, err := s.pool.Begin(r.Context())
	if err != nil {
		s.logger.Error("create_workspace_tx_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to create workspace", nil)
		return
	}
	defer func() { _ = tx.Rollback(r.Context()) }()
	q := s.queries.WithTx(tx)

	ws, err := q.CreateWorkspace(r.Context(), db.CreateWorkspaceParams{
		Name:      req.Name,
		CreatedBy: uuid.NullUUID{UUID: uid, Valid: true},
	})
	if err != nil {
		s.logger.Error("create_workspace_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to create workspace", nil)
		return
	}

	if _, err := q.AddWorkspaceMember(r.Context(), db.AddWorkspaceMemberParams{
		WorkspaceID: ws.ID,
		UserID:      uid,
		Role:        string(rbac.RoleOwner),
	}); err != nil {
		s.logger.Error("add_workspace_owner_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to create workspace", nil)
		return
	}

	if err := tx.Commit(r.Context()); err != nil {
		s.logger.Error("create_workspace_commit_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to create workspace", nil)
		return
	}

	httpx.WriteJSON(w, http.StatusCreated, map[string]any{
		"workspace": ws,
		"role":      rbac.RoleOwner,
	})
}

func (s *Server) handleGetWorkspace(w http.ResponseWriter, r *http.Request) {
	wsID, ok := parseUUIDParam(w, r, "workspaceID")
	if !ok {
		return
	}
	decision, ok := s.authorize(w, r, wsID, uuid.Nil, rbac.ActionWorkspaceRead)
	if !ok {
		return
	}

	ws, err := s.queries.GetWorkspaceByID(r.Context(), wsID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			httpx.WriteError(w, r, http.StatusNotFound, "not_found", "Workspace not found", nil)
			return
		}
		s.logger.Error("get_workspace_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to fetch workspace", nil)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"workspace": ws,
		"role":      decision.Role,
	})
}

func (s *Server) handleUpdateWorkspace(w http.ResponseWriter, r *http.Request) {
	wsID, ok := parseUUIDParam(w, r, "workspaceID")
	if !ok {
		return
	}
	if _, ok := s.authorize(w, r, wsID, uuid.Nil, rbac.ActionWorkspaceUpdate); !ok {
		return
	}

	var req workspaceRequest
	if err := httpx.DecodeJSON(w, r, &req); err != nil {
		httpx.WriteError(w, r, http.StatusBadRequest, "invalid_request", err.Error(), nil)
		return
	}
	req.Name = strings.TrimSpace(req.Name)
	if !httpx.ValidLength(req.Name, 1, 100) {
		httpx.WriteError(w, r, http.StatusBadRequest, "validation_error", "Invalid workspace name", map[string]string{"name": "must be between 1 and 100 characters"})
		return
	}

	ws, err := s.queries.UpdateWorkspaceName(r.Context(), db.UpdateWorkspaceNameParams{
		ID:   wsID,
		Name: req.Name,
	})
	if err != nil {
		s.logger.Error("update_workspace_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to update workspace", nil)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"workspace": ws})
}

func (s *Server) handleDeleteWorkspace(w http.ResponseWriter, r *http.Request) {
	wsID, ok := parseUUIDParam(w, r, "workspaceID")
	if !ok {
		return
	}
	if _, ok := s.authorize(w, r, wsID, uuid.Nil, rbac.ActionWorkspaceDelete); !ok {
		return
	}
	if err := s.queries.DeleteWorkspace(r.Context(), wsID); err != nil {
		s.logger.Error("delete_workspace_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to delete workspace", nil)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}

func (s *Server) handleListMembers(w http.ResponseWriter, r *http.Request) {
	wsID, ok := parseUUIDParam(w, r, "workspaceID")
	if !ok {
		return
	}
	if _, ok := s.authorize(w, r, wsID, uuid.Nil, rbac.ActionWorkspaceRead); !ok {
		return
	}
	members, err := s.queries.ListWorkspaceMembers(r.Context(), wsID)
	if err != nil {
		s.logger.Error("list_members_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to list members", nil)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"members": members})
}

type updateMemberRoleRequest struct {
	Role string `json:"role"`
}

func (s *Server) handleUpdateMemberRole(w http.ResponseWriter, r *http.Request) {
	wsID, ok := parseUUIDParam(w, r, "workspaceID")
	if !ok {
		return
	}
	memberID, ok := parseUUIDParam(w, r, "memberID")
	if !ok {
		return
	}
	if _, ok := s.authorize(w, r, wsID, uuid.Nil, rbac.ActionWorkspaceManageMembers); !ok {
		return
	}

	var req updateMemberRoleRequest
	if err := httpx.DecodeJSON(w, r, &req); err != nil {
		httpx.WriteError(w, r, http.StatusBadRequest, "invalid_request", err.Error(), nil)
		return
	}
	newRole := rbac.Role(strings.TrimSpace(req.Role))
	if !newRole.Valid() {
		httpx.WriteError(w, r, http.StatusBadRequest, "validation_error", "Invalid role", map[string]string{"role": "must be one of owner, editor, commenter, viewer"})
		return
	}

	tx, err := s.pool.Begin(r.Context())
	if err != nil {
		s.logger.Error("update_member_tx_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to update member role", nil)
		return
	}
	defer func() { _ = tx.Rollback(r.Context()) }()
	q := s.queries.WithTx(tx)

	members, err := q.ListWorkspaceMembersForUpdate(r.Context(), wsID)
	if err != nil {
		s.logger.Error("lock_members_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to update member role", nil)
		return
	}

	var target *db.WorkspaceMember
	ownerCount := 0
	for i := range members {
		if members[i].Role == string(rbac.RoleOwner) {
			ownerCount++
		}
		if members[i].UserID == memberID {
			target = &members[i]
		}
	}
	if target == nil {
		httpx.WriteError(w, r, http.StatusNotFound, "not_found", "Workspace member not found", nil)
		return
	}

	if target.Role == string(rbac.RoleOwner) && newRole != rbac.RoleOwner && ownerCount <= 1 {
		httpx.WriteError(w, r, http.StatusConflict, "last_owner", "Cannot demote the last owner; transfer ownership first", nil)
		return
	}

	updated, err := q.UpdateWorkspaceMemberRole(r.Context(), db.UpdateWorkspaceMemberRoleParams{
		WorkspaceID: wsID,
		UserID:      memberID,
		Role:        string(newRole),
	})
	if err != nil {
		s.logger.Error("update_member_role_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to update member role", nil)
		return
	}

	if err := tx.Commit(r.Context()); err != nil {
		s.logger.Error("update_member_commit_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to update member role", nil)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"member": updated})
}

func (s *Server) handleRemoveMember(w http.ResponseWriter, r *http.Request) {
	wsID, ok := parseUUIDParam(w, r, "workspaceID")
	if !ok {
		return
	}
	memberID, ok := parseUUIDParam(w, r, "memberID")
	if !ok {
		return
	}
	if _, ok := s.authorize(w, r, wsID, uuid.Nil, rbac.ActionWorkspaceManageMembers); !ok {
		return
	}

	tx, err := s.pool.Begin(r.Context())
	if err != nil {
		s.logger.Error("remove_member_tx_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to remove member", nil)
		return
	}
	defer func() { _ = tx.Rollback(r.Context()) }()
	q := s.queries.WithTx(tx)

	members, err := q.ListWorkspaceMembersForUpdate(r.Context(), wsID)
	if err != nil {
		s.logger.Error("lock_members_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to remove member", nil)
		return
	}

	var target *db.WorkspaceMember
	ownerCount := 0
	for i := range members {
		if members[i].Role == string(rbac.RoleOwner) {
			ownerCount++
		}
		if members[i].UserID == memberID {
			target = &members[i]
		}
	}
	if target == nil {
		httpx.WriteError(w, r, http.StatusNotFound, "not_found", "Workspace member not found", nil)
		return
	}
	if target.Role == string(rbac.RoleOwner) && ownerCount <= 1 {
		httpx.WriteError(w, r, http.StatusConflict, "last_owner", "Cannot remove the last owner; transfer ownership first", nil)
		return
	}

	if err := q.RemoveWorkspaceMember(r.Context(), db.RemoveWorkspaceMemberParams{
		WorkspaceID: wsID,
		UserID:      memberID,
	}); err != nil {
		s.logger.Error("remove_member_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to remove member", nil)
		return
	}

	if err := tx.Commit(r.Context()); err != nil {
		s.logger.Error("remove_member_commit_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to remove member", nil)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]string{"status": "removed"})
}

func (s *Server) handleLeaveWorkspace(w http.ResponseWriter, r *http.Request) {
	wsID, ok := parseUUIDParam(w, r, "workspaceID")
	if !ok {
		return
	}
	if _, ok := s.authorize(w, r, wsID, uuid.Nil, rbac.ActionWorkspaceRead); !ok {
		return
	}
	uid := mw.UserIDFromContext(r.Context())

	tx, err := s.pool.Begin(r.Context())
	if err != nil {
		s.logger.Error("leave_workspace_tx_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to leave workspace", nil)
		return
	}
	defer func() { _ = tx.Rollback(r.Context()) }()
	q := s.queries.WithTx(tx)

	members, err := q.ListWorkspaceMembersForUpdate(r.Context(), wsID)
	if err != nil {
		s.logger.Error("lock_members_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to leave workspace", nil)
		return
	}

	var self *db.WorkspaceMember
	ownerCount := 0
	for i := range members {
		if members[i].Role == string(rbac.RoleOwner) {
			ownerCount++
		}
		if members[i].UserID == uid {
			self = &members[i]
		}
	}
	if self == nil {
		httpx.WriteError(w, r, http.StatusForbidden, "forbidden", "Not a member of this workspace", nil)
		return
	}
	if self.Role == string(rbac.RoleOwner) && ownerCount <= 1 {
		httpx.WriteError(w, r, http.StatusConflict, "owner_cannot_leave", "Owner cannot leave without transferring ownership first", nil)
		return
	}

	if err := q.RemoveWorkspaceMember(r.Context(), db.RemoveWorkspaceMemberParams{
		WorkspaceID: wsID,
		UserID:      uid,
	}); err != nil {
		s.logger.Error("leave_workspace_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to leave workspace", nil)
		return
	}

	if err := tx.Commit(r.Context()); err != nil {
		s.logger.Error("leave_workspace_commit_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to leave workspace", nil)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]string{"status": "left"})
}

type createInviteRequest struct {
	Email string `json:"email"`
	Role  string `json:"role"`
}

func (s *Server) handleListInvites(w http.ResponseWriter, r *http.Request) {
	wsID, ok := parseUUIDParam(w, r, "workspaceID")
	if !ok {
		return
	}
	if _, ok := s.authorize(w, r, wsID, uuid.Nil, rbac.ActionWorkspaceManageInvites); !ok {
		return
	}
	invites, err := s.queries.ListWorkspaceInvites(r.Context(), wsID)
	if err != nil {
		s.logger.Error("list_invites_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to list invites", nil)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"invites": invites})
}

func (s *Server) handleCreateInvite(w http.ResponseWriter, r *http.Request) {
	wsID, ok := parseUUIDParam(w, r, "workspaceID")
	if !ok {
		return
	}
	if _, ok := s.authorize(w, r, wsID, uuid.Nil, rbac.ActionWorkspaceManageInvites); !ok {
		return
	}

	var req createInviteRequest
	if err := httpx.DecodeJSON(w, r, &req); err != nil {
		httpx.WriteError(w, r, http.StatusBadRequest, "invalid_request", err.Error(), nil)
		return
	}
	req.Email = httpx.NormalizeEmail(req.Email)
	role := rbac.Role(strings.TrimSpace(req.Role))

	errs := httpx.ValidationErrors{}
	if !httpx.ValidEmail(req.Email) {
		errs.Add("email", "must be a valid email address")
	}
	if !rbac.ValidInviteRole(role) {
		errs.Add("role", "must be one of editor, commenter, viewer")
	}
	if errs.HasErrors() {
		httpx.WriteError(w, r, http.StatusBadRequest, "validation_error", "Invalid invite request", errs)
		return
	}

	rawToken, err := auth.GenerateOpaqueToken(32)
	if err != nil {
		s.logger.Error("invite_token_gen_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to generate invite token", nil)
		return
	}

	uid := mw.UserIDFromContext(r.Context())
	expiresAt := time.Now().UTC().Add(s.cfg.InviteTTL)

	inv, err := s.queries.CreateInvite(r.Context(), db.CreateInviteParams{
		WorkspaceID: wsID,
		Email:       req.Email,
		Role:        string(role),
		TokenHash:   auth.HashToken(rawToken),
		InvitedBy:   uuid.NullUUID{UUID: uid, Valid: true},
		ExpiresAt:   expiresAt,
	})
	if err != nil {
		s.logger.Error("create_invite_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to create invite", nil)
		return
	}

	inviteURL := fmt.Sprintf("%s/invites/%s", s.cfg.AppBaseURL, rawToken)
	if invitedUser, uErr := s.queries.GetUserByEmail(r.Context(), req.Email); uErr == nil {
		s.emitNotification(r.Context(), invitedUser.ID, "invite", wsID, uuid.Nil, uid, map[string]any{
			"invite_id": inv.ID.String(),
			"role":      string(role),
			"token":     rawToken,
		})
	}
	if s.cfg.IsDev() {
		s.logger.Info("dev_invite_link",
			"workspace_id", wsID,
			"email", req.Email,
			"role", role,
			"invite_url", inviteURL,
			"expires_at", expiresAt,
		)
	}

	httpx.WriteJSON(w, http.StatusCreated, map[string]any{
		"invite": map[string]any{
			"id":           inv.ID,
			"workspace_id": inv.WorkspaceID,
			"email":        inv.Email,
			"role":         inv.Role,
			"invited_by":   inv.InvitedBy,
			"expires_at":   inv.ExpiresAt,
			"created_at":   inv.CreatedAt,
		},
		"token":      rawToken,
		"invite_url": inviteURL,
	})
}

func (s *Server) handleRevokeInvite(w http.ResponseWriter, r *http.Request) {
	wsID, ok := parseUUIDParam(w, r, "workspaceID")
	if !ok {
		return
	}
	invID, ok := parseUUIDParam(w, r, "inviteID")
	if !ok {
		return
	}
	if _, ok := s.authorize(w, r, wsID, uuid.Nil, rbac.ActionWorkspaceManageInvites); !ok {
		return
	}
	affected, err := s.queries.RevokeInvite(r.Context(), db.RevokeInviteParams{
		ID:          invID,
		WorkspaceID: wsID,
	})
	if err != nil {
		s.logger.Error("revoke_invite_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to revoke invite", nil)
		return
	}
	if affected == 0 {
		httpx.WriteError(w, r, http.StatusNotFound, "not_found", "Active invite not found", nil)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]string{"status": "revoked"})
}

func (s *Server) handleAcceptInvite(w http.ResponseWriter, r *http.Request) {
	rawToken := strings.TrimSpace(chi.URLParam(r, "token"))
	if rawToken == "" {
		httpx.WriteError(w, r, http.StatusBadRequest, "invalid_token", "Invite token is required", nil)
		return
	}

	uid := mw.UserIDFromContext(r.Context())
	user, err := s.queries.GetUserByID(r.Context(), uid)
	if err != nil {
		httpx.WriteError(w, r, http.StatusUnauthorized, "unauthorized", "User not found", nil)
		return
	}

	tx, err := s.pool.Begin(r.Context())
	if err != nil {
		s.logger.Error("accept_invite_tx_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to accept invite", nil)
		return
	}
	defer func() { _ = tx.Rollback(r.Context()) }()
	q := s.queries.WithTx(tx)

	inv, err := q.GetInviteByTokenHashForUpdate(r.Context(), auth.HashToken(rawToken))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			httpx.WriteError(w, r, http.StatusNotFound, "not_found", "Invite not found", nil)
			return
		}
		s.logger.Error("get_invite_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to accept invite", nil)
		return
	}

	if inv.RevokedAt != nil {
		httpx.WriteError(w, r, http.StatusGone, "invite_revoked", "This invite has been revoked", nil)
		return
	}
	if inv.AcceptedAt != nil {
		httpx.WriteError(w, r, http.StatusConflict, "invite_used", "This invite has already been accepted", nil)
		return
	}
	if !inv.ExpiresAt.After(time.Now().UTC()) {
		httpx.WriteError(w, r, http.StatusGone, "invite_expired", "This invite has expired", nil)
		return
	}
	if httpx.NormalizeEmail(inv.Email) != httpx.NormalizeEmail(user.Email) {
		httpx.WriteError(w, r, http.StatusForbidden, "email_mismatch", "This invite was issued for a different email address", nil)
		return
	}

	if _, err := q.GetWorkspaceMember(r.Context(), db.GetWorkspaceMemberParams{
		WorkspaceID: inv.WorkspaceID,
		UserID:      uid,
	}); err == nil {
		httpx.WriteError(w, r, http.StatusConflict, "already_member", "You are already a member of this workspace", nil)
		return
	} else if !errors.Is(err, pgx.ErrNoRows) {
		s.logger.Error("check_member_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to accept invite", nil)
		return
	}

	member, err := q.AddWorkspaceMember(r.Context(), db.AddWorkspaceMemberParams{
		WorkspaceID: inv.WorkspaceID,
		UserID:      uid,
		Role:        inv.Role,
	})
	if err != nil {
		s.logger.Error("add_invited_member_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to accept invite", nil)
		return
	}

	if _, err := q.AcceptInvite(r.Context(), db.AcceptInviteParams{
		ID:         inv.ID,
		AcceptedBy: uuid.NullUUID{UUID: uid, Valid: true},
	}); err != nil {
		s.logger.Error("mark_invite_accepted_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to accept invite", nil)
		return
	}

	if err := tx.Commit(r.Context()); err != nil {
		s.logger.Error("accept_invite_commit_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to accept invite", nil)
		return
	}

	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"member": member,
	})
}
