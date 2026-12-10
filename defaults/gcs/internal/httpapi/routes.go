package httpapi

import "net/http"

// Mux is what routes are registered on: an *http.ServeMux, or a Recorder
// wrapping one.
type Mux interface {
	Handle(pattern string, handler http.Handler)
	HandleFunc(pattern string, handler func(http.ResponseWriter, *http.Request))
}

// Route is one route of a feature: a ServeMux pattern ("METHOD /path") and
// its handler. A feature package lists its routes in a Routes method, so
// they can all be read in one place.
type Route struct {
	Pattern string
	Handler http.HandlerFunc
}

// Mount registers routes on mux.
func Mount(mux Mux, routes []Route) {
	for _, r := range routes {
		mux.HandleFunc(r.Pattern, r.Handler)
	}
}

// Unavailable returns routes with the same patterns as routes, each of which
// answers 503 with detail. The GCS serves these for a feature it can't
// provide, such as the daemon's routes when it has no daemon connection, so
// the browser learns why instead of getting a 404.
func Unavailable(routes []Route, detail string) []Route {
	out := make([]Route, len(routes))
	for i, r := range routes {
		out[i] = Route{Pattern: r.Pattern, Handler: func(w http.ResponseWriter, _ *http.Request) {
			Error(w, http.StatusServiceUnavailable, detail)
		}}
	}
	return out
}

// Recorder is a Mux that registers on another Mux and remembers every
// pattern, so the GCS's whole route table can be listed.
type Recorder struct {
	mux      Mux
	patterns []string
}

// NewRecorder returns a Recorder registering on mux.
func NewRecorder(mux Mux) *Recorder {
	return &Recorder{mux: mux}
}

// Handle registers handler on the wrapped mux and records pattern.
func (r *Recorder) Handle(pattern string, handler http.Handler) {
	r.patterns = append(r.patterns, pattern)
	r.mux.Handle(pattern, handler)
}

// HandleFunc registers handler on the wrapped mux and records pattern.
func (r *Recorder) HandleFunc(pattern string, handler func(http.ResponseWriter, *http.Request)) {
	r.patterns = append(r.patterns, pattern)
	r.mux.HandleFunc(pattern, handler)
}

// Patterns returns the patterns registered so far, in order.
func (r *Recorder) Patterns() []string {
	return append([]string(nil), r.patterns...)
}
