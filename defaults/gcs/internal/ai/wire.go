package ai

import (
	"context"
	"strings"
	"time"

	framepb "github.com/cmusatyalab/steeleagle/api/go/steeleagle_protocol/v1/messages/frame"
	"github.com/cmusatyalab/steeleagle/config"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/ai/inferredmission"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/feed"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/fleet"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/flows"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/mission"
)

// WireInference gives Inferred Mission its detectors and its vehicles to
// deploy to, through the daemon; without one (d.Catalog nil) it has neither.
func WireInference(inference *inferredmission.Service, d Deps) {
	if d.Catalog == nil {
		return
	}
	catalog, flowOf, gcsIP, results := d.Catalog, d.FlowOf, d.GCSIP, d.Results
	inference.SetLiveDetectionSource(func(ctx context.Context, vehicle, producer string) (string, error) {
		raw, err := flowOf(ctx, vehicle)
		if err != nil || len(raw) == 0 {
			return "", err
		}
		flow, err := config.ParseFlowConfigFromBytes(raw)
		if err != nil {
			return "", err
		}
		cat, err := catalog(ctx)
		if err != nil {
			return "", err
		}
		return liveDetector(cat, flow, gcsIP, vehicle, producer), nil
	}, func(name string) string {
		if ip, _ := fleet.SplitName(name); ip != "" {
			return name
		}
		return gcsIP + "." + name
	}, results)
	inference.SetDetectorCatalog(func(ctx context.Context, vehicle string) ([]inferredmission.DetectorOption, error) {
		cat, err := catalog(ctx)
		if err != nil {
			return nil, err
		}
		return detectorOptions(cat, gcsIP, vehicle), nil
	})
	if d.Sender != nil {
		inference.SetDeployer(vehicleDeployer{d.Sender, d.Missions})
	}
}

// ObserveFeed hands Inferred Mission a message of the GCS's feed: telemetry,
// and H.264 frames.
func ObserveFeed(inference *inferredmission.Service, msg feed.Message) {
	now := time.Now()
	if msg.Telemetry != nil {
		inference.IngestTelemetry(msg.Vehicle, msg.Telemetry, now)
	}
	frame := msg.Frame
	if frame == nil || frame.GetCodec() != framepb.Codec_CODEC_H264 {
		return
	}
	encoded := inferredmission.EncodedFrame{Producer: msg.Producer, Vehicle: msg.Vehicle, Data: frame.GetEncodedData(),
		ReceivedAt: now, ID: frame.GetId(), Keyframe: frame.GetKeyframe(), Session: msg.Session, Seq: msg.Seq,
		Motion: inferredmission.CameraMotion(frame.GetPositionInfo(), frame.GetGimbalInfo())}
	if frame.HasTimestamp() && frame.GetTimestamp().IsValid() {
		encoded.CapturedAt = frame.GetTimestamp().AsTime()
	}
	inference.Ingest(encoded)
}

// liveDetector selects one detector on the GCS's daemon that can observe the
// requested producer in the vehicle's active flow. A full mission binding is
// validated separately against Plan's draft flow.
func liveDetector(cat flows.Catalog, flow *config.FlowConfig, gcsIP, vehicle, producer string) string {
	vehicleIP, _ := fleet.SplitName(vehicle)
	qualify := func(name string) string {
		return fleet.QualifyFlowName(name, vehicle, vehicleIP, gcsIP)
	}
	from := ""
	for _, node := range flow.Producers {
		// Older daemons use a bare vehicle stream in active flows. A named
		// engine producer still needs its own qualified identity.
		bareStream := !strings.ContainsAny(node.Name, "./") && vehicle+"."+node.Name == producer
		if qualify(node.Name) == producer || bareStream {
			from = node.Name
			break
		}
	}
	if from == "" || feed.VehicleOf(producer) != vehicle {
		return ""
	}
	local, ok := cat.Daemon(gcsIP)
	if !ok || !local.Local {
		return ""
	}
	detectors := map[string]bool{}
	for _, engine := range local.Engines {
		kind, _ := feed.ResultType(engine.Result)
		// Some other engines also emit DetectionResult, for example as a
		// tile relevance result. Include only declared object detectors.
		if engine.Typed && engine.Category != nil && *engine.Category == "detection" && kind == "DetectionResult" {
			detectors[engine.Name] = true
		}
	}
	edges := map[string][]string{}
	for _, edge := range flow.Edges {
		edges[edge.From] = append(edges[edge.From], edge.To)
	}
	pending := []string{from}
	seen := map[string]bool{}
	selected := ""
	for len(pending) != 0 {
		next := pending[0]
		pending = pending[1:]
		if seen[next] {
			continue
		}
		seen[next] = true
		if name := qualify(next); detectors[name] {
			if selected != "" && selected != name {
				return ""
			}
			selected = name
		}
		pending = append(pending, edges[next]...)
	}
	return selected
}

// vehicleDeployer sends Inferred Mission's missions to vehicles to compile.
type vehicleDeployer struct {
	sender  *mission.Sender
	service *mission.Service
}

func (d vehicleDeployer) VehicleMission(ctx context.Context, plan mission.PlanningContext, g mission.Graph) ([]byte, string, error) {
	return d.service.VehicleMission(ctx, plan, g)
}

func (d vehicleDeployer) CompileOnVehicle(ctx context.Context, vehicle, name string, flow, geojson []byte, dsl string) error {
	return d.sender.CompileOnVehicle(ctx, vehicle, name, flow, geojson, dsl)
}

func (d vehicleDeployer) SetDataFailsafeMission(ctx context.Context, vehicle string) error {
	return d.sender.SetDataFailsafeMission(ctx, vehicle)
}

// detectorOptions lists the detection engines a vehicle's flows can name:
// those on its own daemon (local.) and on the GCS's (remote.), its own first.
func detectorOptions(cat flows.Catalog, gcsIP, vehicle string) []inferredmission.DetectorOption {
	vehicleIP, _ := fleet.SplitName(vehicle)
	options := []inferredmission.DetectorOption{}
	for _, daemon := range []struct {
		ip, prefix string
	}{{vehicleIP, fleet.LocalPrefix}, {gcsIP, fleet.RemotePrefix}} {
		if daemon.ip == "" || (daemon.prefix == fleet.RemotePrefix && gcsIP == vehicleIP) {
			continue
		}
		d, ok := cat.Daemon(daemon.ip)
		if !ok {
			continue
		}
		for _, engine := range d.Engines {
			kind, _ := feed.ResultType(engine.Result)
			if !engine.Typed || engine.Category == nil || *engine.Category != "detection" || kind != "DetectionResult" {
				continue
			}
			_, bare := fleet.SplitName(engine.Name)
			options = append(options, inferredmission.DetectorOption{
				Name: daemon.prefix + bare, Engine: engine.Name, Evidence: d.IP == gcsIP,
			})
		}
	}
	return options
}
