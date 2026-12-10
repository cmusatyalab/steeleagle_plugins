package fleet

import (
	"math"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	common "github.com/cmusatyalab/steeleagle/api/go/steeleagle_protocol/v1/common"
	telemetrypb "github.com/cmusatyalab/steeleagle/api/go/steeleagle_protocol/v1/messages/telemetry"
	daemonpb "github.com/cmusatyalab/steeleagle/api/go/steeleagle_protocol/v1/services/daemon"
	"github.com/cmusatyalab/steeleagle/config"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/httpapi"
	"github.com/rs/zerolog"
)

const (
	// staleSeconds is the last_updated of a vehicle with no telemetry.
	staleSeconds = 1e6
)

// Location is a position in the shape the UI reads.
type Location struct {
	Lat  float64 `json:"lat"`
	Long float64 `json:"long"`
	Alt  float64 `json:"alt"`
}

// Velocity is a body-frame velocity in the shape the UI reads.
type Velocity struct {
	XVel       float64 `json:"x_vel"`
	YVel       float64 `json:"y_vel"`
	ZVel       float64 `json:"z_vel"`
	AngularVel float64 `json:"angular_vel"`
}

// CameraView is where the vehicle's gimbal camera points.
type CameraView struct {
	// Yaw is in degrees clockwise from north, in [0, 360).
	Yaw float64 `json:"yaw"`
	// Pitch is in degrees, negative below the horizon.
	Pitch float64 `json:"pitch"`
	// HFov and VFov are the camera's horizontal and vertical field of view in
	// degrees, from the driver's capabilities; omitted if it gives none.
	HFov float64 `json:"hfov,omitempty"`
	VFov float64 `json:"vfov,omitempty"`
}

// Alerts are a vehicle's warnings, each the name of its level without the
// enum's prefix (e.g. "CRITICAL" for BATTERY_WARNING_CRITICAL), or empty if
// there is none.
type Alerts struct {
	Battery      string `json:"battery,omitempty"`
	GPS          string `json:"gps,omitempty"`
	Magnetometer string `json:"magnetometer,omitempty"`
	Connection   string `json:"connection,omitempty"`
	Compass      string `json:"compass,omitempty"`
}

// VehicleJSON is a vehicle as the UI reads it.
type VehicleJSON struct {
	Name        string    `json:"name"`
	Model       string    `json:"model"`
	Type        string    `json:"type"`
	Battery     int       `json:"battery"`
	Sats        int       `json:"sats"`
	Mag         int       `json:"mag"`
	LastUpdated float64   `json:"last_updated"`
	Selected    bool      `json:"selected"`
	Home        *Location `json:"home,omitempty"`
	Current     Location  `json:"current"`
	Bearing     float64   `json:"bearing"`
	Velocity    *Velocity `json:"velocity,omitempty"`
	GCSFlow     string    `json:"gcs_flow"`
	// Reachable is whether the vehicle's daemon lists it now, so it can be
	// commanded even if its data isn't reaching the GCS. A vehicle on a
	// daemon that is unavailable is not.
	Reachable bool `json:"reachable"`
	// Track is where the vehicle has been, as [long, lat, alt], oldest
	// first; omitted if the GCS received no position of it.
	Track [][3]float64 `json:"track,omitempty"`
	// TrackStart is how far over the ground, in meters, the vehicle had flown
	// before the first point of Track, so that places along the track can be
	// fixed as it moves on.
	TrackStart float64 `json:"track_start,omitempty"`
	// Camera is where the gimbal camera points; omitted if the telemetry
	// has no gimbal pose.
	Camera *CameraView `json:"camera,omitempty"`
	// Auto is whether a mission this GCS started is running on the vehicle:
	// from when it started until it is stopped or held.
	Auto bool `json:"auto"`
	// Mode is the driver's flight mode without its prefix (e.g.
	// "RETURN_TO_HOME"), and Motion its motion status ("HOLDING",
	// "IN_TRANSIT" or "STOPPED"); empty if unknown.
	Mode   string `json:"mode"`
	Motion string `json:"motion"`
	// Alerts are the vehicle's warnings.
	Alerts Alerts `json:"alerts"`
	// Setpoint is the position the vehicle was sent to, with its altitude
	// relative like Current's; omitted unless the driver's setpoint is a
	// global position.
	Setpoint *Location `json:"setpoint,omitempty"`
}

// ToVehicleJSON maps a vehicle and its latest telemetry to the UI's shape.
// flowStatus is the state of the vehicle's GCS dataflow. A nil t, or one with
// no timestamp, gives zeroed fields and a last_updated of 1e6 seconds.
func ToVehicleJSON(v Vehicle, t *telemetrypb.Telemetry, flowStatus string, now time.Time) VehicleJSON {
	out := VehicleJSON{
		Name: v.Name, Model: v.Plugin, Type: "UAV",
		LastUpdated: staleSeconds, GCSFlow: flowStatus,
	}
	if t == nil {
		return out
	}
	if ts := t.GetTimestamp(); ts != nil {
		out.LastUpdated = now.Sub(ts.AsTime()).Seconds()
	}
	out.Battery = int(t.GetBatteryInfo().GetPercentage())
	out.Sats = int(t.GetGpsInfo().GetSatellites())
	out.Mag = int(t.GetAlertInfo().GetMagnetometerWarning())
	pos := t.GetPositionInfo()
	if h := pos.GetHome(); h != nil {
		out.Home = &Location{Lat: h.GetLatitude(), Long: h.GetLongitude(), Alt: float64(h.GetAltitude())}
	}
	g := pos.GetGlobalPosition()
	out.Current = Location{
		Lat: g.GetLatitude(), Long: g.GetLongitude(),
		Alt: math.Max(0, float64(pos.GetRelativePosition().GetZ())),
	}
	out.Bearing = wrap360(float64(g.GetHeading()))
	if vel := pos.GetVelocityBody(); vel != nil {
		out.Velocity = &Velocity{
			XVel: float64(vel.GetXVel()), YVel: float64(vel.GetYVel()),
			ZVel: float64(vel.GetZVel()), AngularVel: float64(vel.GetAngularVel()),
		}
	}
	out.Camera = CameraViewOf(t.GetGimbalInfo(), out.Bearing)
	if c := gimbalCamera(v.Driver); out.Camera != nil && c != nil {
		out.Camera.HFov, out.Camera.VFov = float64(c.HFov), float64(c.VFov)
	}
	out.Setpoint = globalSetpoint(pos)
	out.Mode = enumName(t.GetMode().String(), "MODE_")
	out.Motion = enumName(t.GetMotionStatus().String(), "MOTION_STATUS_")
	a := t.GetAlertInfo()
	out.Alerts = Alerts{
		Battery:      enumName(a.GetBatteryWarning().String(), "BATTERY_WARNING_"),
		GPS:          enumName(a.GetGpsWarning().String(), "GPS_WARNING_"),
		Magnetometer: enumName(a.GetMagnetometerWarning().String(), "MAGNETOMETER_WARNING_"),
		Connection:   enumName(a.GetConnectionWarning().String(), "CONNECTION_WARNING_"),
		Compass:      enumName(a.GetCompassWarning().String(), "COMPASS_WARNING_"),
	}
	return out
}

// enumName is an enum value's name without its prefix, or "" for the
// unspecified value.
func enumName(name, prefix string) string {
	name = strings.TrimPrefix(name, prefix)
	if name == "UNSPECIFIED" {
		return ""
	}
	return name
}

func wrap360(deg float64) float64 {
	return math.Mod(math.Mod(deg, 360)+360, 360)
}

// CameraViewOf is where gimbal g points, or nil if it reports no pose. Its pose
// in NEU is used if given; otherwise its pose relative to the body, turned by
// the vehicle's bearing (taking the body as level).
func CameraViewOf(g *telemetrypb.GimbalInfo, bearing float64) *CameraView {
	if p := g.GetPoseNeu(); p != nil {
		return &CameraView{Yaw: wrap360(float64(p.GetYaw())), Pitch: float64(p.GetPitch())}
	}
	if p := g.GetPoseBody(); p != nil {
		return &CameraView{Yaw: wrap360(bearing + float64(p.GetYaw())), Pitch: float64(p.GetPitch())}
	}
	return nil
}

// gimbalCamera is the camera the gimbal pose is of: the driver's camera on
// the gimbal, else its primary camera, else its first; nil if it has none.
func gimbalCamera(d *config.DriverCap) *config.DriverCamera {
	if d == nil || len(d.Cameras) == 0 {
		return nil
	}
	for i := range d.Cameras {
		if d.Cameras[i].Gimbal {
			return &d.Cameras[i]
		}
	}
	for i := range d.Cameras {
		if d.Cameras[i].Primary {
			return &d.Cameras[i]
		}
	}
	return &d.Cameras[0]
}

// globalSetpoint is the setpoint of pos if it is a global position, else nil;
// also nil without a GPS fix, which its altitude is made relative by.
// Its altitude, which is above sea level like the global position's, is
// made relative to takeoff like the vehicle's own, and at least 0.
func globalSetpoint(pos *telemetrypb.PositionInfo) *Location {
	a := pos.GetSetpoint()
	if a == nil || pos.GetGlobalPosition() == nil {
		return nil
	}
	var sp common.GlobalPosition
	if err := a.UnmarshalTo(&sp); err != nil {
		return nil
	}
	alt := float64(sp.GetAltitude()) - float64(pos.GetGlobalPosition().GetAltitude()) +
		float64(pos.GetRelativePosition().GetZ())
	return &Location{Lat: sp.GetLatitude(), Long: sp.GetLongitude(), Alt: math.Max(0, alt)}
}

// Vehicles serves the vehicle list.
type Vehicles struct {
	daemon  daemonpb.DaemonServiceClient
	tracker *Tracker
	log     zerolog.Logger

	mu sync.Mutex
	// known are the vehicles last listed, by name: those of a daemon that
	// becomes unavailable are still listed, as disconnected.
	known map[string]Vehicle
	// unavailable are the unavailable daemons last listed, by IP, to log
	// each change once.
	unavailable map[string]Unavailable
}

// NewVehicles returns a handler that lists vehicles from daemon. tracker
// may be nil, in which case no dataflows are managed, gcs_flow is empty, and no
// vehicle has telemetry.
func NewVehicles(daemon daemonpb.DaemonServiceClient, tracker *Tracker, log zerolog.Logger) *Vehicles {
	return &Vehicles{
		daemon:      daemon,
		tracker:     tracker,
		log:         log,
		known:       map[string]Vehicle{},
		unavailable: map[string]Unavailable{},
	}
}

// Routes returns the vehicle list's route. It reads nothing of h, so a zero
// Vehicles lists it, e.g. for httpapi.Unavailable.
func (h *Vehicles) Routes() []httpapi.Route {
	return []httpapi.Route{
		{Pattern: "GET /api/remote/vehicles", Handler: h.serveVehicles},
	}
}

// serveVehicles serves GET /api/remote/vehicles: the running vehicles, sorted by name, as a JSON array.
// Each vehicle's telemetry is the last the GCS received over its flow; the
// daemon is not asked for it. A vehicle whose telemetry the GCS never
// received is listed as stale, as is a vehicle last listed on a
// remote daemon that is now unavailable, which is still listed, with the
// reason in gcs_flow, until its daemon is no longer listed as unavailable. It
// responds 502 if the daemon can't be listed.
func (h *Vehicles) serveVehicles(w http.ResponseWriter, r *http.Request) {
	snap, err := List(r.Context(), h.daemon)
	if err != nil {
		h.log.Warn().Err(err).Msg("list vehicles")
		httpapi.Error(w, http.StatusBadGateway, err.Error())
		return
	}
	if h.tracker != nil {
		h.tracker.Observe(snap)
	}
	tels := make([]*telemetrypb.Telemetry, len(snap.Vehicles))
	if h.tracker != nil {
		for i, v := range snap.Vehicles {
			tels[i] = h.tracker.Telemetry(v.Name)
		}
	}
	now := time.Now()
	out := make([]VehicleJSON, len(snap.Vehicles))
	for i, v := range snap.Vehicles {
		var status string
		if h.tracker != nil {
			status = h.tracker.Status(v.Name)
		}
		out[i] = ToVehicleJSON(v, tels[i], status, now)
		out[i].Reachable = true
		if h.tracker != nil {
			out[i].Track, out[i].TrackStart = h.tracker.Track(v.Name)
			out[i].Auto = h.tracker.Auto(v.Name)
		}
	}
	for _, s := range h.remember(snap) {
		out = append(out, ToVehicleJSON(s.vehicle, nil,
			"error: daemon "+s.daemon.IP+" unavailable: "+s.daemon.Reason, now))
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	httpapi.JSON(w, http.StatusOK, out)
}

// staleVehicle is a vehicle last listed on a daemon now unavailable.
type staleVehicle struct {
	vehicle Vehicle
	daemon  Unavailable
}

// remember records the vehicles and unavailable daemons of snap, logs each
// change in the unavailable daemons, and returns the vehicles last listed
// that aren't in snap but whose daemon is unavailable. It forgets the other
// vehicles that aren't in snap.
func (h *Vehicles) remember(snap Snapshot) []staleVehicle {
	h.mu.Lock()
	defer h.mu.Unlock()
	unavailable := map[string]Unavailable{}
	for _, u := range snap.Unavailable {
		unavailable[u.IP] = u
		if h.unavailable[u.IP] != u {
			h.log.Warn().Str("ip", u.IP).Str("hostname", u.Hostname).Str("reason", u.Reason).
				Msg("remote daemon unavailable")
		}
	}
	for ip, u := range h.unavailable {
		if _, ok := unavailable[ip]; !ok {
			h.log.Info().Str("ip", ip).Str("hostname", u.Hostname).Msg("remote daemon no longer unavailable")
		}
	}
	h.unavailable = unavailable

	listed := map[string]bool{}
	for _, v := range snap.Vehicles {
		listed[v.Name] = true
		h.known[v.Name] = v
	}
	var stale []staleVehicle
	for name, v := range h.known {
		if listed[name] {
			continue
		}
		if u, ok := unavailable[v.DaemonIP]; ok && v.DaemonIP != "" {
			stale = append(stale, staleVehicle{v, u})
		} else {
			delete(h.known, name)
		}
	}
	return stale
}
