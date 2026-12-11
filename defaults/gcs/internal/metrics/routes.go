package metrics

import (
	"net/http"

	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/httpapi"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promhttp"
)

// Routes serves the Metrics page and the GCS's own metrics:
//
//   - GET /metrics: the metrics in reg, which Prometheus scrapes
//   - GET /api/metrics/targets: targets, the daemons Prometheus scrapes
//     (see NewTargetsHandler)
//   - GET /api/metrics/flow: flow, a vehicle's flow with its numbers (see
//     NewFlowHandler)
func Routes(reg *prometheus.Registry, targets, flow http.HandlerFunc) []httpapi.Route {
	return []httpapi.Route{
		{Pattern: "GET /metrics", Handler: promhttp.HandlerFor(reg, promhttp.HandlerOpts{}).ServeHTTP},
		{Pattern: "GET /api/metrics/targets", Handler: targets},
		{Pattern: "GET /api/metrics/flow", Handler: flow},
	}
}
