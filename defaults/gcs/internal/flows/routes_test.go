package flows

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/httpapi"
)

const exampleFlowTOML = `[[producers]]
name = "swap03.telemetry"
tokens = 2

[[engines]]
name = "swap03.yolo"
location = "local"

[[edges]]
from = "swap03.telemetry"
to = "swap03.yolo"
timeout = "2s"
`

func fromTOML(t *testing.T, doc string) *httptest.ResponseRecorder {
	t.Helper()
	body, _ := json.Marshal(map[string]string{"toml": doc})
	rec := httptest.NewRecorder()
	serveFromTOML(rec, httptest.NewRequest(http.MethodPost, "/api/flows/from_toml", strings.NewReader(string(body))))
	return rec
}

func TestFromTomlRoute(t *testing.T) {
	rec := fromTOML(t, exampleFlowTOML)
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rec.Code, rec.Body)
	}
	var got Template
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	want := Template{
		Producers: []TemplateProducer{{Name: "swap03.telemetry", Tokens: intp(2)}},
		Engines:   []TemplateEngine{{Name: "swap03.yolo"}},
		Edges:     []TemplateEdge{{From: "swap03.telemetry", To: "swap03.yolo", Timeout: "2s"}},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %+v, want %+v", got, want)
	}
}

func TestFromTomlRouteRejects(t *testing.T) {
	for name, tc := range map[string]struct{ doc, detail string }{
		"unknown table": {"[[nope]]", "unknown flow keys"},
		"old format":    {"[gabriel.flow]\nname = \"x\"\n", "unknown flow keys"},
		"bad toml":      {"[[producers", ""},
		"empty":         {"", "no producers or engines in this flow"},
	} {
		t.Run(name, func(t *testing.T) {
			rec := fromTOML(t, tc.doc)
			if rec.Code != http.StatusUnprocessableEntity {
				t.Fatalf("status %d: %s", rec.Code, rec.Body)
			}
			var d struct{ Detail string }
			if err := json.Unmarshal(rec.Body.Bytes(), &d); err != nil || d.Detail == "" || !strings.Contains(d.Detail, tc.detail) {
				t.Errorf("body %s, want detail containing %q", rec.Body, tc.detail)
			}
		})
	}
}

func TestFromTomlRouteBadRequest(t *testing.T) {
	rec := httptest.NewRecorder()
	serveFromTOML(rec, httptest.NewRequest(http.MethodPost, "/api/flows/from_toml", strings.NewReader("not json")))
	if rec.Code != http.StatusBadRequest {
		t.Errorf("status %d", rec.Code)
	}
}

func patterns(routes []httpapi.Route) []string {
	var out []string
	for _, r := range routes {
		out = append(out, r.Pattern)
	}
	return out
}

// TestHandlerRoutes checks the routes that need the daemon; a zero Handler
// lists them, for answering them with 503 when the GCS has none.
func TestHandlerRoutes(t *testing.T) {
	want := []string{"GET /api/flows/catalog", "POST /api/flows/push"}
	if got := patterns((&Handler{}).Routes()); !reflect.DeepEqual(got, want) {
		t.Errorf("Routes() = %v, want %v", got, want)
	}
}

// TestOfflineRoutes checks the routes that need no daemon.
func TestOfflineRoutes(t *testing.T) {
	want := []string{"POST /api/flows/from_toml", "GET /api/flows/default"}
	if got := patterns(OfflineRoutes(DefaultFlow{})); !reflect.DeepEqual(got, want) {
		t.Errorf("OfflineRoutes() = %v, want %v", got, want)
	}
}
