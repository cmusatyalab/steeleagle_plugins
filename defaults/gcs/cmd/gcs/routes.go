package main

import (
	"net/http"

	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/httpapi"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/pins"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/presence"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/rtc"
	"github.com/rs/zerolog"
)

// registerAPI registers every API route of the GCS on mux: this is the one
// place each feature's routes are mounted. testdata/routes.txt lists the
// result, and TestRouteTable keeps it up to date.
//
// To add a feature's routes, give its package a Routes() []httpapi.Route
// (see daemons.Handler.Routes) and mount it here with httpapi.Mount.
//
// control and vehicles are the Control page's routes, plan the Plan page's
// (see planRoutes), orchestration the Orchestrate page's, metricsRoutes the
// Metrics page's routes and /metrics, pinStore the detection pins, and ui
// the web UI's settings. extensions register optional routes, such as the
// AI ones.
func registerAPI(mux httpapi.Mux, hub *rtc.Hub, control, vehicles, plan, orchestration []httpapi.Route, metricsRoutes map[string]http.Handler, pinStore *pins.Store, ui uiConfig, log zerolog.Logger, extensions ...func(httpapi.Mux)) {
	mux.HandleFunc("GET /api/config", func(w http.ResponseWriter, _ *http.Request) {
		httpapi.JSON(w, http.StatusOK, ui)
	})

	// Video and telemetry to browsers
	mux.HandleFunc("POST /api/webrtc/offer", hub.ServeOffer)
	mux.HandleFunc("GET /api/streams", hub.ServeStreams)

	// Control page
	httpapi.Mount(mux, control)
	httpapi.Mount(mux, vehicles)
	pins.Routes(mux, pinStore)

	// Plan page: missions and flows
	httpapi.Mount(mux, plan)

	// Who has the UI open
	mux.Handle("GET /ws/presence", presence.New(log))

	// Orchestrate page
	httpapi.Mount(mux, orchestration)

	// Metrics page and the GCS's own metrics
	for pattern, h := range metricsRoutes {
		mux.Handle(pattern, h)
	}

	for _, register := range extensions {
		register(mux)
	}
	mux.HandleFunc("/api/", http.NotFound)
}
