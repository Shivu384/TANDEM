package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/Shivu384/TANDEM/services/api/internal/config"
	"github.com/Shivu384/TANDEM/services/api/internal/db"
	"github.com/Shivu384/TANDEM/services/api/internal/server"
	"github.com/Shivu384/TANDEM/services/api/migrations"
	"github.com/redis/go-redis/v9"
)

func main() {
	cfg, err := config.Load()
	if err != nil {
		slog.New(slog.NewJSONHandler(os.Stdout, nil)).Error("config_load_failed", "error", err)
		os.Exit(1)
	}

	logger := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{
		Level: cfg.LogLevel,
	}))
	slog.SetDefault(logger)

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	if cfg.AutoMigrate {
		if err := db.RunMigrations(migrations.FS, ".", cfg.DatabaseURL); err != nil {
			logger.Error("migrations_failed", "error", err)
			os.Exit(1)
		}
		logger.Info("migrations_applied")
	}

	pool, err := db.OpenPool(ctx, cfg.DatabaseURL)
	if err != nil {
		logger.Error("database_connect_failed", "error", err)
		os.Exit(1)
	}
	defer pool.Close()

	redisOpts, err := redis.ParseURL(cfg.RedisURL)
	if err != nil {
		logger.Error("redis_url_parse_failed", "error", err)
		os.Exit(1)
	}
	rdb := redis.NewClient(redisOpts)
	defer func() { _ = rdb.Close() }()

	pingCtx, pingCancel := context.WithTimeout(ctx, 5*time.Second)
	defer pingCancel()
	if err := rdb.Ping(pingCtx).Err(); err != nil {
		logger.Error("redis_connect_failed", "error", err)
		os.Exit(1)
	}

	srvImpl := server.New(cfg, logger, pool, rdb)
	httpSrv := &http.Server{
		Addr:              ":" + cfg.Port,
		Handler:           srvImpl.Router(),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	go func() {
		logger.Info("api_starting", "port", cfg.Port, "env", cfg.Env)
		if err := httpSrv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			logger.Error("api_listen_failed", "error", err)
			os.Exit(1)
		}
	}()

	<-ctx.Done()
	logger.Info("api_shutting_down", "instance_id", srvImpl.Hub().InstanceID())

	// Flip /readyz to 503 immediately so the load balancer stops routing new requests here.
	srvImpl.BeginDrain()

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	// Drain WebSocket connections with close code 1012 so clients reconnect to another instance.
	srvImpl.Hub().Shutdown(shutdownCtx)

	if err := httpSrv.Shutdown(shutdownCtx); err != nil {
		logger.Error("api_shutdown_failed", "error", err)
		os.Exit(1)
	}
	logger.Info("api_stopped")
}
