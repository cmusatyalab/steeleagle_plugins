// Command gcs is the SteelEagle ground control station. It runs as an engine
// plugin: dataflows send it frames and telemetry, which it streams to
// browsers over WebRTC, and it serves the web UI.
//
// The daemon passes the plugin's args as JSON in STEELEAGLE_PLUGIN_ARGS (see
// gcs.plugin.toml), the name of its Uriel engine in STEELEAGLE_ENGINE_ENDPOINT, and the
// socket the GCS calls it on, to control vehicles, in STEELEAGLE_CLIENT_SOCKET.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/signal"
	"runtime"
	"strconv"
	"syscall"
	"time"

	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/ai"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/daemons"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/dump"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/feed"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/fleet"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/flows"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/mission"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/pins"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/presence"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/rtc"
	"github.com/rs/zerolog"
)

const (
	argsEnv   = "STEELEAGLE_PLUGIN_ARGS"
	engineEnv = "STEELEAGLE_ENGINE_ENDPOINT"
	daemonEnv = "STEELEAGLE_CLIENT_SOCKET"
)

func main() {
	web := flag.String("web", "web/dist", "directory of the built web UI")
	engine := flag.String("engine", os.Getenv(engineEnv), "name of the Uriel engine (default: $"+engineEnv+")")
	daemon := flag.String("daemon", os.Getenv(daemonEnv), "socket of the daemon (default: $"+daemonEnv+")")
	level := flag.String("log-level", "info", "log level")
	flag.Parse()

	log := zerolog.New(os.Stderr).With().Timestamp().Str("plugin", "gcs").Logger()
	if l, err := zerolog.ParseLevel(*level); err == nil {
		log = log.Level(l)
	} else {
		log.Fatal().Err(err).Msg("invalid log level")
	}
	if isHeadless() {
		log = log.With().Str("plugin", headlessPlugin).Logger()
		if err := runHeadless(*engine, *daemon, os.Getenv(argsEnv), log); err != nil {
			log.Fatal().Err(err).Msg("inferred mission headless failed")
		}
		return
	}
	if err := run(*engine, *daemon, *web, os.Getenv(argsEnv), log); err != nil {
		log.Fatal().Err(err).Msg("gcs failed")
	}
}

func run(engine, daemon, web, rawArgs string, log zerolog.Logger) error {
	if engine == "" {
		return fmt.Errorf("no engine name: set -engine or $%s", engineEnv)
	}
	a, err := parseArgs(rawArgs)
	if err != nil {
		return err
	}
	portMin, portMax, err := parsePorts(a.WebRTCPorts)
	if err != nil {
		return err
	}
	// Viewers may be sent the results of the engines on this machine
	results := feed.Subscriber(log)
	hub, err := rtc.NewHub(rtc.Options{ICEServers: a.ICEServers, PortMin: portMin, PortMax: portMax, Results: results}, log)
	if err != nil {
		return err
	}
	defer hub.Close()

	// Everything that needs the daemon is built on d, which is nil without
	// one; each page's routes then answer 503 (see routes.go)
	gcsIP, _ := fleet.SplitName(engine)
	var d *daemonDeps
	if daemon != "" {
		if d, err = dialDaemon(daemon, gcsIP, log); err != nil {
			return err
		}
		defer d.Close()
	} else {
		log.Warn().Msg("no daemon socket; vehicles can't be controlled")
	}
	var catalog mission.CatalogFunc
	var running mission.VehiclesFunc
	var gcsHostname string
	if d != nil {
		catalog, running, gcsHostname = d.catalog, d.running, d.hostname
	}

	// Control page. Detections are placed on the map from the poses of the
	// frames and telemetry the GCS receives; without a daemon there are none.
	ctlRoutes, vehicles, tracker := controlRoutes(d, engine, log)
	pinStore := pins.NewStore()
	poses := pins.NewPoseHistory()

	// Plan page
	compiler, cfg := newCompiler(a.Compiler, log)
	missions := mission.NewService(compiler, cfg, gcsIP, catalog, running, log)
	defaultFlow := flows.DefaultFlow{Path: filesPath(a.DefaultFlow), Vehicle: a.DefaultFlowVehicle,
		Started: strconv.FormatInt(time.Now().UnixNano(), 36)}
	plan := planRoutes(d, missions, tracker, gcsIP, defaultFlow, log)

	// Orchestrate and Metrics pages
	daemonsRoutes, daemonConfigs := orchestrationRoutes(d,
		daemons.Self{IP: gcsIP, Hostname: gcsHostname, Arch: runtime.GOARCH, OS: runtime.GOOS, Engine: engine}, log)
	metricRoutes, frameAge, err := metricsRoutes(d, a.PrometheusURL, daemonConfigs, gcsIP, log)
	if err != nil {
		return err
	}

	ui := readKeys(log)

	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	// The AI features (see package ai)
	deps := ai.Deps{Engine: engine, GCSIP: gcsIP, Missions: missions, Streams: hub.Streams, Results: results, Log: log}
	if d != nil {
		deps.Catalog, deps.FlowOf, deps.Sender = d.catalog, d.flowOf, d.sender()
		if defaultFlow.Path != "" {
			// Inferred missions plan with the default flow, not whatever the
			// Flow Builder in some browser has
			deps.PlanningFlow = func(ctx context.Context, vehicle string) (flows.Template, bool, error) {
				cat, err := catalog(ctx)
				if err != nil {
					return flows.Template{}, true, fmt.Errorf("cannot list the flow catalog: %w", err)
				}
				return defaultFlow.For(cat, vehicle, gcsIP)
			}
		}
	}
	features := ai.New(ctx, a.AI, deps)
	defer features.Close()
	if d != nil {
		// Detections of the engines on this machine are placed on the map
		collector := pins.NewCollector(pinStore, poses, log)
		go collector.Run(ctx, pins.Source(d.list), results)
	}

	ln, err := net.Listen("tcp", a.HTTPAddr)
	if err != nil {
		return err
	}
	// Every feature's routes, by page (see pages, in routes.go)
	routes := pages{
		Video:       hub.Routes(),
		Control:     ctlRoutes,
		Vehicles:    vehicles,
		Pins:        pinStore.Routes(),
		Plan:        plan,
		Presence:    presence.New(log).Routes(),
		Orchestrate: daemonsRoutes,
		Metrics:     metricRoutes,
		AI:          features.Routes(),
	}.routes()
	server := &http.Server{
		Handler:           newHandler(routes, ui, web, log),
		ReadHeaderTimeout: 10 * time.Second,
	}
	errs := make(chan error, 2)
	go func() {
		log.Info().Str("addr", ln.Addr().String()).Msg("serving web UI")
		if err := server.Serve(ln); !errors.Is(err, http.ErrServerClosed) {
			errs <- fmt.Errorf("web server failed: %w", err)
		}
	}()
	go func() {
		// Each frame and telemetry message goes through the pipeline (see
		// pipeline.go); the dump directory is opened here, so a bad one
		// stops the GCS
		p := pipeline{frameAge: frameAge, tracker: tracker, poses: poses, hub: hub, inference: features.Inference()}
		if a.DumpDir != "" {
			recorder, err := dump.New(a.DumpDir, log)
			if err != nil {
				errs <- err
				return
			}
			defer recorder.Close()
			p.recorder = recorder
		}
		if err := feed.Run(ctx, engine, a.MaxInputSize, log, p.publisher()); err != nil {
			errs <- err
		}
	}()

	select {
	case <-ctx.Done():
		log.Info().Msg("shutting down")
	case err = <-errs:
	}
	cancel()
	shutdownCtx, cancelShutdown := context.WithTimeout(context.Background(), shutdownTimeout)
	defer cancelShutdown()
	if shutdownErr := server.Shutdown(shutdownCtx); shutdownErr != nil {
		log.Warn().Err(shutdownErr).Msg("could not shut down web server")
	}
	return err
}
