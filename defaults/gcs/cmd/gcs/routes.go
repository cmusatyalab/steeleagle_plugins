package main

import (
	"net/http"

	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/control"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/flows"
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
// vehicles serves the vehicle list, missions the mission routes,
// orchestration the Orchestrate page's routes, metricsRoutes the Metrics
// page's routes and /metrics, pinStore the detection pins, and ui the web
// UI's settings. extensions register optional routes, such as the AI ones.
func registerAPI(mux httpapi.Mux, hub *rtc.Hub, controller *control.Controller, vehicles http.Handler, missions missionRoutes, orchestration []httpapi.Route, metricsRoutes map[string]http.Handler, pinStore *pins.Store, ui uiConfig, log zerolog.Logger, extensions ...func(httpapi.Mux)) {
	mux.HandleFunc("GET /api/config", func(w http.ResponseWriter, _ *http.Request) {
		httpapi.JSON(w, http.StatusOK, ui)
	})

	// Video and telemetry to browsers
	mux.HandleFunc("POST /api/webrtc/offer", hub.ServeOffer)
	mux.HandleFunc("GET /api/streams", hub.ServeStreams)

	// Control page
	mux.HandleFunc("POST /api/start", controller.ServeStart)
	mux.HandleFunc("POST /api/command", controller.ServeCommand)
	mux.HandleFunc("POST /api/joystick", controller.ServeJoystick)
	mux.HandleFunc("POST /api/gimbal", controller.ServeGimbal)
	mux.Handle("GET /api/remote/vehicles", vehicles)
	pins.Routes(mux, pinStore)

	// Plan page: missions and flows
	mux.HandleFunc("GET /api/schema", missions.svc.ServeSchema)
	mux.HandleFunc("POST /api/compile", missions.svc.ServeCompile)
	mux.HandleFunc("POST /api/render_dsl", missions.svc.ServeRenderDSL)
	mux.HandleFunc("POST /api/parse_dsl", missions.svc.ServeParseDSL)
	mux.HandleFunc("POST /api/build", missions.svc.ServeBuild)
	mux.Handle("POST /api/upload", missions.upload)
	mux.Handle("POST /api/deploy", missions.deploy)
	mux.Handle("GET /api/flows/catalog", missions.catalog)
	mux.Handle("POST /api/flows/push", missions.pushFlow)
	mux.HandleFunc("POST /api/flows/from_toml", flows.ServeFromTOML)
	defaultFlow := missions.defaultFlow
	if defaultFlow == nil {
		defaultFlow = flows.DefaultFlow{}
	}
	mux.Handle("GET /api/flows/default", defaultFlow)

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
