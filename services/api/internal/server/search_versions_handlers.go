package server

import (
	"encoding/base64"
	"errors"
	"net/http"
	"strings"

	"github.com/Shivu384/TANDEM/services/api/internal/db"
	"github.com/Shivu384/TANDEM/services/api/internal/httpx"
	mw "github.com/Shivu384/TANDEM/services/api/internal/middleware"
	"github.com/Shivu384/TANDEM/services/api/internal/rbac"
	"github.com/Shivu384/TANDEM/services/api/internal/realtime"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

func (s *Server) handleSearchDocuments(w http.ResponseWriter, r *http.Request) {
	wsID, ok := parseUUIDParam(w, r, "workspaceID")
	if !ok {
		return
	}
	if _, ok := s.authorize(w, r, wsID, uuid.Nil, rbac.ActionWorkspaceRead); !ok {
		return
	}

	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if q == "" {
		httpx.WriteJSON(w, http.StatusOK, map[string]any{"results": []db.SearchResultRow{}})
		return
	}
	if len(q) > 200 {
		httpx.WriteError(w, r, http.StatusBadRequest, "validation_error", "Search query is too long", map[string]string{"q": "must be at most 200 characters"})
		return
	}

	results, err := s.queries.SearchWorkspaceDocuments(r.Context(), db.SearchWorkspaceDocumentsParams{
		WorkspaceID: wsID,
		Query:       q,
		Limit:       25,
	})
	if err != nil {
		s.logger.Error("search_documents_failed", "workspace_id", wsID, "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to search documents", nil)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"results": results})
}

func (s *Server) handleListVersions(w http.ResponseWriter, r *http.Request) {
	docID, ok := parseUUIDParam(w, r, "docID")
	if !ok {
		return
	}
	if _, ok := s.authorize(w, r, uuid.Nil, docID, rbac.ActionDocRead); !ok {
		return
	}

	versions, err := s.queries.ListDocVersions(r.Context(), docID)
	if err != nil {
		s.logger.Error("list_versions_failed", "doc_id", docID, "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to list versions", nil)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"versions": versions})
}

type createVersionRequest struct {
	Name string `json:"name"`
	Data string `json:"data"` // base64-encoded Yjs update snapshot
}

func (s *Server) handleCreateVersion(w http.ResponseWriter, r *http.Request) {
	docID, ok := parseUUIDParam(w, r, "docID")
	if !ok {
		return
	}
	if _, ok := s.authorize(w, r, uuid.Nil, docID, rbac.ActionDocUpdate); !ok {
		return
	}

	var req createVersionRequest
	if err := httpx.DecodeJSON(w, r, &req); err != nil {
		httpx.WriteError(w, r, http.StatusBadRequest, "invalid_request", err.Error(), nil)
		return
	}
	req.Name = strings.TrimSpace(req.Name)
	if !httpx.ValidLength(req.Name, 1, 120) {
		httpx.WriteError(w, r, http.StatusBadRequest, "validation_error", "Invalid version name", map[string]string{"name": "must be between 1 and 120 characters"})
		return
	}

	var data []byte
	if strings.TrimSpace(req.Data) != "" {
		decoded, err := base64.StdEncoding.DecodeString(req.Data)
		if err != nil {
			httpx.WriteError(w, r, http.StatusBadRequest, "validation_error", "Invalid base64 version data", map[string]string{"data": "must be valid base64"})
			return
		}
		if len(decoded) > 5<<20 {
			httpx.WriteError(w, r, http.StatusBadRequest, "validation_error", "Version snapshot exceeds 5 MB limit", nil)
			return
		}
		data = decoded
	} else {
		snap, err := s.queries.GetLatestDocSnapshot(r.Context(), docID)
		if err == nil && len(snap.Data) > 0 {
			data = snap.Data
		} else {
			data = realtime.EmptyYjsUpdate
		}
	}

	uid := mw.UserIDFromContext(r.Context())
	ver, err := s.queries.CreateDocVersion(r.Context(), db.CreateDocVersionParams{
		DocID:     docID,
		Name:      req.Name,
		Data:      data,
		CreatedBy: uuid.NullUUID{UUID: uid, Valid: true},
	})
	if err != nil {
		s.logger.Error("create_version_failed", "doc_id", docID, "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to save version", nil)
		return
	}
	_ = s.queries.RecordActivity(r.Context(), docID, uid, "version_saved", map[string]any{"version_id": ver.ID.String(), "name": ver.Name})

	httpx.WriteJSON(w, http.StatusCreated, map[string]any{"version": ver})
}

func (s *Server) handleGetVersion(w http.ResponseWriter, r *http.Request) {
	docID, ok := parseUUIDParam(w, r, "docID")
	if !ok {
		return
	}
	versionID, ok := parseUUIDParam(w, r, "versionID")
	if !ok {
		return
	}
	if _, ok := s.authorize(w, r, uuid.Nil, docID, rbac.ActionDocRead); !ok {
		return
	}

	ver, err := s.queries.GetDocVersionByID(r.Context(), versionID, docID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			httpx.WriteError(w, r, http.StatusNotFound, "not_found", "Version not found", nil)
			return
		}
		s.logger.Error("get_version_failed", "doc_id", docID, "version_id", versionID, "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to fetch version", nil)
		return
	}

	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"version": ver.DocVersionMeta,
		"data":    base64.StdEncoding.EncodeToString(ver.Data),
	})
}
