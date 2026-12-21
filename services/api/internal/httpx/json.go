package httpx

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5/middleware"
)

const MaxJSONBodyBytes = 1 << 20 // 1 MiB

// ErrorBody defines the consistent JSON error envelope returned by the API.
type ErrorBody struct {
	Error APIError `json:"error"`
}

// APIError contains machine-readable code, human message, optional field details, and request ID.
type APIError struct {
	Code      string            `json:"code"`
	Message   string            `json:"message"`
	Details   map[string]string `json:"details,omitempty"`
	RequestID string            `json:"request_id,omitempty"`
}

// WriteJSON writes a JSON response with the given status code.
func WriteJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if payload != nil {
		_ = json.NewEncoder(w).Encode(payload)
	}
}

// WriteError writes a standardized JSON error response.
func WriteError(w http.ResponseWriter, r *http.Request, status int, code, message string, details map[string]string) {
	reqID := ""
	if r != nil {
		reqID = middleware.GetReqID(r.Context())
	}
	WriteJSON(w, status, ErrorBody{
		Error: APIError{
			Code:      code,
			Message:   message,
			Details:   details,
			RequestID: reqID,
		},
	})
}

// DecodeJSON strictly decodes a JSON request body (size-limited, unknown fields rejected).
func DecodeJSON(w http.ResponseWriter, r *http.Request, dst any) error {
	r.Body = http.MaxBytesReader(w, r.Body, MaxJSONBodyBytes)
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()

	if err := dec.Decode(dst); err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			return fmt.Errorf("request body exceeds %d bytes", MaxJSONBodyBytes)
		}
		if errors.Is(err, io.EOF) {
			return fmt.Errorf("request body is required")
		}
		return fmt.Errorf("invalid JSON payload: %s", strings.TrimPrefix(err.Error(), "json: "))
	}

	var trailing any
	if err := dec.Decode(&trailing); !errors.Is(err, io.EOF) {
		return fmt.Errorf("request body must contain a single JSON object")
	}
	return nil
}
