// The feed pipeline: what happens to each frame and telemetry message the
// GCS's engine receives.

package main

import (
	"time"

	telemetrypb "github.com/cmusatyalab/steeleagle/api/go/steeleagle_protocol/v1/messages/telemetry"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/ai"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/ai/inferredmission"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/dump"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/feed"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/fleet"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/metrics"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/pins"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/rtc"
)

// stage is one step of the feed pipeline.
type stage struct {
	name   string
	handle func(feed.Message)
}

// pipeline hands each message of the feed to the GCS's parts, in this order:
//
//   - dump: frames are recorded first, as they came (only with a dump_dir);
//   - frame age: how old each frame is when it arrives, for the Metrics page;
//   - tracker: which vehicles' data is arriving, so the GCS flow is pushed
//     again to those whose data isn't, and their last telemetry for the
//     vehicle list (only with a daemon);
//   - poses: where each frame was taken, to place detections on the map;
//   - hub: the viewers, over WebRTC;
//   - inference: Inferred Mission (only if it is available).
//
// A nil recorder, tracker or inference has no stage. The stages run on the
// engine's goroutine, so none may block for long.
type pipeline struct {
	recorder  *dump.Recorder
	frameAge  *metrics.FrameAge
	tracker   *fleet.Tracker
	poses     *pins.PoseHistory
	hub       *rtc.Hub
	inference *inferredmission.Service
}

// stages returns the pipeline's stages, in order.
func (p pipeline) stages() []stage {
	var stages []stage
	if p.recorder != nil {
		stages = append(stages, stage{"dump", func(msg feed.Message) {
			if msg.Frame != nil {
				p.recorder.Write(msg.Producer, msg.Seq, msg.Frame, time.Now())
			}
		}})
	}
	stages = append(stages, stage{"frame age", func(msg feed.Message) {
		if msg.Frame != nil {
			p.frameAge.Observe(msg.Vehicle, msg.Frame, time.Now())
		}
	}})
	if p.tracker != nil {
		stages = append(stages, trackerStage(p.tracker))
	}
	stages = append(stages,
		stage{"poses", func(msg feed.Message) {
			if msg.Telemetry != nil {
				p.poses.Telemetry(msg.Vehicle, msg.Telemetry, time.Now())
			} else if msg.Frame != nil {
				p.poses.Frame(msg.Producer, msg.Session, msg.Seq, msg.Frame)
			}
		}},
		stage{"hub", p.hub.Publish})
	if p.inference != nil {
		stages = append(stages, stage{"inference", func(msg feed.Message) { ai.ObserveFeed(p.inference, msg) }})
	}
	return stages
}

// publisher returns the function that hands a message to every stage.
func (p pipeline) publisher() func(feed.Message) {
	stages := p.stages()
	return func(msg feed.Message) {
		for _, s := range stages {
			s.handle(msg)
		}
	}
}

// frameTracker is what the tracker stage tells *fleet.Tracker.
type frameTracker interface {
	ReceivedTelemetry(vehicle string, t *telemetrypb.Telemetry)
	ReceivedFrame(vehicle string)
}

// trackerStage tells t of each message: its telemetry, or else a frame.
func trackerStage(t frameTracker) stage {
	return stage{"tracker", func(msg feed.Message) {
		if msg.Telemetry != nil {
			t.ReceivedTelemetry(msg.Vehicle, msg.Telemetry)
		} else {
			t.ReceivedFrame(msg.Vehicle)
		}
	}}
}
