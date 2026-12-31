package server

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"sync/atomic"
	"time"

	"github.com/Shivu384/TANDEM/services/api/internal/auth"
	"github.com/Shivu384/TANDEM/services/api/internal/config"
	"github.com/Shivu384/TANDEM/services/api/internal/db"
	"github.com/Shivu384/TANDEM/services/api/internal/httpx"
	mw "github.com/Shivu384/TANDEM/services/api/internal/middleware"
	"github.com/Shivu384/TANDEM/services/api/internal/rbac"
	"github.com/Shivu384/TANDEM/services/api/internal/realtime"
	"github.com/go-chi/chi/v5"
	chimw "github.com/go-chi/chi/v5/middleware"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promhttp"
	"github.com/redis/go-redis/v9"
)

// Server wires HTTP routes to database, Redis, auth, RBAC, and realtime dependencies.
type Server struct {
	cfg          *config.Config
	logger       *slog.Logger
	pool         *pgxpool.Pool
	queries      *db.Queries
	redis        *redis.Client
	authRdb      *auth.RedisStore
	tokens       *auth.TokenManager
	hub          *realtime.Hub
	reg          *prometheus.Registry
	httpRequests *prometheus.CounterVec
	httpDuration *prometheus.HistogramVec
	draining     atomic.Bool
}

// New constructs a Server instance.
func New(cfg *config.Config, logger *slog.Logger, pool *pgxpool.Pool, rdb *redis.Client) *Server {
	return NewWithOptions(cfg, logger, pool, rdb, realtime.DefaultOptions())
}

// NewWithOptions constructs a Server instance with custom realtime hub options.
func NewWithOptions(cfg *config.Config, logger *slog.Logger, pool *pgxpool.Pool, rdb *redis.Client, wsOpts realtime.Options) *Server {
	var q *db.Queries
	if pool != nil {
		q = db.New(pool)
	}
	var authRdb *auth.RedisStore
	if rdb != nil {
		authRdb = auth.NewRedisStore(rdb)
	}
	reg := prometheus.NewRegistry()
	metrics := realtime.NewMetrics(reg)
	var store realtime.DocStore
	if q != nil {
		store = q
		if wsOpts.OnDocUpdated == nil {
			queriesRef := q
			wsOpts.OnDocUpdated = func(ctx context.Context, docID, userID uuid.UUID) {
				_ = queriesRef.RecordActivity(ctx, docID, userID, "edited", map[string]any{})
			}
		}
	}
	httpRequests := prometheus.NewCounterVec(prometheus.CounterOpts{
		Name: "tandem_http_requests_total",
		Help: "Total HTTP requests by route pattern, method, and status code.",
	}, []string{"method", "route", "status"})
	httpDuration := prometheus.NewHistogramVec(prometheus.HistogramOpts{
		Name:    "tandem_http_request_duration_seconds",
		Help:    "HTTP request latency distribution by route pattern and method.",
		Buckets: prometheus.DefBuckets,
	}, []string{"method", "route"})
	reg.MustRegister(httpRequests, httpDuration)

	return &Server{
		cfg:          cfg,
		logger:       logger,
		pool:         pool,
		queries:      q,
		redis:        rdb,
		authRdb:      authRdb,
		tokens:       auth.NewTokenManager(cfg.JWTSecret, cfg.AccessTokenTTL),
		hub:          realtime.NewHubWithRedis(store, rdb, logger, metrics, wsOpts),
		reg:          reg,
		httpRequests: httpRequests,
		httpDuration: httpDuration,
	}
}

// BeginDrain marks this instance as draining so /readyz fails immediately during graceful shutdown.
func (s *Server) BeginDrain() {
	s.draining.Store(true)
}

// IsDraining reports whether this instance is currently draining.
func (s *Server) IsDraining() bool {
	return s.draining.Load()
}

// Hub returns the realtime WebSocket hub for graceful shutdown and inspection.
func (s *Server) Hub() *realtime.Hub {
	return s.hub
}

// Router returns the configured chi HTTP handler.
func (s *Server) Router() http.Handler {
	r := chi.NewRouter()

	csrfExemptNoCookie := map[string]bool{
		"/api/v1/auth/signup": true,
		"/api/v1/auth/login":  true,
	}

	r.Use(chimw.RequestID)
	r.Use(chimw.RealIP)
	r.Use(mw.RequestLogger(s.logger))
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			start := time.Now()
			ww := chimw.NewWrapResponseWriter(w, req.ProtoMajor)
			next.ServeHTTP(ww, req)
			routePattern := req.URL.Path
			if rc := chi.RouteContext(req.Context()); rc != nil {
				if p := rc.RoutePattern(); p != "" {
					routePattern = p
				}
			}
			s.httpRequests.WithLabelValues(req.Method, routePattern, strconv.Itoa(ww.Status())).Inc()
			s.httpDuration.WithLabelValues(req.Method, routePattern).Observe(time.Since(start).Seconds())
		})
	})
	r.Use(mw.Recoverer(s.logger))
	r.Use(mw.CORS(s.cfg.CORSAllowedOrigins))
	r.Use(mw.CSRF(csrfExemptNoCookie))
	r.Use(mw.OptionalAuth(s.tokens))

	r.NotFound(func(w http.ResponseWriter, req *http.Request) {
		httpx.WriteError(w, req, http.StatusNotFound, "not_found", "Route not found", nil)
	})
	r.MethodNotAllowed(func(w http.ResponseWriter, req *http.Request) {
		httpx.WriteError(w, req, http.StatusMethodNotAllowed, "method_not_allowed", "Method not allowed", nil)
	})

	r.Get("/healthz", s.handleHealthz)
	r.Get("/readyz", s.handleReadyz)
	r.Handle("/metrics", promhttp.HandlerFor(s.reg, promhttp.HandlerOpts{}))
	r.Get("/ws/docs/{docID}", s.handleWSDoc)

	r.Route("/api/v1", func(api chi.Router) {
		// Auth endpoints
		api.Get("/auth/csrf", s.handleCSRF)
		api.Post("/auth/signup", s.handleSignup)
		api.Post("/auth/login", s.handleLogin)
		api.Post("/auth/refresh", s.handleRefresh)
		api.Post("/auth/logout", s.handleLogout)

		// Public share-link resolution
		api.Get("/share-links/{token}", s.handleResolveShareLink)

		// Single document read supports authenticated workspace member OR share token
		api.Get("/documents/{docID}", s.handleGetDocument)

		// Authenticated routes
		api.Group(func(priv chi.Router) {
			priv.Use(mw.RequireAuth)

			priv.Get("/me", s.handleMe)
			priv.Post("/ws-ticket", s.handleWSTicket)

			// Workspaces
			priv.Get("/workspaces", s.handleListWorkspaces)
			priv.Post("/workspaces", s.handleCreateWorkspace)
			priv.Get("/workspaces/{workspaceID}", s.handleGetWorkspace)
			priv.Patch("/workspaces/{workspaceID}", s.handleUpdateWorkspace)
			priv.Delete("/workspaces/{workspaceID}", s.handleDeleteWorkspace)

			// Workspace members
			priv.Get("/workspaces/{workspaceID}/members", s.handleListMembers)
			priv.Patch("/workspaces/{workspaceID}/members/{memberID}", s.handleUpdateMemberRole)
			priv.Delete("/workspaces/{workspaceID}/members/{memberID}", s.handleRemoveMember)
			priv.Post("/workspaces/{workspaceID}/leave", s.handleLeaveWorkspace)

			// Invites
			priv.Get("/workspaces/{workspaceID}/invites", s.handleListInvites)
			priv.Post("/workspaces/{workspaceID}/invites", s.handleCreateInvite)
			priv.Delete("/workspaces/{workspaceID}/invites/{inviteID}", s.handleRevokeInvite)
			priv.Post("/invites/{token}/accept", s.handleAcceptInvite)

			// Workspace documents, search & favorites
			priv.Get("/workspaces/{workspaceID}/documents", s.handleListDocuments)
			priv.Get("/workspaces/{workspaceID}/documents/trash", s.handleListTrashedDocuments)
			priv.Post("/workspaces/{workspaceID}/documents", s.handleCreateDocument)
			priv.Get("/workspaces/{workspaceID}/favorites", s.handleListFavorites)
			priv.Get("/workspaces/{workspaceID}/search", s.handleSearchDocuments)

			// Document versions
			priv.Get("/documents/{docID}/versions", s.handleListVersions)
			priv.Post("/documents/{docID}/versions", s.handleCreateVersion)
			priv.Get("/documents/{docID}/versions/{versionID}", s.handleGetVersion)

			// Comments & live doc events
			priv.Get("/documents/{docID}/comments", s.handleListComments)
			priv.Post("/documents/{docID}/comments", s.handleCreateComment)
			priv.Post("/documents/{docID}/comments/{threadID}/replies", s.handleReplyComment)
			priv.Post("/documents/{docID}/comments/{threadID}/resolve", s.handleResolveThread)
			priv.Post("/documents/{docID}/comments/{threadID}/reopen", s.handleReopenThread)
			priv.Patch("/comments/{commentID}", s.handleUpdateComment)
			priv.Delete("/comments/{commentID}", s.handleDeleteComment)
			priv.Get("/documents/{docID}/events", s.handleDocEventsStream)

			// Activity feed
			priv.Get("/documents/{docID}/activity", s.handleListActivity)

			// Notifications (REST + SSE)
			priv.Get("/notifications", s.handleListNotifications)
			priv.Get("/notifications/stream", s.handleNotificationsStream)
			priv.Post("/notifications/read-all", s.handleMarkAllNotificationsRead)
			priv.Post("/notifications/{notificationID}/read", s.handleMarkNotificationRead)

			// Document mutations
			priv.Patch("/documents/{docID}", s.handleUpdateDocument)
			priv.Post("/documents/{docID}/trash", s.handleTrashDocument)
			priv.Post("/documents/{docID}/restore", s.handleRestoreDocument)
			priv.Delete("/documents/{docID}", s.handleDeleteDocument)

			// Favorites
			priv.Put("/documents/{docID}/favorite", s.handleAddFavorite)
			priv.Delete("/documents/{docID}/favorite", s.handleRemoveFavorite)

			// Share links management
			priv.Get("/documents/{docID}/share-links", s.handleListShareLinks)
			priv.Post("/documents/{docID}/share-links", s.handleCreateShareLink)
			priv.Delete("/documents/{docID}/share-links/{linkID}", s.handleRevokeShareLink)
		})
	})

	return r
}

func (s *Server) handleHealthz(w http.ResponseWriter, _ *http.Request) {
	httpx.WriteJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (s *Server) handleReadyz(w http.ResponseWriter, r *http.Request) {
	if s.draining.Load() {
		httpx.WriteError(w, r, http.StatusServiceUnavailable, "draining", "Instance is shutting down", nil)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()

	if s.pool == nil || s.redis == nil {
		httpx.WriteError(w, r, http.StatusServiceUnavailable, "not_ready", "Dependencies are not initialized", nil)
		return
	}
	if err := s.pool.Ping(ctx); err != nil {
		s.logger.Error("readyz_db_failed", "error", err)
		httpx.WriteError(w, r, http.StatusServiceUnavailable, "db_unavailable", "Database is unavailable", nil)
		return
	}
	if err := s.redis.Ping(ctx).Err(); err != nil {
		s.logger.Error("readyz_redis_failed", "error", err)
		httpx.WriteError(w, r, http.StatusServiceUnavailable, "redis_unavailable", "Redis is unavailable", nil)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]string{"status": "ready"})
}

// authorize invokes the single central RBAC function and writes standardized 401/403/404/500 responses on failure.
func (s *Server) authorize(w http.ResponseWriter, r *http.Request, workspaceID, docID uuid.UUID, action rbac.Action) (rbac.Decision, bool) {
	principal := rbac.Principal{
		UserID:     mw.UserIDFromContext(r.Context()),
		ShareToken: mw.ShareTokenFromRequest(r),
	}
	decision, err := rbac.Authorize(r.Context(), s.queries, principal, workspaceID, docID, action)
	if err != nil {
		if errors.Is(err, rbac.ErrNotFound) {
			httpx.WriteError(w, r, http.StatusNotFound, "not_found", "Resource not found", nil)
			return rbac.Decision{}, false
		}
		s.logger.Error("rbac_error", "request_id", chimw.GetReqID(r.Context()), "error", err, "action", action)
		httpx.WriteError(w, r, http.StatusInternalServerError, "internal_error", "Authorization check failed", nil)
		return rbac.Decision{}, false
	}
	if !decision.Allowed {
		if principal.UserID == uuid.Nil {
			httpx.WriteError(w, r, http.StatusUnauthorized, "unauthorized", "Authentication required", nil)
		} else {
			httpx.WriteError(w, r, http.StatusForbidden, "forbidden", "You do not have permission to perform this action", nil)
		}
		return rbac.Decision{}, false
	}
	return decision, true
}

func parseUUIDParam(w http.ResponseWriter, r *http.Request, name string) (uuid.UUID, bool) {
	raw := chi.URLParam(r, name)
	id, err := uuid.Parse(raw)
	if err != nil {
		httpx.WriteError(w, r, http.StatusBadRequest, "invalid_id", "Invalid UUID for "+name, map[string]string{name: "must be a valid UUID"})
		return uuid.Nil, false
	}
	return id, true
}
