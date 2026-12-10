// Package daemons serves the Orchestrate page: every daemon the GCS's own
// daemon knows of, with the services each runs; stopping, starting or
// restarting a service, or restarting a whole daemon; a daemon's config and
// packages; uploading files and models
// to a daemon. Everything goes through the GCS's daemon: a call for a
// particular daemon carries that daemon's IP as its route key, which the
// GCS's daemon routes to it (or to itself; see package daemonrpc).
//
// Handler.Routes lists every route the package serves; each handler's doc
// comment gives its request and response.
package daemons

import (
	"context"
	"net/http"
	"sort"
	"strings"
	"time"

	daemonpb "github.com/cmusatyalab/steeleagle/api/go/steeleagle_protocol/v1/services/daemon"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/daemonrpc"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/fleet"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/httpapi"
	"github.com/rs/zerolog"
	"google.golang.org/grpc"
)

const (
	// listTimeout bounds the ListServices call.
	listTimeout = 10 * time.Second
	// restartTimeout bounds the RestartService and StopService calls, which
	// wait for the service to start again, or to stop.
	restartTimeout = 30 * time.Second
	// readTimeout bounds the config and package reads.
	readTimeout = 10 * time.Second
	// writeTimeout bounds Configure, Restart and RemovePackage, which the
	// daemon answers before it restarts.
	writeTimeout = 30 * time.Second
	// installTimeout bounds InstallPackage, which downloads a repository.
	installTimeout = 10 * time.Minute

	// failedServices is in the error of a daemon that is reachable but
	// couldn't start its services; it still accepts Configure.
	failedServices = "daemon failed to start services"
	// authHint follows a PermissionDenied from a daemon.
	authHint = ` (the GCS service needs auth = "admin" in this daemon's config)`
)

// Daemon states, in Daemon.State.
const (
	StateUp             = "up"
	StateServicesFailed = "services_failed"
	StateUnreachable    = "unreachable"
)

// Service is a service a daemon runs. Name is its full service name, Bare
// the part after its daemon's IP.
type Service struct {
	Name     string `json:"name"`
	Bare     string `json:"bare"`
	Plugin   string `json:"plugin"`
	Category string `json:"category"`
	Running  bool   `json:"running"`
	// Stopped is whether the service was stopped by request, so that it stays
	// stopped, even across its daemon's restarts, until it is restarted.
	Stopped bool   `json:"stopped"`
	Auth    string `json:"auth"`
	// Self is whether the service is this GCS, whose restart disconnects it.
	Self bool `json:"self"`
}

// Daemon is a daemon and its services. Error is why it can't be listed, in
// which case it has no services; State tells a daemon that couldn't start
// its services (it can still be configured) from one that can't be reached.
type Daemon struct {
	IP       string    `json:"ip"`
	Hostname string    `json:"hostname"`
	Local    bool      `json:"local"`
	Arch     string    `json:"arch"`
	OS       string    `json:"os"`
	State    string    `json:"state"`
	Error    string    `json:"error,omitempty"`
	Services []Service `json:"services"`
}

// Self is what the GCS knows of its own daemon, which ListServices doesn't
// list among the remotes. Arch and OS are the GCS process's, which runs on
// that daemon. Engine is the GCS's own full service name.
type Self struct {
	IP, Hostname, Arch, OS, Engine string
}

// client is the part of the daemon client the routes need.
type client interface {
	ListServices(ctx context.Context, in *daemonpb.ListServicesRequest, opts ...grpc.CallOption) (*daemonpb.ListServicesResponse, error)
	RestartService(ctx context.Context, in *daemonpb.RestartServiceRequest, opts ...grpc.CallOption) (*daemonpb.RestartServiceResponse, error)
	StopService(ctx context.Context, in *daemonpb.StopServiceRequest, opts ...grpc.CallOption) (*daemonpb.StopServiceResponse, error)
	GetConfiguration(ctx context.Context, in *daemonpb.GetConfigurationRequest, opts ...grpc.CallOption) (*daemonpb.GetConfigurationResponse, error)
	Configure(ctx context.Context, in *daemonpb.ConfigureRequest, opts ...grpc.CallOption) (*daemonpb.ConfigureResponse, error)
	Restart(ctx context.Context, in *daemonpb.RestartRequest, opts ...grpc.CallOption) (*daemonpb.RestartResponse, error)
	ListPackages(ctx context.Context, in *daemonpb.ListPackagesRequest, opts ...grpc.CallOption) (*daemonpb.ListPackagesResponse, error)
	InstallPackage(ctx context.Context, in *daemonpb.InstallPackageRequest, opts ...grpc.CallOption) (*daemonpb.InstallPackageResponse, error)
	RemovePackage(ctx context.Context, in *daemonpb.RemovePackageRequest, opts ...grpc.CallOption) (*daemonpb.RemovePackageResponse, error)
}

// state is a listed daemon's state, from the error it was listed with.
func state(err string) string {
	switch {
	case err == "":
		return StateUp
	case strings.Contains(err, failedServices):
		return StateServicesFailed
	default:
		return StateUnreachable
	}
}

// Build groups the services of resp by the daemon they run on: the GCS's
// own daemon first, then the others by IP.
func Build(resp *daemonpb.ListServicesResponse, self Self) []Daemon {
	byIP := map[string]*Daemon{self.IP: {IP: self.IP, Hostname: self.Hostname, Local: true, Arch: self.Arch, OS: self.OS}}
	for _, r := range resp.GetRemotes() {
		if r.GetIp() == self.IP {
			continue
		}
		byIP[r.GetIp()] = &Daemon{IP: r.GetIp(), Hostname: r.GetHostname(), Arch: r.GetArch(), OS: r.GetOs(), Error: r.GetError()}
	}
	for _, s := range resp.GetServices() {
		ip, bare := fleet.SplitName(s.GetName())
		if ip == "" {
			// The daemon qualifies every name it lists; skip any it didn't
			continue
		}
		d, ok := byIP[ip]
		if !ok {
			d = &Daemon{IP: ip}
			byIP[ip] = d
		}
		d.Services = append(d.Services, Service{
			Name: s.GetName(), Bare: bare, Plugin: s.GetPlugin(), Category: category(s.GetCategory()),
			Running: s.GetRunning(), Stopped: s.GetStopped(), Auth: s.GetAuth(), Self: s.GetName() == self.Engine,
		})
	}
	out := make([]Daemon, 0, len(byIP))
	for _, d := range byIP {
		d.State = state(d.Error)
		if d.Services == nil {
			d.Services = []Service{}
		}
		sort.Slice(d.Services, func(i, j int) bool { return d.Services[i].Name < d.Services[j].Name })
		out = append(out, *d)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Local != out[j].Local {
			return out[i].Local
		}
		return out[i].IP < out[j].IP
	})
	return out
}

// category is a service category's name: "vehicle", "engine", and so on.
func category(c daemonpb.ServiceCategory) string {
	return strings.ToLower(strings.TrimPrefix(c.String(), "SERVICE_CATEGORY_"))
}

// Handler serves the daemon routes.
type Handler struct {
	daemon    client
	transfers http.Handler
	self      Self
	log       zerolog.Logger
}

// NewHandler returns the routes for the daemon c, which is the GCS's own
// daemon, self.
func NewHandler(c client, self Self, log zerolog.Logger) *Handler {
	return &Handler{daemon: c, self: self, log: log, transfers: http.HandlerFunc(noTransfers)}
}

// WithTransfers serves file and model uploads with t; without it they answer
// 503.
func (h *Handler) WithTransfers(t *Transfers) *Handler {
	h.transfers = t
	return h
}

func noTransfers(w http.ResponseWriter, _ *http.Request) {
	httpapi.Error(w, http.StatusServiceUnavailable, "the GCS can't transfer files to daemons")
}

// Routes returns every route the handler serves. It reads nothing of h, so
// a zero Handler's routes give the patterns, as for answering them all with
// 503 when the GCS has no daemon.
func (h *Handler) Routes() []httpapi.Route {
	return []httpapi.Route{
		{Pattern: "GET /api/daemons", Handler: h.serveList},
		{Pattern: "POST /api/daemons/restart_service", Handler: h.serveRestart},
		{Pattern: "POST /api/daemons/stop_service", Handler: h.serveStop},
		{Pattern: "POST /api/daemons/restart", Handler: h.serveRestartDaemon},
		{Pattern: "GET /api/daemons/packages", Handler: h.servePackages},
		{Pattern: "POST /api/daemons/packages/install", Handler: h.serveInstallPackage},
		{Pattern: "POST /api/daemons/packages/remove", Handler: h.serveRemovePackage},
		{Pattern: "GET /api/daemons/config", Handler: h.serveGetConfig},
		{Pattern: "POST /api/daemons/config/convert", Handler: h.serveConvert},
		{Pattern: "POST /api/daemons/config/check", Handler: h.serveCheck},
		{Pattern: "PUT /api/daemons/config", Handler: h.serveApply},
		{Pattern: "GET /ws/daemons/transfer", Handler: h.serveTransfers},
	}
}

// serveTransfers serves GET /ws/daemons/transfer, the websocket files and
// models are uploaded to a daemon over (see Transfers), or 503 without
// WithTransfers.
func (h *Handler) serveTransfers(w http.ResponseWriter, r *http.Request) {
	h.transfers.ServeHTTP(w, r)
}

// serveList serves GET /api/daemons: {"daemons": [...]}, or the daemon's
// error if it can't be listed.
func (h *Handler) serveList(w http.ResponseWriter, r *http.Request) {
	list, err := h.List(r.Context())
	if err != nil {
		h.log.Warn().Err(err).Msg("list services for the daemons page")
		httpapi.RPCError(w, err, authHint)
		return
	}
	httpapi.JSON(w, http.StatusOK, map[string]any{"daemons": list})
}

// List lists every daemon the GCS's daemon knows of, with its services.
func (h *Handler) List(ctx context.Context) ([]Daemon, error) {
	ctx, cancel := context.WithTimeout(ctx, listTimeout)
	defer cancel()
	resp, err := h.daemon.ListServices(ctx, &daemonpb.ListServicesRequest{})
	if err != nil {
		return nil, err
	}
	return Build(resp, h.self), nil
}

// serveRestart serves POST /api/daemons/restart_service {"name": full
// service name}: {"ok": true} once the service has started again.
func (h *Handler) serveRestart(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name string `json:"name"`
	}
	if !httpapi.Decode(w, r, httpapi.SmallBody, &req) {
		return
	}
	if req.Name == "" {
		httpapi.Error(w, http.StatusBadRequest, "a service name is required")
		return
	}
	// A restart runs to the end even if the page goes away, so it never
	// leaves a service half restarted.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), restartTimeout)
	defer cancel()
	if _, err := h.daemon.RestartService(ctx, daemonpb.RestartServiceRequest_builder{ServiceNames: req.Name}.Build()); err != nil {
		h.log.Warn().Err(err).Str("service", req.Name).Msg("restart service")
		httpapi.RPCError(w, err, authHint)
		return
	}
	h.log.Info().Str("service", req.Name).Msg("restarted service")
	httpapi.JSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// serveStop serves POST /api/daemons/stop_service {"name": full service
// name}: {"ok": true} once the service has stopped. It stays stopped, even
// across its daemon's restarts, until restart_service starts it again. The
// GCS doesn't stop itself (409), since nothing on this page could start it
// again.
func (h *Handler) serveStop(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name string `json:"name"`
	}
	if !httpapi.Decode(w, r, httpapi.SmallBody, &req) {
		return
	}
	if req.Name == "" {
		httpapi.Error(w, http.StatusBadRequest, "a service name is required")
		return
	}
	if req.Name == h.self.Engine {
		httpapi.Error(w, http.StatusConflict, "the GCS can't stop itself: nothing could start it again from here")
		return
	}
	// Like a restart, a stop runs to the end even if the page goes away
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), restartTimeout)
	defer cancel()
	if _, err := h.daemon.StopService(ctx, daemonpb.StopServiceRequest_builder{ServiceName: req.Name}.Build()); err != nil {
		h.log.Warn().Err(err).Str("service", req.Name).Msg("stop service")
		httpapi.RPCError(w, err, authHint)
		return
	}
	h.log.Info().Str("service", req.Name).Msg("stopped service")
	httpapi.JSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// serveRestartDaemon serves POST /api/daemons/restart {"ip"}: {"ok": true}
// once the daemon has accepted the restart.
func (h *Handler) serveRestartDaemon(w http.ResponseWriter, r *http.Request) {
	var req struct {
		IP string `json:"ip"`
	}
	if !httpapi.Decode(w, r, httpapi.SmallBody, &req) {
		return
	}
	if req.IP == "" {
		httpapi.Error(w, http.StatusBadRequest, "a daemon ip is required")
		return
	}
	ctx, cancel := context.WithTimeout(daemonrpc.Routed(context.WithoutCancel(r.Context()), req.IP), writeTimeout)
	defer cancel()
	if _, err := h.daemon.Restart(ctx, &daemonpb.RestartRequest{}); err != nil {
		h.log.Warn().Err(err).Str("daemon", req.IP).Msg("restart daemon")
		httpapi.RPCError(w, err, authHint)
		return
	}
	h.log.Info().Str("daemon", req.IP).Msg("restarting daemon")
	httpapi.JSON(w, http.StatusOK, map[string]bool{"ok": true})
}
