package metrics

import (
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/httpapi"
	"github.com/prometheus/client_golang/prometheus"
)

func TestRoutes(t *testing.T) {
	reg := prometheus.NewRegistry()
	reg.MustRegister(prometheus.NewCounter(prometheus.CounterOpts{Name: "gcs_test_total", Help: "A test counter."}))
	stub := func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusTeapot) }
	routes := Routes(reg, stub, stub)

	var patterns []string
	for _, r := range routes {
		patterns = append(patterns, r.Pattern)
	}
	want := []string{"GET /metrics", "GET /api/metrics/targets", "GET /api/metrics/flow"}
	if !slices.Equal(patterns, want) {
		t.Fatalf("patterns %v, want %v", patterns, want)
	}

	mux := http.NewServeMux()
	httpapi.Mount(mux, routes)
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest("GET", "/metrics", nil))
	if w.Code != http.StatusOK || !strings.HasPrefix(w.Header().Get("Content-Type"), "text/plain") {
		t.Fatalf("/metrics answered %d %q, want 200 Prometheus text", w.Code, w.Header().Get("Content-Type"))
	}
	if !strings.Contains(w.Body.String(), "gcs_test_total 0") {
		t.Fatalf("/metrics lacks the registry's metric:\n%s", w.Body)
	}
	w = httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest("GET", "/api/metrics/flow", nil))
	if w.Code != http.StatusTeapot {
		t.Fatalf("flow answered %d, want the flow handler's 418", w.Code)
	}
}
