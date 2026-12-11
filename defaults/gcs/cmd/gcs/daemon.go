// The GCS's connection to its daemon, and what stands in for it without one.

package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"time"

	daemonpb "github.com/cmusatyalab/steeleagle/api/go/steeleagle_protocol/v1/services/daemon"
	"github.com/cmusatyalab/steeleagle/config"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/daemons"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/fleet"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/flows"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/mission"
	"github.com/rs/zerolog"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"
)

const (
	// listCacheTTL is how long a listing of the daemon's services is shared
	// before the daemon is asked again: the browsers poll the vehicle list
	// every 500ms each, but the daemon is listed at most once a second.
	listCacheTTL = time.Second
	// listTimeout bounds a listing of the daemon's services.
	listTimeout = 10 * time.Second
	// missionChunkSize and missionSendTimeout are how missions are sent to
	// vehicles: in chunks of this size, each call bounded by this timeout.
	missionChunkSize   = 1 << 20
	missionSendTimeout = 30 * time.Second
)

// daemonDeps is everything the GCS builds on its daemon. A nil *daemonDeps
// means the GCS has no daemon socket: each page then serves its daemon
// routes as 503s (see routes.go).
type daemonDeps struct {
	conn *grpc.ClientConn
	// client lists the daemon's services; every lister shares its cached
	// listing.
	client daemonpb.DaemonServiceClient
	// hostname is the hostname of the GCS's own daemon (see daemonHostname).
	hostname string
	// list lists the running vehicles and the flow catalog at once; catalog
	// and running each make a listing and return one half of it.
	list    flows.Lister
	catalog mission.CatalogFunc
	running mission.VehiclesFunc
	// flowOf returns the flow a vehicle runs.
	flowOf func(ctx context.Context, vehicle string) ([]byte, error)
}

// dialDaemon connects to the daemon at socket, for a GCS whose daemon has
// the IP gcsIP, and asks it its hostname.
func dialDaemon(socket, gcsIP string, log zerolog.Logger) (*daemonDeps, error) {
	conn, err := grpc.NewClient("unix://"+socket, grpc.WithTransportCredentials(insecure.NewCredentials()))
	if err != nil {
		return nil, fmt.Errorf("could not connect to the daemon: %w", err)
	}
	// Everything that lists the daemon's services shares one listing
	client := fleet.NewCachedDaemon(daemonpb.NewDaemonServiceClient(conn), listCacheTTL, listTimeout)
	return newDaemonDeps(conn, client, gcsIP, daemonHostname(context.Background(), client, log)), nil
}

// newDaemonDeps builds the daemon's listers on client, for a GCS whose daemon
// has the IP gcsIP and goes by hostname.
func newDaemonDeps(conn *grpc.ClientConn, client daemonpb.DaemonServiceClient, gcsIP, hostname string) *daemonDeps {
	list := daemonLister(client, gcsIP, hostname)
	return &daemonDeps{
		conn:     conn,
		client:   client,
		hostname: hostname,
		list:     list,
		catalog: func(ctx context.Context) (flows.Catalog, error) {
			_, cat, err := list(ctx)
			return cat, err
		},
		running: func(ctx context.Context) ([]fleet.Vehicle, error) {
			vs, _, err := list(ctx)
			return vs, err
		},
		flowOf: func(ctx context.Context, vehicle string) ([]byte, error) {
			return fleet.GetFlow(ctx, conn, vehicle)
		},
	}
}

// Close closes the connection to the daemon.
func (d *daemonDeps) Close() error {
	return d.conn.Close()
}

// sender sends missions to the vehicles through the daemon.
func (d *daemonDeps) sender() *mission.Sender {
	return mission.NewSender(d.conn, missionChunkSize, missionSendTimeout)
}

// listedClient is a daemon client whose ListServices answers with a listing
// already made, so fleet.List can read it without listing again.
type listedClient struct {
	daemonpb.DaemonServiceClient
	resp *daemonpb.ListServicesResponse
}

func (c listedClient) ListServices(context.Context, *daemonpb.ListServicesRequest, ...grpc.CallOption) (*daemonpb.ListServicesResponse, error) {
	return c.resp, nil
}

// daemonLister lists the running vehicles and the flow catalog from one
// ListServices call. gcsIP and gcsHostname are the IP and hostname of the
// GCS's own daemon.
func daemonLister(c daemonpb.DaemonServiceClient, gcsIP, gcsHostname string) flows.Lister {
	return func(ctx context.Context) ([]fleet.Vehicle, flows.Catalog, error) {
		resp, err := c.ListServices(ctx, &daemonpb.ListServicesRequest{})
		if err != nil {
			return nil, flows.Catalog{}, err
		}
		snap, err := fleet.List(ctx, listedClient{c, resp})
		if err != nil {
			return nil, flows.Catalog{}, err
		}
		return snap.Vehicles, flows.BuildCatalog(resp, gcsIP, gcsHostname), nil
	}
}

// defaultHostname is the hostname eagled uses if its config sets none.
const defaultHostname = "eagled"

// daemonHostname returns the hostname the GCS's own daemon goes by, from its
// config, which is how other daemons and flows name it. If the config can't be
// read it warns and falls back to the machine's hostname.
func daemonHostname(ctx context.Context, c daemonpb.DaemonServiceClient, log zerolog.Logger) string {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	resp, err := c.GetConfiguration(ctx, &daemonpb.GetConfigurationRequest{})
	if err == nil {
		var cfg *config.DaemonConfig
		if cfg, err = config.ParseDaemonConfigFromBytes(resp.GetConfigToml()); err == nil {
			if cfg.Daemon.Hostname == "" {
				return defaultHostname
			}
			return cfg.Daemon.Hostname
		}
	}
	host, _ := os.Hostname()
	log.Warn().Err(err).Str("hostname", host).Msg("could not read the daemon's hostname; using the machine's")
	return host
}

// errNoDaemon is what calls to the daemon fail with when the GCS has no
// daemon socket.
var errNoDaemon = errors.New("the GCS has no connection to the daemon")

// noDaemonConfigs stands in for the daemons without a daemon socket: it can
// list none, so Prometheus is given no daemons to scrape.
type noDaemonConfigs struct{}

func (noDaemonConfigs) List(context.Context) ([]daemons.Daemon, error) {
	return nil, errNoDaemon
}

func (noDaemonConfigs) ReadConfig(context.Context, string) ([]byte, error) {
	return nil, errNoDaemon
}
