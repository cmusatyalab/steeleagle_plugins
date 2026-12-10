package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

func detail(t *testing.T, rec *httptest.ResponseRecorder) string {
	t.Helper()
	var body struct {
		Detail string `json:"detail"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("body %q isn't a detail: %v", rec.Body.String(), err)
	}
	return body.Detail
}

func post(body string) *http.Request {
	return httptest.NewRequest("POST", "/x", strings.NewReader(body))
}

func TestDecode(t *testing.T) {
	var v struct{ A int }
	rec := httptest.NewRecorder()
	if !Decode(rec, post(`{"a":1,"extra":2}`), SmallBody, &v) || v.A != 1 {
		t.Fatalf("Decode = %+v, status %d; want A=1 with the unknown field ignored", v, rec.Code)
	}

	rec = httptest.NewRecorder()
	if Decode(rec, post(`{`), SmallBody, &v) || rec.Code != http.StatusBadRequest ||
		!strings.HasPrefix(detail(t, rec), "invalid request: ") {
		t.Errorf("Decode(bad JSON) answered %d %q, want 400 invalid request", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	big := `{"a":1,"pad":"` + strings.Repeat("x", int(SmallBody)) + `"}`
	if Decode(rec, post(big), SmallBody, &v) || rec.Code != http.StatusBadRequest {
		t.Errorf("Decode(too big) answered %d, want 400", rec.Code)
	}
}

func TestDecodeStrict(t *testing.T) {
	var v struct{ A int }
	rec := httptest.NewRecorder()
	if DecodeStrict(rec, post(`{"a":1,"extra":2}`), SmallBody, &v) || rec.Code != http.StatusBadRequest {
		t.Errorf("DecodeStrict(unknown field) answered %d, want 400", rec.Code)
	}
	rec = httptest.NewRecorder()
	if !DecodeStrict(rec, post(`{"a":2}`), SmallBody, &v) || v.A != 2 {
		t.Errorf("DecodeStrict = %+v, want A=2", v)
	}
}

func TestError(t *testing.T) {
	rec := httptest.NewRecorder()
	Error(rec, http.StatusConflict, "x")
	if rec.Code != http.StatusConflict || rec.Header().Get("Content-Type") != "application/json" ||
		rec.Body.String() != "{\"detail\":\"x\"}\n" {
		t.Errorf("Error = %d %q %q", rec.Code, rec.Header().Get("Content-Type"), rec.Body.String())
	}
}

func TestJSON(t *testing.T) {
	rec := httptest.NewRecorder()
	JSON(rec, http.StatusOK, map[string]bool{"ok": true})
	if rec.Code != http.StatusOK || rec.Header().Get("Content-Type") != "application/json" ||
		rec.Body.String() != "{\"ok\":true}\n" {
		t.Errorf("JSON = %d %q %q", rec.Code, rec.Header().Get("Content-Type"), rec.Body.String())
	}
}

func TestRPCError(t *testing.T) {
	tests := []struct {
		err    error
		code   int
		detail string
	}{
		{status.Error(codes.PermissionDenied, "no"), http.StatusForbidden, "no (h)"},
		{status.Error(codes.NotFound, "gone"), http.StatusNotFound, "gone"},
		{status.Error(codes.InvalidArgument, "bad"), http.StatusUnprocessableEntity, "bad"},
		{status.Error(codes.FailedPrecondition, "busy"), http.StatusConflict, "busy"},
		{status.Error(codes.Unavailable, "down"), http.StatusBadGateway, "down"},
		{errors.New("boom"), http.StatusBadGateway, "boom"},
	}
	for _, tc := range tests {
		rec := httptest.NewRecorder()
		RPCError(rec, tc.err, " (h)")
		if rec.Code != tc.code || detail(t, rec) != tc.detail {
			t.Errorf("RPCError(%v) = %d %q, want %d %q", tc.err, rec.Code, detail(t, rec), tc.code, tc.detail)
		}
	}
}

func TestUnavailable(t *testing.T) {
	ok := func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusOK) }
	routes := Unavailable([]Route{{"GET /a", ok}, {"POST /b", ok}}, "no daemon")
	if len(routes) != 2 || routes[0].Pattern != "GET /a" || routes[1].Pattern != "POST /b" {
		t.Fatalf("Unavailable patterns = %+v", routes)
	}
	for _, r := range routes {
		rec := httptest.NewRecorder()
		r.Handler(rec, post("{}"))
		if rec.Code != http.StatusServiceUnavailable || detail(t, rec) != "no daemon" {
			t.Errorf("%s answered %d %q, want 503 no daemon", r.Pattern, rec.Code, rec.Body.String())
		}
	}
}

func TestRecorder(t *testing.T) {
	mux := http.NewServeMux()
	rec := NewRecorder(mux)
	hello := func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte("hi")) }
	Mount(rec, []Route{{"GET /a", hello}})
	rec.HandleFunc("POST /b", hello)
	rec.Handle("GET /c", http.HandlerFunc(hello))
	if got, want := rec.Patterns(), []string{"GET /a", "POST /b", "GET /c"}; !reflect.DeepEqual(got, want) {
		t.Errorf("Patterns() = %v, want %v", got, want)
	}
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest("GET", "/a", nil))
	if w.Body.String() != "hi" {
		t.Errorf("the wrapped mux doesn't serve GET /a: %d %q", w.Code, w.Body.String())
	}
}
