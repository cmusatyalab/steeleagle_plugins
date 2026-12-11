package main

import (
	"slices"
	"testing"

	telemetrypb "github.com/cmusatyalab/steeleagle/api/go/steeleagle_protocol/v1/messages/telemetry"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/ai/inferredmission"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/dump"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/feed"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/fleet"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/metrics"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/pins"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/rtc"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/rs/zerolog"
)

func testHub(t *testing.T) *rtc.Hub {
	t.Helper()
	hub, err := rtc.NewHub(rtc.Options{}, zerolog.Nop())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { hub.Close() })
	return hub
}

func stageNames(p pipeline) []string {
	var names []string
	for _, s := range p.stages() {
		names = append(names, s.name)
	}
	return names
}

// TestPipelineStageOrder ensures that the feed's stages run in the order
// the GCS has always run them, and that missing pieces have no stage.
func TestPipelineStageOrder(t *testing.T) {
	p := pipeline{
		recorder:  &dump.Recorder{},
		frameAge:  metrics.NewFrameAge(prometheus.NewRegistry()),
		tracker:   &fleet.Tracker{},
		poses:     pins.NewPoseHistory(),
		hub:       testHub(t),
		inference: &inferredmission.Service{},
	}
	want := []string{"dump", "frame age", "tracker", "poses", "hub", "inference"}
	if got := stageNames(p); !slices.Equal(got, want) {
		t.Errorf("stages = %v, want %v", got, want)
	}
	p.recorder, p.tracker, p.inference = nil, nil, nil
	want = []string{"frame age", "poses", "hub"}
	if got := stageNames(p); !slices.Equal(got, want) {
		t.Errorf("stages without a recorder, tracker or inference = %v, want %v", got, want)
	}
}

// fakeTracker records what the tracker stage tells it.
type fakeTracker struct{ telemetry, frames []string }

func (f *fakeTracker) ReceivedTelemetry(vehicle string, _ *telemetrypb.Telemetry) {
	f.telemetry = append(f.telemetry, vehicle)
}
func (f *fakeTracker) ReceivedFrame(vehicle string) { f.frames = append(f.frames, vehicle) }

// TestPipelineTrackerCountsNonTelemetryAsFrame ensures that every message
// without telemetry counts as a frame for the tracker.
func TestPipelineTrackerCountsNonTelemetryAsFrame(t *testing.T) {
	f := &fakeTracker{}
	s := trackerStage(f)
	s.handle(feed.Message{Vehicle: "alpha"})
	s.handle(feed.Message{Vehicle: "bravo", Telemetry: &telemetrypb.Telemetry{}})
	if !slices.Equal(f.frames, []string{"alpha"}) || !slices.Equal(f.telemetry, []string{"bravo"}) {
		t.Errorf("frames %v, telemetry %v; want [alpha], [bravo]", f.frames, f.telemetry)
	}
}

// TestPipelineDeliversToHub ensures that the publisher hands messages on to
// the viewers.
func TestPipelineDeliversToHub(t *testing.T) {
	hub := testHub(t)
	p := pipeline{frameAge: metrics.NewFrameAge(prometheus.NewRegistry()), poses: pins.NewPoseHistory(), hub: hub}
	const producer = "100.64.0.1.alpha.telemetry"
	p.publisher()(feed.Message{Producer: producer, Vehicle: "100.64.0.1.alpha", Telemetry: &telemetrypb.Telemetry{}})
	for _, s := range hub.Streams() {
		if s.Producer == producer {
			return
		}
	}
	t.Errorf("streams = %+v, want %s", hub.Streams(), producer)
}
