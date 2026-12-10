// Package daemonrpc holds what every call through the GCS's daemon shares.
//
// The GCS talks to every other daemon, and to every vehicle, through its own
// daemon: a call carries the name of its target (a daemon's IP or a
// vehicle's name) as its route key, and the GCS's daemon forwards it there
// (or answers it itself).
package daemonrpc

import (
	"context"

	"google.golang.org/grpc/metadata"
)

// RouteKey is the gRPC metadata key the GCS's daemon routes a call by.
const RouteKey = "x-route-key"

// Routed returns ctx with key as its route key, so the GCS's daemon sends the
// call to the daemon or vehicle named key.
func Routed(ctx context.Context, key string) context.Context {
	return metadata.AppendToOutgoingContext(ctx, RouteKey, key)
}
