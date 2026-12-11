// Serving the API and the web UI.

package main

import (
	"net/http"
	"os"
	"path"
	"path/filepath"
	"time"

	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/httpapi"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/pins"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/rtc"
	"github.com/rs/zerolog"
)

// shutdownTimeout is how long requests may take to finish on shutdown.
const shutdownTimeout = 5 * time.Second

// uiConfig is the web UI's settings from the plugin's args, served at
// /api/config.
type uiConfig struct {
	Mapbox string `json:"mapbox"`
}

// newHandler serves the API (see registerAPI, in routes.go), and the web UI
// from the directory web.
func newHandler(hub *rtc.Hub, control, vehicles, plan, orchestration []httpapi.Route, metricsRoutes map[string]http.Handler, pinStore *pins.Store, ui uiConfig, web string, log zerolog.Logger, extensions ...func(httpapi.Mux)) http.Handler {
	mux := http.NewServeMux()
	registerAPI(mux, hub, control, vehicles, plan, orchestration, metricsRoutes, pinStore, ui, log, extensions...)
	if _, err := os.Stat(filepath.Join(web, "index.html")); err != nil {
		log.Warn().Err(err).Str("web", web).Msg("no web UI to serve; serving only the API")
		return mux
	}
	mux.Handle("/", spaHandler(web))
	return mux
}

// spaHandler serves the files of the single page app in dir, and its
// index.html for paths that aren't files, which the app routes itself.
func spaHandler(dir string) http.Handler {
	files := http.FileServer(http.Dir(dir))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		name := filepath.Join(dir, filepath.FromSlash(path.Clean("/"+r.URL.Path)))
		if info, err := os.Stat(name); err != nil || info.IsDir() {
			http.ServeFile(w, r, filepath.Join(dir, "index.html"))
			return
		}
		files.ServeHTTP(w, r)
	})
}
