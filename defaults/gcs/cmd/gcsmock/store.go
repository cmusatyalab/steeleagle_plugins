package main

import (
	"context"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	daemonpb "github.com/cmusatyalab/steeleagle/api/go/steeleagle_protocol/v1/services/daemon"
	"github.com/cmusatyalab/steeleagle/config"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/fleet"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/timestamppb"
)

const (
	// restartWindow is how long a mock daemon is gone after Configure or
	// Restart, as a real one is while it restarts.
	restartWindow = 3 * time.Second

	mockVehiclePackage = "github.com/cmusatyalab/steeleagle_plugins//mock/vehicle"
	mockYoloPackage    = "github.com/cmusatyalab/steeleagle_plugins//mock/yolo"
	mockGCSPackage     = "github.com/cmusatyalab/steeleagle_plugins//defaults/gcs"

	// pluginsRepo starts the URI of every package of steeleagle_plugins.
	pluginsRepo = "github.com/cmusatyalab/steeleagle_plugins//"
	// pluginSuffix ends the name of every plugin file.
	pluginSuffix = ".plugin.toml"
)

// daemonStore holds each mock daemon's config and packages, by daemon IP.
// The services ListServices lists still come from the topology: a config
// change only makes a daemon restart, or fail if it names a package the
// daemon doesn't have.
type daemonStore struct {
	mu    sync.Mutex
	now   func() time.Time
	gcsIP string
	deny  map[string]bool
	// repo is the local checkout of steeleagle_plugins that installs of its
	// packages are read from; empty for none.
	repo    string
	daemons map[string]*storedDaemon
	// stopped holds the services stopped by request, by full name, which
	// stay stopped until they are restarted.
	stopped map[string]bool
}

type storedDaemon struct {
	config   []byte
	packages map[string]*storedPackage
	// transfers holds the size of each file and model transferred to the
	// daemon, by "files/name" or "models/name"; their bytes are dropped.
	transfers map[string]int
	// restartUntil is when the daemon is back from its last restart.
	restartUntil time.Time
}

type storedPackage struct {
	plugins  map[string][]byte
	modified time.Time
}

// newDaemonStore seeds a config and packages for every daemon in top: its
// vehicles, encoder and yolo engine, and the GCS on the GCS's daemon.
func newDaemonStore(top Topology, gcs mockGCSConfig) (*daemonStore, error) {
	s := &daemonStore{
		now:     time.Now,
		gcsIP:   top.GCSIP,
		repo:    top.Repo,
		deny:    top.DenyConfig,
		daemons: map[string]*storedDaemon{},
		stopped: map[string]bool{},
	}
	driver, err := driverConfig()
	if err != nil {
		return nil, err
	}
	encoder, err := engineConfig(encoderService, "filter", []string{rawFrameID}, "")
	if err != nil {
		return nil, err
	}
	yolo, err := engineConfig(yoloService, "detection", []string{rawFrameID}, detectionID)
	if err != nil {
		return nil, err
	}
	vehicles := map[string][]string{top.GCSIP: nil}
	for _, n := range top.Vehicles {
		ip, bare := fleet.SplitName(n)
		vehicles[ip] = append(vehicles[ip], bare)
	}
	for ip, names := range vehicles {
		dc := config.DaemonConfig{Daemon: config.DaemonRoot{Port: 9000, Lcs: 9001, Hostname: "mock-" + ip}}
		pkgs := map[string]*storedPackage{}
		add := func(uri, plugin string, conf []byte) {
			if pkgs[uri] == nil {
				pkgs[uri] = &storedPackage{plugins: map[string][]byte{}, modified: s.now()}
			}
			pkgs[uri].plugins[pluginName(plugin)] = conf
		}
		service := func(name string, t config.ServiceType, auth config.Auth, plugin, uri string) {
			dc.Services = append(dc.Services, config.ServiceField{Name: name, Type: t, Auth: auth,
				Plugin: config.PluginField{Plugin: plugin, Package: uri}})
		}
		if top.EncoderDaemons[ip] {
			add(encoderURI, fleet.EncoderPlugin, encoder)
			service(encoderService, config.ServiceEngine, "", fleet.EncoderPlugin, encoderURI)
		}
		if top.YoloDaemons[ip] {
			add(mockYoloPackage, yoloService, yolo)
			service(yoloService, config.ServiceEngine, "", yoloService, mockYoloPackage)
		}
		if ip == top.GCSIP {
			add(mockGCSPackage, "gcs", gcs.manifest)
			service("gcs", config.ServiceEngine, config.AuthAdmin, "gcs", mockGCSPackage)
			dc.Services[len(dc.Services)-1].Plugin.Args = gcs.args
		}
		sort.Strings(names)
		for _, n := range names {
			add(mockVehiclePackage, "mock_vehicle", driver)
			service(n, config.ServiceVehicle, "", "mock_vehicle", mockVehiclePackage)
		}
		raw, err := dc.ToBytes()
		if err != nil {
			return nil, err
		}
		s.daemons[ip] = &storedDaemon{config: raw, packages: pkgs, transfers: map[string]int{}}
	}
	return s, nil
}

// lookup returns the daemon a call is for, by its route key as the router
// would route it: no key is the GCS's own daemon, an unknown one NotFound.
func (s *daemonStore) lookup(ctx context.Context) (string, *storedDaemon, error) {
	md, _ := metadata.FromIncomingContext(ctx)
	ip := s.gcsIP
	if keys := md.Get(routeHeader); len(keys) > 0 && keys[0] != "" {
		ip = keys[0]
	}
	d, ok := s.daemons[ip]
	if !ok {
		return "", nil, status.Errorf(codes.NotFound, "no route for key %q", ip)
	}
	return ip, d, nil
}

// writable is lookup for a call that changes the daemon, which a daemon in
// DenyConfig refuses as one not run with admin auth would.
func (s *daemonStore) writable(ctx context.Context, method string) (*storedDaemon, error) {
	return s.writableIn(ctx, "DaemonService", method)
}

// writableIn is writable for a method of the daemon's service.
func (s *daemonStore) writableIn(ctx context.Context, service, method string) (*storedDaemon, error) {
	ip, d, err := s.lookup(ctx)
	if err != nil {
		return nil, err
	}
	if s.deny[ip] {
		return nil, status.Errorf(codes.PermissionDenied,
			"command external/steeleagle_protocol.v1.services.daemon.%s/%s is not allowed in state LOCKED", service, method)
	}
	return d, nil
}

// setStopped marks the service name stopped by request, or not.
func (s *daemonStore) setStopped(name string, stopped bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if stopped {
		s.stopped[name] = true
	} else {
		delete(s.stopped, name)
	}
}

// isStopped says whether the service name was stopped by request.
func (s *daemonStore) isStopped(name string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.stopped[name]
}

// down says why the daemon at ip lists no services, or "" if it is up:
// it's restarting, or its config names a package it doesn't have.
func (s *daemonStore) down(ip string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	d, ok := s.daemons[ip]
	if !ok {
		return ""
	}
	if s.now().Before(d.restartUntil) {
		return "restarting"
	}
	dc, err := config.ParseDaemonConfigFromBytes(d.config)
	if err != nil {
		return fmt.Sprintf("daemon failed to start services: %v", err)
	}
	for _, svc := range dc.Services {
		pkg, ok := d.packages[svc.Plugin.Package]
		if !ok {
			return fmt.Sprintf("daemon failed to start services: package %s not installed", svc.Plugin.Package)
		}
		if _, ok := pkg.plugins[pluginName(svc.Plugin.Plugin)]; !ok {
			return fmt.Sprintf("daemon failed to start services: package %s has no plugin %s", svc.Plugin.Package, svc.Plugin.Plugin)
		}
	}
	return ""
}

// GetConfiguration returns the daemon's stored config.
func (d *Daemon) GetConfiguration(ctx context.Context, _ *daemonpb.GetConfigurationRequest) (*daemonpb.GetConfigurationResponse, error) {
	s := d.store
	s.mu.Lock()
	defer s.mu.Unlock()
	_, sd, err := s.lookup(ctx)
	if err != nil {
		return nil, err
	}
	return daemonpb.GetConfigurationResponse_builder{ConfigToml: sd.config}.Build(), nil
}

// Configure validates and stores the config, then restarts the daemon.
func (d *Daemon) Configure(ctx context.Context, req *daemonpb.ConfigureRequest) (*daemonpb.ConfigureResponse, error) {
	s := d.store
	s.mu.Lock()
	defer s.mu.Unlock()
	sd, err := s.writable(ctx, "Configure")
	if err != nil {
		return nil, err
	}
	if _, err := config.ParseDaemonConfigFromBytes([]byte(req.GetConfigToml())); err != nil {
		return nil, status.Errorf(codes.InvalidArgument, "invalid config: %v", err)
	}
	sd.config = []byte(req.GetConfigToml())
	sd.restartUntil = s.now().Add(restartWindow)
	d.log.Info().Msg("mock daemon configured, restarting")
	return &daemonpb.ConfigureResponse{}, nil
}

// Restart restarts the daemon.
func (d *Daemon) Restart(ctx context.Context, _ *daemonpb.RestartRequest) (*daemonpb.RestartResponse, error) {
	s := d.store
	s.mu.Lock()
	defer s.mu.Unlock()
	sd, err := s.writable(ctx, "Restart")
	if err != nil {
		return nil, err
	}
	sd.restartUntil = s.now().Add(restartWindow)
	return &daemonpb.RestartResponse{}, nil
}

// ListPackages lists the daemon's packages.
func (d *Daemon) ListPackages(ctx context.Context, _ *daemonpb.ListPackagesRequest) (*daemonpb.ListPackagesResponse, error) {
	s := d.store
	s.mu.Lock()
	defer s.mu.Unlock()
	_, sd, err := s.lookup(ctx)
	if err != nil {
		return nil, err
	}
	var out []*daemonpb.Package
	for uri, p := range sd.packages {
		out = append(out, daemonpb.Package_builder{Uri: uri, Plugins: p.plugins, Modified: timestamppb.New(p.modified)}.Build())
	}
	return daemonpb.ListPackagesResponse_builder{Packages: out}.Build(), nil
}

// InstallPackage adds a package. A package of steeleagle_plugins that is in
// the local checkout (see Topology.Repo) holds the plugins of its files; any
// other holds one engine plugin, named after the URI's last element. Unlike
// the daemon's, it takes effect at once.
func (d *Daemon) InstallPackage(ctx context.Context, req *daemonpb.InstallPackageRequest) (*daemonpb.InstallPackageResponse, error) {
	s := d.store
	s.mu.Lock()
	defer s.mu.Unlock()
	sd, err := s.writable(ctx, "InstallPackage")
	if err != nil {
		return nil, err
	}
	if req.GetUri() == "" {
		return nil, status.Error(codes.InvalidArgument, "no package uri")
	}
	plugins, ok := repoPlugins(s.repo, req.GetUri())
	if !ok {
		name := path.Base(req.GetUri())
		conf, err := engineConfig(name, "generic", []string{rawFrameID}, "")
		if err != nil {
			return nil, status.Error(codes.Internal, err.Error())
		}
		plugins = map[string][]byte{name: conf}
	}
	sd.packages[req.GetUri()] = &storedPackage{plugins: plugins, modified: s.now()}
	return &daemonpb.InstallPackageResponse{}, nil
}

// RemovePackage removes a package, NotFound if it isn't installed.
func (d *Daemon) RemovePackage(ctx context.Context, req *daemonpb.RemovePackageRequest) (*daemonpb.RemovePackageResponse, error) {
	s := d.store
	s.mu.Lock()
	defer s.mu.Unlock()
	sd, err := s.writable(ctx, "RemovePackage")
	if err != nil {
		return nil, err
	}
	if _, ok := sd.packages[req.GetUri()]; !ok {
		return nil, status.Errorf(codes.NotFound, "no package %s", req.GetUri())
	}
	delete(sd.packages, req.GetUri())
	return &daemonpb.RemovePackageResponse{}, nil
}

// pluginName is the name a package lists plugin by: without the .plugin.toml
// suffix, which a config may give or leave out, as the daemon allows.
func pluginName(plugin string) string {
	return strings.TrimSuffix(plugin, pluginSuffix)
}

// repoPlugins reads the plugins of the package uri, if it is a package of
// steeleagle_plugins in the checkout repo, as the daemon does: each plugin
// file at the package's root, by its name without the suffix.
func repoPlugins(repo, uri string) (map[string][]byte, bool) {
	dir, ok := strings.CutPrefix(uri, pluginsRepo)
	if !ok || repo == "" {
		return nil, false
	}
	dir = filepath.Join(repo, filepath.FromSlash(dir))
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, false
	}
	plugins := map[string][]byte{}
	for _, e := range entries {
		name, ok := strings.CutSuffix(e.Name(), pluginSuffix)
		if !ok || !e.Type().IsRegular() {
			continue
		}
		content, err := os.ReadFile(filepath.Join(dir, e.Name()))
		if err != nil {
			return nil, false
		}
		plugins[name] = content
	}
	return plugins, true
}
