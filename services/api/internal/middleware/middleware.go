package middleware

import (
	"context"
	"crypto/subtle"
	"log/slog"
	"net/http"
	"runtime/debug"
	"strings"
	"time"

	"github.com/Shivu384/TANDEM/services/api/internal/auth"
	"github.com/Shivu384/TANDEM/services/api/internal/httpx"
	"github.com/go-chi/chi/v5"
	chimw "github.com/go-chi/chi/v5/middleware"
	"github.com/google/uuid"
)

const (
	AccessCookieName  = "tandem_access"
	RefreshCookieName = "tandem_refresh"
	CSRFCookieName    = "tandem_csrf"
	CSRFHeaderName    = "X-CSRF-Token"
	ShareTokenHeader  = "X-Share-Token"
)

type ctxKey string

const (
	userIDKey ctxKey = "user_id"
	emailKey  ctxKey = "user_email"
)

// UserIDFromContext extracts the authenticated user ID, or uuid.Nil if anonymous.
func UserIDFromContext(ctx context.Context) uuid.UUID {
	if id, ok := ctx.Value(userIDKey).(uuid.UUID); ok {
		return id
	}
	return uuid.Nil
}

// EmailFromContext extracts the authenticated user email, or empty string if anonymous.
func EmailFromContext(ctx context.Context) string {
	if email, ok := ctx.Value(emailKey).(string); ok {
		return email
	}
	return ""
}

// ShareTokenFromRequest extracts an optional share token from header or query string.
func ShareTokenFromRequest(r *http.Request) string {
	if tok := strings.TrimSpace(r.Header.Get(ShareTokenHeader)); tok != "" {
		return tok
	}
	return strings.TrimSpace(r.URL.Query().Get("share_token"))
}

// RequestLogger logs structured JSON request events including request IDs, user ID, and doc ID.
// Never logs tokens, cookies, or passwords.
func RequestLogger(logger *slog.Logger) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			start := time.Now()
			ww := chimw.NewWrapResponseWriter(w, r.ProtoMajor)
			next.ServeHTTP(ww, r)
			attrs := []any{
				"request_id", chimw.GetReqID(r.Context()),
				"method", r.Method,
				"path", r.URL.Path,
				"status", ww.Status(),
				"duration_ms", time.Since(start).Milliseconds(),
			}
			if uid := UserIDFromContext(r.Context()); uid != uuid.Nil {
				attrs = append(attrs, "user_id", uid.String())
			}
			if docID := chi.URLParam(r, "docID"); docID != "" {
				attrs = append(attrs, "doc_id", docID)
			}
			logger.Info("http_request", attrs...)
		})
	}
}

// Recoverer recovers from panics, logs the stack trace as structured JSON, and returns 500.
func Recoverer(logger *slog.Logger) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			defer func() {
				if rec := recover(); rec != nil {
					if rec == http.ErrAbortHandler {
						panic(rec)
					}
					logger.Error("panic_recovered",
						"request_id", chimw.GetReqID(r.Context()),
						"method", r.Method,
						"path", r.URL.Path,
						"panic", rec,
						"stack", string(debug.Stack()),
					)
					httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Internal server error", nil)
				}
			}()
			next.ServeHTTP(w, r)
		})
	}
}

// CORS applies an explicit origin allowlist with credentials support.
func CORS(allowedOrigins []string) func(http.Handler) http.Handler {
	allow := make(map[string]struct{}, len(allowedOrigins))
	for _, o := range allowedOrigins {
		allow[o] = struct{}{}
	}
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			origin := r.Header.Get("Origin")
			if origin != "" {
				w.Header().Add("Vary", "Origin")
				if _, ok := allow[origin]; ok {
					w.Header().Set("Access-Control-Allow-Origin", origin)
					w.Header().Set("Access-Control-Allow-Credentials", "true")
					w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
					w.Header().Set("Access-Control-Allow-Headers", "Content-Type, X-CSRF-Token, X-Share-Token")
					w.Header().Set("Access-Control-Max-Age", "600")
				}
			}
			if r.Method == http.MethodOptions {
				if origin != "" {
					if _, ok := allow[origin]; !ok {
						httpx.WriteError(w, r, http.StatusForbidden, "cors_forbidden", "Origin is not allowed", nil)
						return
					}
				}
				w.WriteHeader(http.StatusNoContent)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

// CSRF protects cookie-authenticated mutations using the double-submit cookie pattern.
func CSRF(exemptNoCookiePaths map[string]bool) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.Method {
			case http.MethodGet, http.MethodHead, http.MethodOptions:
				next.ServeHTTP(w, r)
				return
			}

			_, accessErr := r.Cookie(AccessCookieName)
			_, refreshErr := r.Cookie(RefreshCookieName)
			hasAuthCookie := accessErr == nil || refreshErr == nil

			// Allow unauthenticated bootstrap endpoints (signup/login) when no auth cookies exist.
			if !hasAuthCookie && exemptNoCookiePaths[r.URL.Path] {
				next.ServeHTTP(w, r)
				return
			}

			// If no auth cookies are present at all, skip CSRF check (auth middleware or handler decides).
			if !hasAuthCookie {
				next.ServeHTTP(w, r)
				return
			}

			csrfCookie, err := r.Cookie(CSRFCookieName)
			headerToken := strings.TrimSpace(r.Header.Get(CSRFHeaderName))
			if err != nil || csrfCookie.Value == "" || headerToken == "" {
				httpx.WriteError(w, r, http.StatusForbidden, "csrf_invalid", "Missing CSRF token", nil)
				return
			}
			if subtle.ConstantTimeCompare([]byte(csrfCookie.Value), []byte(headerToken)) != 1 {
				httpx.WriteError(w, r, http.StatusForbidden, "csrf_invalid", "Invalid CSRF token", nil)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

// OptionalAuth parses the access cookie if present and attaches user identity to context.
func OptionalAuth(tokens *auth.TokenManager) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			c, err := r.Cookie(AccessCookieName)
			if err == nil && c.Value != "" {
				if claims, uid, parseErr := tokens.ParseAccessToken(c.Value); parseErr == nil {
					ctx := context.WithValue(r.Context(), userIDKey, uid)
					ctx = context.WithValue(ctx, emailKey, claims.Email)
					r = r.WithContext(ctx)
				}
			}
			next.ServeHTTP(w, r)
		})
	}
}

// RequireAuth rejects unauthenticated requests with 401.
func RequireAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if UserIDFromContext(r.Context()) == uuid.Nil {
			httpx.WriteError(w, r, http.StatusUnauthorized, "unauthorized", "Authentication required", nil)
			return
		}
		next.ServeHTTP(w, r)
	})
}
