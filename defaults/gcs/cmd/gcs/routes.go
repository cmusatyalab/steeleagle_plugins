package main

import (
	"context"
	"fmt"
	"net/http"
	"slices"

	daemonpb "github.com/cmusatyalab/steeleagle/api/go/steeleagle_protocol/v1/services/daemon"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/control"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/daemons"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/fleet"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/flows"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/httpapi"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/metrics"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/mission"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/pins"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/presence"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/rtc"
	promapi "github.com/prometheus/client_golang/api"
	promv1 "github.com/prometheus/client_golang/api/prometheus/v1"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promhttp"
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

// unavailableCompiler is the compiler when its config can't be resolved: it
// fails every call with that error, so the compiler routes say why.
type unavailableCompiler struct{ err error }

func (c unavailableCompiler) Registry(context.Context, []byte) (map[string]any, error) {
	return nil, c.err
}

func (c unavailableCompiler) Build(context.Context, mission.BuildRequest) ([]byte, error) {
	return nil, c.err
}

// controlRoutes returns the Control page's routes, control (commanding
// vehicles) and vehicles (the vehicle list), and the tracker of the flows
// pushed to the vehicles, for the GCS engine; without a daemon (d nil) the
// routes answer 503 and there is no tracker.
func controlRoutes(d *daemonDeps, engine string, log zerolog.Logger) (ctl, vehicles []httpapi.Route, tracker *fleet.Tracker) {
	if d == nil {
		return httpapi.Unavailable((&control.Controller{}).Routes(), errNoDaemon.Error()),
			httpapi.Unavailable((&fleet.Vehicles{}).Routes(), errNoDaemon.Error()), nil
	}
	controller := control.New(d.conn, control.DefaultTimeout, log)
	tracker = fleet.NewTracker(d.conn, fleet.FlowSpec{Engine: engine}, log)
	controller.OnHold(tracker.PushAfterHold)
	controller.OnStart(tracker.MissionStarted)
	// A vehicle is AUTO from when its mission starts until it is stopped
	// or held
	controller.OnStarted(func(vs []string) { tracker.SetAuto(vs, true) })
	controller.OnStopped(func(vs []string) { tracker.SetAuto(vs, false) })
	return controller.Routes(), fleet.NewVehicles(d.client, tracker, log).Routes(), tracker
}

// newCompiler returns the mission compiler of config c, resolved; if c can't
// be resolved it logs why and returns a compiler that fails with that error.
func newCompiler(c mission.CompilerConfig, log zerolog.Logger) (mission.Compiler, mission.CompilerConfig) {
	cfg, err := mission.ResolveConfig(c)
	if err != nil {
		log.Error().Err(err).Msg("invalid compiler config; missions can't be compiled")
		return unavailableCompiler{err}, cfg
	}
	return mission.NewSDKCompiler(cfg, 2), cfg
}

// planRoutes returns the Plan page's routes: the compiler's (missions),
// which need no daemon; uploading and deploying missions, and the flow
// catalog and pushing a flow (to the vehicles, recorded by tracker), which
// need the daemon and answer 503 without one (d nil); and the Flow Builder's
// routes that need no daemon, with def as its default flow.
func planRoutes(d *daemonDeps, missions *mission.Service, tracker *fleet.Tracker, gcsIP string, def flows.DefaultFlow, log zerolog.Logger) []httpapi.Route {
	uploadRoutes := httpapi.Unavailable((&mission.Uploads{}).Routes(), errNoDaemon.Error())
	flowRoutes := httpapi.Unavailable((&flows.Handler{}).Routes(), errNoDaemon.Error())
	if d != nil {
		uploadRoutes = mission.NewUploads(d.list, d.sender(), missions, log).Routes()
		flowRoutes = flows.NewHandler(d.client, d.list, tracker, gcsIP, d.hostname, log).Routes()
	}
	return slices.Concat(missions.Routes(), uploadRoutes, flowRoutes, flows.OfflineRoutes(def))
}

// orchestrationRoutes returns the Orchestrate page's routes (the daemons, their
// configs, packages and files), and the daemons' configs, which the Metrics
// page reads; self describes the GCS's own daemon. Without a daemon (d nil)
// the routes answer 503 and there are no configs.
func orchestrationRoutes(d *daemonDeps, self daemons.Self, log zerolog.Logger) ([]httpapi.Route, metrics.DaemonConfigs) {
	if d == nil {
		return httpapi.Unavailable((&daemons.Handler{}).Routes(), errNoDaemon.Error()), noDaemonConfigs{}
	}
	h := daemons.NewHandler(d.client, self, log).
		WithTransfers(daemons.NewTransfers(daemonpb.NewTransferServiceClient(d.conn), daemons.TransferChunkSize, log))
	return h.Routes(), h
}

// metricsRoutes returns the Metrics page's routes and the GCS's own metrics
// (see newMetricsRoutes), with the numbers queried from Prometheus at
// prometheusURL and the daemons' configs, and the frame age metric the feed
// observes. Without a daemon (d nil) no vehicle's flow can be read.
func metricsRoutes(d *daemonDeps, prometheusURL string, configs metrics.DaemonConfigs, gcsIP string, log zerolog.Logger) (map[string]http.Handler, *metrics.FrameAge, error) {
	reg := prometheus.NewRegistry()
	frameAge := metrics.NewFrameAge(reg)
	prom, err := promapi.NewClient(promapi.Config{Address: prometheusURL})
	if err != nil {
		return nil, nil, fmt.Errorf("invalid prometheus_url %q: %w", prometheusURL, err)
	}
	flowOf := func(context.Context, string) ([]byte, error) { return nil, errNoDaemon }
	if d != nil {
		flowOf = d.flowOf
	}
	return newMetricsRoutes(reg, metrics.NewTargetsHandler(configs, log),
		metrics.NewFlowHandler(flowOf, configs, promv1.NewAPI(prom), gcsIP, log)), frameAge, nil
}

// newMetricsRoutes are the Metrics page's routes, targets (the daemons
// Prometheus scrapes) and flow (a vehicle's flow with its numbers), and the
// GCS's own metrics, which Prometheus scrapes from reg.
func newMetricsRoutes(reg *prometheus.Registry, targets, flow http.Handler) map[string]http.Handler {
	return map[string]http.Handler{
		"GET /metrics":             promhttp.HandlerFor(reg, promhttp.HandlerOpts{}),
		"GET /api/metrics/targets": targets,
		"GET /api/metrics/flow":    flow,
	}
}
