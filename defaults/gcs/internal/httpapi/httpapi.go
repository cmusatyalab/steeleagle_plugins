// Package httpapi holds the small helpers every GCS route uses. It is
// deliberately not a framework: handlers are plain net/http functions, and
// these helpers only keep the common parts the same everywhere.
//
// The conventions they encode:
//   - A request body is JSON, read with Decode (or DecodeStrict) under a
//     named size limit.
//   - A response is JSON (JSON); an error is {"detail": "why"} (Error), the
//     shape the web UI shows to the operator.
//   - A failed call to the daemon or a vehicle is answered with RPCError,
//     which maps its gRPC code to the closest HTTP status.
//   - Each feature package publishes its routes as a []Route table (see
//     routes.go), and cmd/gcs mounts every table in one place.
package httpapi

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

// Request body limits, named so handlers don't each choose their own.
const (
	// SmallBody bounds a request that carries a few names or IDs.
	SmallBody int64 = 4 << 10
	// LargeBody bounds a request that carries a whole document, such as a
	// daemon config.
	LargeBody int64 = 1 << 20
)

// Decode reads a JSON body of at most limit bytes into v. Fields v doesn't
// have are ignored. If the body can't be read it answers 400 with the
// reason and returns false, so a handler just returns.
func Decode(w http.ResponseWriter, r *http.Request, limit int64, v any) bool {
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
	if err == nil {
		err = json.Unmarshal(body, v)
	}
	if err != nil {
		Error(w, http.StatusBadRequest, "invalid request: "+err.Error())
		return false
	}
	return true
}

// DecodeStrict is Decode, except that a field v doesn't have is an error.
func DecodeStrict(w http.ResponseWriter, r *http.Request, limit int64, v any) bool {
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
	if err == nil {
		dec := json.NewDecoder(bytes.NewReader(body))
		dec.DisallowUnknownFields()
		err = dec.Decode(v)
	}
	if err != nil {
		Error(w, http.StatusBadRequest, "invalid request: "+err.Error())
		return false
	}
	return true
}

// JSON answers with v as JSON under the status code.
func JSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

// Error answers with {"detail": detail} under the status code.
func Error(w http.ResponseWriter, code int, detail string) {
	JSON(w, code, map[string]string{"detail": detail})
}

// RPCError answers with a failed gRPC call's message, under the HTTP status
// closest to its code: 403 PermissionDenied, 404 NotFound, 422
// InvalidArgument, 409 FailedPrecondition, else 502. hint, if not empty,
// follows a PermissionDenied's message, to say what the GCS needs.
func RPCError(w http.ResponseWriter, err error, hint string) {
	st := status.Convert(err)
	detail := st.Message()
	code := http.StatusBadGateway
	switch st.Code() {
	case codes.PermissionDenied:
		code, detail = http.StatusForbidden, detail+hint
	case codes.NotFound:
		code = http.StatusNotFound
	case codes.InvalidArgument:
		code = http.StatusUnprocessableEntity
	case codes.FailedPrecondition:
		code = http.StatusConflict
	}
	Error(w, code, detail)
}
