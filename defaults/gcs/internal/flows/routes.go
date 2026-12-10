package flows

import (
	"context"
	"errors"
	"net/http"

	daemonpb "github.com/cmusatyalab/steeleagle/api/go/steeleagle_protocol/v1/services/daemon"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/fleet"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/httpapi"
	"github.com/rs/zerolog"
)

// Lister lists the running vehicles and the flow catalog, from one listing
// of the daemon's services.
type Lister func(ctx context.Context) ([]fleet.Vehicle, Catalog, error)

// FlowSetter sets a vehicle's flow; *fleet.Tracker is one.
type FlowSetter interface {
	SetFlow(ctx context.Context, vehicle string, toml []byte) error
}

// Handler serves the Flow Builder's routes that need the daemon: the
// catalog, and pushing a flow to its vehicle.
type Handler struct {
	daemon serviceLister
	list   Lister
	set    FlowSetter
	// gcsIP and gcsHostname are the IP and hostname of the GCS's own daemon,
	// the orchestrator.
	gcsIP       string
	gcsHostname string
	log         zerolog.Logger
}

// NewHandler returns a Handler that lists the catalog from daemon, and
// pushes flows resolved with list (as Deploy resolves them) with set.
func NewHandler(daemon daemonpb.DaemonServiceClient, list Lister, set FlowSetter, gcsIP, gcsHostname string, log zerolog.Logger) *Handler {
	return &Handler{daemon: daemon, list: list, set: set, gcsIP: gcsIP, gcsHostname: gcsHostname, log: log}
}

// Routes returns the routes that need the daemon. It reads nothing of h, so
// a zero Handler lists them, e.g. for httpapi.Unavailable.
func (h *Handler) Routes() []httpapi.Route {
	return []httpapi.Route{
		{Pattern: "GET /api/flows/catalog", Handler: h.serveCatalog},
		{Pattern: "POST /api/flows/push", Handler: h.servePush},
	}
}

// OfflineRoutes returns the Flow Builder's routes that need no daemon:
// importing a flow config's TOML, and def, the flow it starts with.
func OfflineRoutes(def DefaultFlow) []httpapi.Route {
	return []httpapi.Route{
		{Pattern: "POST /api/flows/from_toml", Handler: serveFromTOML},
		{Pattern: "GET /api/flows/default", Handler: def.ServeHTTP},
	}
}

// serveFromTOML serves POST /api/flows/from_toml: it parses the TOML of a
// flow config ({"toml": "..."}) into a template, which it writes as JSON with
// no vehicle. A document that isn't a flow config, or has no producers or
// engines, is a 422 with the reason as its detail.
func serveFromTOML(w http.ResponseWriter, r *http.Request) {
	var req struct {
		TOML string `json:"toml"`
	}
	if !httpapi.Decode(w, r, httpapi.LargeBody, &req) {
		return
	}
	t, err := ParseTemplateTOML([]byte(req.TOML))
	if err == nil && len(t.Producers) == 0 && len(t.Engines) == 0 {
		err = errors.New("no producers or engines in this flow")
	}
	if err != nil {
		httpapi.Error(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	httpapi.JSON(w, http.StatusOK, t)
}
