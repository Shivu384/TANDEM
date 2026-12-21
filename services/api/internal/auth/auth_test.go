package auth

import (
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
)

func TestHashAndVerifyPassword(t *testing.T) {
	hash, err := HashPassword("correct-horse-battery-staple")
	if err != nil {
		t.Fatalf("HashPassword failed: %v", err)
	}
	ok, err := VerifyPassword("correct-horse-battery-staple", hash)
	if err != nil || !ok {
		t.Fatalf("expected password verification to succeed, ok=%v err=%v", ok, err)
	}
	ok, err = VerifyPassword("wrong-password", hash)
	if err != nil || ok {
		t.Fatalf("expected wrong password to fail, ok=%v err=%v", ok, err)
	}
	if _, err := VerifyPassword("x", "not-a-valid-phc-hash"); err == nil {
		t.Fatal("expected error for malformed hash")
	}
}

func TestJWTAccessToken(t *testing.T) {
	mgr := NewTokenManager([]byte("test-secret-that-is-at-least-32-bytes-long"), 15*time.Minute)
	uid := uuid.New()

	tok, exp, err := mgr.SignAccessToken(uid, "alice@example.com")
	if err != nil {
		t.Fatalf("SignAccessToken failed: %v", err)
	}
	if time.Until(exp) < 14*time.Minute {
		t.Fatalf("expected expiry ~15m in future, got %v", exp)
	}

	claims, parsedID, err := mgr.ParseAccessToken(tok)
	if err != nil {
		t.Fatalf("ParseAccessToken failed: %v", err)
	}
	if parsedID != uid || claims.Email != "alice@example.com" {
		t.Fatalf("unexpected claims: uid=%s email=%s", parsedID, claims.Email)
	}

	// Wrong secret must fail
	other := NewTokenManager([]byte("different-secret-that-is-32-bytes-long!!"), 15*time.Minute)
	if _, _, err := other.ParseAccessToken(tok); err == nil {
		t.Fatal("expected wrong-secret token verification to fail")
	}

	// Expired token must fail
	expiredMgr := NewTokenManager([]byte("test-secret-that-is-at-least-32-bytes-long"), -1*time.Minute)
	expiredTok, _, err := expiredMgr.SignAccessToken(uid, "alice@example.com")
	if err != nil {
		t.Fatalf("sign expired failed: %v", err)
	}
	if _, _, err := mgr.ParseAccessToken(expiredTok); err == nil {
		t.Fatal("expected expired token verification to fail")
	}

	// Alg=none must fail
	noneTok := jwt.NewWithClaims(jwt.SigningMethodNone, AccessClaims{
		Email: "alice@example.com",
		RegisteredClaims: jwt.RegisteredClaims{
			Issuer:    tokenIssuer,
			Subject:   uid.String(),
			ExpiresAt: jwt.NewNumericDate(time.Now().Add(time.Minute)),
		},
	})
	rawNone, err := noneTok.SignedString(jwt.UnsafeAllowNoneSignatureType)
	if err != nil {
		t.Fatalf("sign none failed: %v", err)
	}
	if _, _, err := mgr.ParseAccessToken(rawNone); err == nil {
		t.Fatal("expected alg=none token to be rejected")
	}
}

func TestGenerateAndHashToken(t *testing.T) {
	t1, err := GenerateOpaqueToken(32)
	if err != nil {
		t.Fatalf("GenerateOpaqueToken failed: %v", err)
	}
	t2, err := GenerateOpaqueToken(32)
	if err != nil {
		t.Fatalf("GenerateOpaqueToken failed: %v", err)
	}
	if t1 == t2 {
		t.Fatal("expected unique random tokens")
	}
	h1 := HashToken(t1)
	h2 := HashToken(t2)
	if len(h1) != 32 || string(h1) == string(h2) {
		t.Fatal("expected distinct 32-byte SHA-256 hashes")
	}
}
