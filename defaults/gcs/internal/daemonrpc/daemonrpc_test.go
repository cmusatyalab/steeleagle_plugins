package daemonrpc

import (
	"context"
	"reflect"
	"testing"

	"google.golang.org/grpc/metadata"
)

func TestRouted(t *testing.T) {
	md, ok := metadata.FromOutgoingContext(Routed(context.Background(), "100.64.0.2"))
	if !ok || !reflect.DeepEqual(md.Get(RouteKey), []string{"100.64.0.2"}) {
		t.Errorf("Routed metadata = %v, want %s: [100.64.0.2]", md, RouteKey)
	}
}
