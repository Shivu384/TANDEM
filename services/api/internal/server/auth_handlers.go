package server

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/Shivu384/TANDEM/services/api/internal/auth"
	"github.com/Shivu384/TANDEM/services/api/internal/db"
	"github.com/Shivu384/TANDEM/services/api/internal/httpx"
	mw "github.com/Shivu384/TANDEM/services/api/internal/middleware"
	"github.com/Shivu384/TANDEM/services/api/internal/rbac"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

type userDTO struct {
	ID        uuid.UUID `json:"id"`
	Email     string    `json:"email"`
	Name      string    `json:"name"`
	AvatarURL *string   `json:"avatar_url"`
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
}

func toUserDTO(u db.User) userDTO {
	var avatar *string
	if u.AvatarUrl.Valid {
		v := u.AvatarUrl.String
		avatar = &v
	}
	return userDTO{
		ID:        u.ID,
		Email:     u.Email,
		Name:      u.Name,
		AvatarURL: avatar,
		CreatedAt: u.CreatedAt,
		UpdatedAt: u.UpdatedAt,
	}
}

func (s *Server) setCSRFCookie(w http.ResponseWriter) (string, error) {
	tok, err := auth.GenerateOpaqueToken(32)
	if err != nil {
		return "", err
	}
	http.SetCookie(w, &http.Cookie{
		Name:     mw.CSRFCookieName,
		Value:    tok,
		Path:     "/",
		MaxAge:   int(s.cfg.RefreshTokenTTL.Seconds()),
		HttpOnly: false,
		Secure:   s.cfg.CookieSecure,
		SameSite: http.SameSiteLaxMode,
	})
	return tok, nil
}

func (s *Server) setAuthCookies(w http.ResponseWriter, accessToken, refreshToken string) error {
	http.SetCookie(w, &http.Cookie{
		Name:     mw.AccessCookieName,
		Value:    accessToken,
		Path:     "/",
		MaxAge:   int(s.cfg.AccessTokenTTL.Seconds()),
		HttpOnly: true,
		Secure:   s.cfg.CookieSecure,
		SameSite: http.SameSiteLaxMode,
	})
	http.SetCookie(w, &http.Cookie{
		Name:     mw.RefreshCookieName,
		Value:    refreshToken,
		Path:     "/api/v1/auth",
		MaxAge:   int(s.cfg.RefreshTokenTTL.Seconds()),
		HttpOnly: true,
		Secure:   s.cfg.CookieSecure,
		SameSite: http.SameSiteLaxMode,
	})
	_, err := s.setCSRFCookie(w)
	return err
}

func (s *Server) clearAuthCookies(w http.ResponseWriter) {
	http.SetCookie(w, &http.Cookie{
		Name:     mw.AccessCookieName,
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   s.cfg.CookieSecure,
		SameSite: http.SameSiteLaxMode,
	})
	http.SetCookie(w, &http.Cookie{
		Name:     mw.RefreshCookieName,
		Value:    "",
		Path:     "/api/v1/auth",
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   s.cfg.CookieSecure,
		SameSite: http.SameSiteLaxMode,
	})
}

func (s *Server) handleCSRF(w http.ResponseWriter, r *http.Request) {
	if c, err := r.Cookie(mw.CSRFCookieName); err == nil && c.Value != "" {
		httpx.WriteJSON(w, http.StatusOK, map[string]string{"csrf_token": c.Value})
		return
	}
	tok, err := s.setCSRFCookie(w)
	if err != nil {
		s.logger.Error("csrf_generate_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to issue CSRF token", nil)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]string{"csrf_token": tok})
}

func (s *Server) issueSession(ctx context.Context, w http.ResponseWriter, user db.User, familyID uuid.UUID) error {
	accessTok, _, err := s.tokens.SignAccessToken(user.ID, user.Email)
	if err != nil {
		return err
	}
	refreshTok, err := auth.GenerateOpaqueToken(32)
	if err != nil {
		return err
	}
	if familyID == uuid.Nil {
		familyID = uuid.New()
	}
	_, err = s.queries.CreateRefreshToken(ctx, db.CreateRefreshTokenParams{
		UserID:    user.ID,
		FamilyID:  familyID,
		TokenHash: auth.HashToken(refreshTok),
		ExpiresAt: time.Now().UTC().Add(s.cfg.RefreshTokenTTL),
	})
	if err != nil {
		return err
	}
	return s.setAuthCookies(w, accessTok, refreshTok)
}

type signupRequest struct {
	Email    string `json:"email"`
	Password string `json:"password"`
	Name     string `json:"name"`
}

func (s *Server) handleSignup(w http.ResponseWriter, r *http.Request) {
	var req signupRequest
	if err := httpx.DecodeJSON(w, r, &req); err != nil {
		httpx.WriteError(w, r, http.StatusBadRequest, "invalid_request", err.Error(), nil)
		return
	}
	req.Email = httpx.NormalizeEmail(req.Email)
	req.Name = strings.TrimSpace(req.Name)

	errs := httpx.ValidationErrors{}
	if !httpx.ValidEmail(req.Email) {
		errs.Add("email", "must be a valid email address")
	}
	if !httpx.ValidLength(req.Name, 1, 100) {
		errs.Add("name", "must be between 1 and 100 characters")
	}
	if len(req.Password) < 8 || len(req.Password) > 128 {
		errs.Add("password", "must be between 8 and 128 characters")
	}
	if errs.HasErrors() {
		httpx.WriteError(w, r, http.StatusBadRequest, "validation_error", "Invalid signup request", errs)
		return
	}

	pwHash, err := auth.HashPassword(req.Password)
	if err != nil {
		s.logger.Error("password_hash_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to process signup", nil)
		return
	}

	user, err := s.queries.CreateUser(r.Context(), db.CreateUserParams{
		Email:        req.Email,
		Name:         req.Name,
		PasswordHash: pwHash,
	})
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			httpx.WriteError(w, r, http.StatusConflict, "email_taken", "An account with this email already exists", nil)
			return
		}
		s.logger.Error("create_user_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to create account", nil)
		return
	}

	if err := s.issueSession(r.Context(), w, user, uuid.Nil); err != nil {
		s.logger.Error("issue_session_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to create session", nil)
		return
	}

	httpx.WriteJSON(w, http.StatusCreated, map[string]any{"user": toUserDTO(user)})
}

type loginRequest struct {
	Email    string `json:"email"`
	Password string `json:"password"`
}

func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) {
	var req loginRequest
	if err := httpx.DecodeJSON(w, r, &req); err != nil {
		httpx.WriteError(w, r, http.StatusBadRequest, "invalid_request", err.Error(), nil)
		return
	}
	req.Email = httpx.NormalizeEmail(req.Email)

	errs := httpx.ValidationErrors{}
	if !httpx.ValidEmail(req.Email) {
		errs.Add("email", "must be a valid email address")
	}
	if req.Password == "" {
		errs.Add("password", "is required")
	}
	if errs.HasErrors() {
		httpx.WriteError(w, r, http.StatusBadRequest, "validation_error", "Invalid login request", errs)
		return
	}

	ip := clientIP(r)
	ipKey := "ip:" + ip
	acctKey := fmt.Sprintf("ip_email:%s:%s", ip, req.Email)

	if allowed, retryAfter, err := s.authRdb.CheckLoginRateLimit(r.Context(), ipKey, s.cfg.LoginIPLimitMax, s.cfg.LoginRateLimitWindow); err != nil {
		s.logger.Error("login_rate_limit_error", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to verify rate limit", nil)
		return
	} else if !allowed {
		w.Header().Set("Retry-After", strconv.Itoa(max(1, int(retryAfter.Seconds()))))
		httpx.WriteError(w, r, http.StatusTooManyRequests, "rate_limited", "Too many login attempts; please try again later", nil)
		return
	}

	if allowed, retryAfter, err := s.authRdb.CheckLoginRateLimit(r.Context(), acctKey, s.cfg.LoginRateLimitMax, s.cfg.LoginRateLimitWindow); err != nil {
		s.logger.Error("login_rate_limit_error", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to verify rate limit", nil)
		return
	} else if !allowed {
		w.Header().Set("Retry-After", strconv.Itoa(max(1, int(retryAfter.Seconds()))))
		httpx.WriteError(w, r, http.StatusTooManyRequests, "rate_limited", "Too many login attempts; please try again later", nil)
		return
	}

	user, err := s.queries.GetUserByEmail(r.Context(), req.Email)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			httpx.WriteError(w, r, http.StatusUnauthorized, "invalid_credentials", "Invalid email or password", nil)
			return
		}
		s.logger.Error("get_user_by_email_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Login failed", nil)
		return
	}

	ok, err := auth.VerifyPassword(req.Password, user.PasswordHash)
	if err != nil {
		s.logger.Error("verify_password_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Login failed", nil)
		return
	}
	if !ok {
		httpx.WriteError(w, r, http.StatusUnauthorized, "invalid_credentials", "Invalid email or password", nil)
		return
	}

	// Best-effort clear of the per-account rate limit bucket on successful login.
	_ = s.authRdb.ClearLoginRateLimit(r.Context(), acctKey)

	if err := s.issueSession(r.Context(), w, user, uuid.Nil); err != nil {
		s.logger.Error("issue_session_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to create session", nil)
		return
	}

	httpx.WriteJSON(w, http.StatusOK, map[string]any{"user": toUserDTO(user)})
}

func (s *Server) handleRefresh(w http.ResponseWriter, r *http.Request) {
	c, err := r.Cookie(mw.RefreshCookieName)
	if err != nil || c.Value == "" {
		httpx.WriteError(w, r, http.StatusUnauthorized, "unauthorized", "Refresh token is required", nil)
		return
	}

	hash := auth.HashToken(c.Value)
	tx, err := s.pool.Begin(r.Context())
	if err != nil {
		s.logger.Error("refresh_tx_begin_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to refresh session", nil)
		return
	}
	defer func() { _ = tx.Rollback(r.Context()) }()
	q := s.queries.WithTx(tx)

	rt, err := q.GetRefreshTokenByHashForUpdate(r.Context(), hash)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			s.clearAuthCookies(w)
			httpx.WriteError(w, r, http.StatusUnauthorized, "invalid_token", "Invalid refresh token", nil)
			return
		}
		s.logger.Error("refresh_lookup_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to refresh session", nil)
		return
	}

	// Reuse detection: if token was already revoked or rotated, revoke the entire family.
	if rt.RevokedAt != nil || rt.ReplacedBy.Valid {
		if err := q.RevokeRefreshTokenFamily(r.Context(), rt.FamilyID); err != nil {
			s.logger.Error("refresh_family_revoke_failed", "error", err, "family_id", rt.FamilyID)
			httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to refresh session", nil)
			return
		}
		if err := tx.Commit(r.Context()); err != nil {
			s.logger.Error("refresh_family_commit_failed", "error", err, "family_id", rt.FamilyID)
			httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to refresh session", nil)
			return
		}
		s.logger.Warn("refresh_token_reuse_detected", "user_id", rt.UserID, "family_id", rt.FamilyID)
		s.clearAuthCookies(w)
		httpx.WriteError(w, r, http.StatusUnauthorized, "refresh_token_reused", "Refresh token reuse detected; session revoked", nil)
		return
	}

	if !rt.ExpiresAt.After(time.Now().UTC()) {
		if err := q.RevokeRefreshToken(r.Context(), rt.ID); err != nil {
			s.logger.Error("refresh_revoke_expired_failed", "error", err)
		}
		_ = tx.Commit(r.Context())
		s.clearAuthCookies(w)
		httpx.WriteError(w, r, http.StatusUnauthorized, "token_expired", "Refresh token has expired", nil)
		return
	}

	user, err := q.GetUserByID(r.Context(), rt.UserID)
	if err != nil {
		s.clearAuthCookies(w)
		httpx.WriteError(w, r, http.StatusUnauthorized, "unauthorized", "User not found", nil)
		return
	}

	newRaw, err := auth.GenerateOpaqueToken(32)
	if err != nil {
		s.logger.Error("refresh_gen_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to rotate token", nil)
		return
	}
	newRT, err := q.CreateRefreshToken(r.Context(), db.CreateRefreshTokenParams{
		UserID:    user.ID,
		FamilyID:  rt.FamilyID,
		TokenHash: auth.HashToken(newRaw),
		ExpiresAt: time.Now().UTC().Add(s.cfg.RefreshTokenTTL),
	})
	if err != nil {
		s.logger.Error("refresh_insert_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to rotate token", nil)
		return
	}
	if err := q.RotateRefreshToken(r.Context(), db.RotateRefreshTokenParams{
		ID:         rt.ID,
		ReplacedBy: uuid.NullUUID{UUID: newRT.ID, Valid: true},
	}); err != nil {
		s.logger.Error("refresh_rotate_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to rotate token", nil)
		return
	}

	if err := tx.Commit(r.Context()); err != nil {
		s.logger.Error("refresh_commit_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to refresh session", nil)
		return
	}

	accessTok, _, err := s.tokens.SignAccessToken(user.ID, user.Email)
	if err != nil {
		s.logger.Error("access_sign_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to sign access token", nil)
		return
	}
	if err := s.setAuthCookies(w, accessTok, newRaw); err != nil {
		s.logger.Error("set_cookies_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to set cookies", nil)
		return
	}

	httpx.WriteJSON(w, http.StatusOK, map[string]any{"user": toUserDTO(user)})
}

func (s *Server) handleLogout(w http.ResponseWriter, r *http.Request) {
	if c, err := r.Cookie(mw.RefreshCookieName); err == nil && c.Value != "" {
		if err := s.queries.RevokeRefreshTokenByHash(r.Context(), auth.HashToken(c.Value)); err != nil {
			s.logger.Error("logout_revoke_failed", "error", err)
		}
	}
	s.clearAuthCookies(w)
	httpx.WriteJSON(w, http.StatusOK, map[string]string{"status": "logged_out"})
}

func (s *Server) handleMe(w http.ResponseWriter, r *http.Request) {
	uid := mw.UserIDFromContext(r.Context())
	user, err := s.queries.GetUserByID(r.Context(), uid)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			httpx.WriteError(w, r, http.StatusUnauthorized, "unauthorized", "User not found", nil)
			return
		}
		s.logger.Error("me_lookup_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to load profile", nil)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"user": toUserDTO(user)})
}

type wsTicketRequest struct {
	DocID *string `json:"doc_id"`
}

func (s *Server) handleWSTicket(w http.ResponseWriter, r *http.Request) {
	var docID uuid.NullUUID
	if r.ContentLength > 0 {
		var req wsTicketRequest
		if err := httpx.DecodeJSON(w, r, &req); err != nil {
			httpx.WriteError(w, r, http.StatusBadRequest, "invalid_request", err.Error(), nil)
			return
		}
		if req.DocID != nil && strings.TrimSpace(*req.DocID) != "" {
			parsed, err := uuid.Parse(strings.TrimSpace(*req.DocID))
			if err != nil {
				httpx.WriteError(w, r, http.StatusBadRequest, "validation_error", "Invalid doc_id", map[string]string{"doc_id": "must be a valid UUID"})
				return
			}
			if _, ok := s.authorize(w, r, uuid.Nil, parsed, rbac.ActionDocRead); !ok {
				return
			}
			docID = uuid.NullUUID{UUID: parsed, Valid: true}
		}
	}

	uid := mw.UserIDFromContext(r.Context())
	ticket, expiresAt, err := s.authRdb.IssueWSTicket(r.Context(), uid, docID, s.cfg.WSTicketTTL)
	if err != nil {
		s.logger.Error("ws_ticket_failed", "error", err)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Failed to issue WebSocket ticket", nil)
		return
	}

	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"ticket":     ticket,
		"expires_at": expiresAt,
	})
}

func clientIP(r *http.Request) string {
	addr := strings.TrimSpace(r.RemoteAddr)
	if idx := strings.LastIndex(addr, ":"); idx > 0 {
		return addr[:idx]
	}
	return addr
}
