package fleet

import (
	"sync"
	"time"

	telemetrypb "github.com/cmusatyalab/steeleagle/api/go/steeleagle_protocol/v1/messages/telemetry"

	"github.com/rs/zerolog"
	"google.golang.org/grpc"

	daemonpb "github.com/cmusatyalab/steeleagle/api/go/steeleagle_protocol/v1/services/daemon"
	vehiclepb "github.com/cmusatyalab/steeleagle/api/go/steeleagle_protocol/v1/services/vehicle"
)

// vehicleState is what Tracker tracks about a vehicle. Tracker.mu guards it.
type vehicleState struct {
	inFlight bool   // a push is running
	again    bool   // push once more when the running push is done
	status   string // see Tracker.Status
	checking bool   // a check is running
	// present is whether the vehicle was in the last snapshot.
	present bool
	// armed is whether the vehicle is checked until its data arrives: from
	// when it connects, or is held, until its data arrives or a mission
	// starts on it.
	armed bool
	// attempts is how many checks have run since the vehicle was armed;
	// nextCheck is when the next may run.
	attempts  int
	nextCheck time.Time
	// lastTelemetry and lastFrame are when the GCS last received the
	// vehicle's telemetry and frames, and telemetry is the last it received.
	lastTelemetry, lastFrame time.Time
	telemetry                *telemetrypb.Telemetry
	// track is where the vehicle has been, from its telemetry.
	track track
	// auto is whether a mission this GCS started runs on the vehicle.
	auto bool
}

// Tracker is what the GCS knows of each vehicle beyond the daemon's listing:
// its last telemetry, when its frames last arrived, its track, and whether a
// mission this GCS started runs on it (AUTO). It also keeps the GCS flow,
// which carries that telemetry and video to the GCS, on each vehicle, and
// tracks how each push of it went (see push.go).
type Tracker struct {
	daemon  daemonpb.DaemonServiceClient
	data    vehiclepb.DataServiceClient
	spec    FlowSpec
	log     zerolog.Logger
	pending sync.WaitGroup
	now     func() time.Time // the clock, replaced by tests

	mu       sync.Mutex
	snap     Snapshot
	hasSnap  bool
	vehicles map[string]*vehicleState
}

// NewTracker returns a Tracker that talks to the daemon over conn.
func NewTracker(conn grpc.ClientConnInterface, spec FlowSpec, log zerolog.Logger) *Tracker {
	return &Tracker{
		daemon:   daemonpb.NewDaemonServiceClient(conn),
		data:     vehiclepb.NewDataServiceClient(conn),
		spec:     spec,
		log:      log,
		now:      time.Now,
		vehicles: map[string]*vehicleState{},
	}
}

// state returns the vehicle's state, creating it. The caller holds f.mu.
func (f *Tracker) state(name string) *vehicleState {
	st := f.vehicles[name]
	if st == nil {
		st = &vehicleState{}
		f.vehicles[name] = st
	}
	return st
}

// ReceivedTelemetry records telemetry of the vehicle that the GCS received.
func (f *Tracker) ReceivedTelemetry(vehicle string, t *telemetrypb.Telemetry) {
	f.mu.Lock()
	defer f.mu.Unlock()
	st := f.state(vehicle)
	st.lastTelemetry, st.telemetry = f.now(), t
	st.track.add(t)
}

// ReceivedFrame records that the GCS received a frame of the vehicle.
func (f *Tracker) ReceivedFrame(vehicle string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.state(vehicle).lastFrame = f.now()
}

// Telemetry returns the last telemetry of the vehicle the GCS received, or nil
// if it received none.
func (f *Tracker) Telemetry(vehicle string) *telemetrypb.Telemetry {
	f.mu.Lock()
	defer f.mu.Unlock()
	if st := f.vehicles[vehicle]; st != nil {
		return st.telemetry
	}
	return nil
}

// Track returns where the vehicle has been, as [long, lat, alt], oldest
// first, or nil if the GCS received no position of it, and how far over the
// ground it had flown before the first of those points (see track.start).
func (f *Tracker) Track(vehicle string) (points [][3]float64, start float64) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if st := f.vehicles[vehicle]; st != nil {
		return st.track.points(), st.track.start
	}
	return nil, 0
}

// SetAuto records whether a mission this GCS started runs on each vehicle:
// true once it starts, false once it is stopped or held.
func (f *Tracker) SetAuto(vehicles []string, auto bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, name := range vehicles {
		f.state(name).auto = auto
	}
}

// Auto is whether a mission this GCS started runs on the vehicle.
func (f *Tracker) Auto(vehicle string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	st := f.vehicles[vehicle]
	return st != nil && st.auto
}
