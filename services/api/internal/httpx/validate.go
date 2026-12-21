package httpx

import (
	"net/mail"
	"strings"
	"unicode/utf8"
)

// ValidationErrors maps field names to human-readable validation error messages.
type ValidationErrors map[string]string

// Add records a validation error for a field.
func (v ValidationErrors) Add(field, message string) {
	if _, exists := v[field]; !exists {
		v[field] = message
	}
}

// HasErrors reports whether any validation errors were recorded.
func (v ValidationErrors) HasErrors() bool {
	return len(v) > 0
}

// NormalizeEmail trims whitespace and lowercases an email address.
func NormalizeEmail(raw string) string {
	return strings.ToLower(strings.TrimSpace(raw))
}

// ValidEmail validates a normalized email address.
func ValidEmail(email string) bool {
	if len(email) < 4 || len(email) > 254 {
		return false
	}
	addr, err := mail.ParseAddress(email)
	if err != nil {
		return false
	}
	return addr.Address == email && strings.Contains(email, "@")
}

// ValidLength checks trimmed rune length bounds.
func ValidLength(s string, minRunes, maxRunes int) bool {
	n := utf8.RuneCountInString(strings.TrimSpace(s))
	return n >= minRunes && n <= maxRunes
}
