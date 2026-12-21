package config

import (
	"fmt"
	"log/slog"
	"os"
	"strconv"
	"strings"
	"time"
)

const devDefaultJWTSecret = "change-me-to-a-long-random-secret-in-production"

// Config holds runtime configuration loaded from environment variables.
type Config struct {
	Port                 string
	Env                  string
	LogLevel             slog.Level
	DatabaseURL          string
	RedisURL             string
	JWTSecret            []byte
	CORSAllowedOrigins   []string
	AppBaseURL           string
	CookieSecure         bool
	AutoMigrate          bool
	AccessTokenTTL       time.Duration
	RefreshTokenTTL      time.Duration
	WSTicketTTL          time.Duration
	InviteTTL            time.Duration
	LoginRateLimitMax    int
	LoginRateLimitWindow time.Duration
	LoginIPLimitMax      int
}

// Load parses and validates configuration from environment variables.
func Load() (*Config, error) {
	env := strings.ToLower(strings.TrimSpace(getEnv("API_ENV", "development")))
	isProd := env == "production"

	rawSecret := strings.TrimSpace(os.Getenv("JWT_SECRET"))
	if rawSecret == "" {
		if isProd {
			return nil, fmt.Errorf("JWT_SECRET is required in production")
		}
		rawSecret = devDefaultJWTSecret
	}
	if isProd && (len(rawSecret) < 32 || rawSecret == devDefaultJWTSecret) {
		return nil, fmt.Errorf("JWT_SECRET must be at least 32 bytes and non-default in production")
	}

	cookieSecure := isProd
	if v := strings.TrimSpace(os.Getenv("COOKIE_SECURE")); v != "" {
		b, err := strconv.ParseBool(v)
		if err != nil {
			return nil, fmt.Errorf("invalid COOKIE_SECURE: %w", err)
		}
		cookieSecure = b
	}

	autoMigrate := !isProd
	if v := strings.TrimSpace(os.Getenv("AUTO_MIGRATE")); v != "" {
		b, err := strconv.ParseBool(v)
		if err != nil {
			return nil, fmt.Errorf("invalid AUTO_MIGRATE: %w", err)
		}
		autoMigrate = b
	}

	rateLimitMax := 10
	if v := strings.TrimSpace(os.Getenv("LOGIN_RATE_LIMIT_MAX")); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n <= 0 {
			return nil, fmt.Errorf("invalid LOGIN_RATE_LIMIT_MAX: must be a positive integer")
		}
		rateLimitMax = n
	}

	rateLimitWindow := 15 * time.Minute
	if v := strings.TrimSpace(os.Getenv("LOGIN_RATE_LIMIT_WINDOW")); v != "" {
		d, err := time.ParseDuration(v)
		if err != nil || d <= 0 {
			return nil, fmt.Errorf("invalid LOGIN_RATE_LIMIT_WINDOW: %w", err)
		}
		rateLimitWindow = d
	}

	ipLimitMax := rateLimitMax * 2
	if v := strings.TrimSpace(os.Getenv("LOGIN_IP_RATE_LIMIT_MAX")); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n <= 0 {
			return nil, fmt.Errorf("invalid LOGIN_IP_RATE_LIMIT_MAX: must be a positive integer")
		}
		ipLimitMax = n
	}

	dbURL := strings.TrimSpace(getEnv("DATABASE_URL", "postgres://tandem:tandem_dev_password@localhost:5432/tandem?sslmode=disable"))
	redisURL := strings.TrimSpace(getEnv("REDIS_URL", "redis://localhost:6379/0"))

	origins := parseOrigins(getEnv("CORS_ALLOWED_ORIGINS", "http://localhost:3000"))

	return &Config{
		Port:                 getEnv("API_PORT", "8080"),
		Env:                  env,
		LogLevel:             parseLogLevel(getEnv("API_LOG_LEVEL", "info")),
		DatabaseURL:          dbURL,
		RedisURL:             redisURL,
		JWTSecret:            []byte(rawSecret),
		CORSAllowedOrigins:   origins,
		AppBaseURL:           strings.TrimRight(getEnv("APP_BASE_URL", "http://localhost:3000"), "/"),
		CookieSecure:         cookieSecure,
		AutoMigrate:          autoMigrate,
		AccessTokenTTL:       15 * time.Minute,
		RefreshTokenTTL:      30 * 24 * time.Hour,
		WSTicketTTL:          30 * time.Second,
		InviteTTL:            7 * 24 * time.Hour,
		LoginRateLimitMax:    rateLimitMax,
		LoginRateLimitWindow: rateLimitWindow,
		LoginIPLimitMax:      ipLimitMax,
	}, nil
}

// IsDev returns true when running in development mode.
func (c *Config) IsDev() bool {
	return c.Env == "development"
}

func getEnv(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func parseOrigins(raw string) []string {
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if trimmed := strings.TrimSpace(p); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}

func parseLogLevel(raw string) slog.Level {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "debug":
		return slog.LevelDebug
	case "warn", "warning":
		return slog.LevelWarn
	case "error":
		return slog.LevelError
	default:
		return slog.LevelInfo
	}
}
