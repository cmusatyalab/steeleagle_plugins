package fleet

import (
	"bytes"
	"encoding/json"
	"math"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	common "github.com/cmusatyalab/steeleagle/api/go/steeleagle_protocol/v1/common"
	telemetrypb "github.com/cmusatyalab/steeleagle/api/go/steeleagle_protocol/v1/messages/telemetry"
	daemonpb "github.com/cmusatyalab/steeleagle/api/go/steeleagle_protocol/v1/services/daemon"
	"github.com/cmusatyalab/steeleagle/config"
	"github.com/rs/zerolog"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/anypb"
	"google.golang.org/protobuf/types/known/timestamppb"
)

// testTelemetry builds telemetry stamped at ts, with relative z and heading.
func testTelemetry(ts time.Time, z, heading float32) *telemetrypb.Telemetry {
	return telemetrypb.Telemetry_builder{
		Timestamp:   timestamppb.New(ts),
		BatteryInfo: telemetrypb.BatteryInfo_builder{Percentage: proto.Uint32(82)}.Build(),
		GpsInfo:     telemetrypb.GpsInfo_builder{Satellites: proto.Uint32(14)}.Build(),
		AlertInfo: telemetrypb.AlertInfo_builder{
			MagnetometerWarning: telemetrypb.AlertInfo_MAGNETOMETER_WARNING_PERTURBATIONS,
		}.Build(),
		PositionInfo: telemetrypb.PositionInfo_builder{
			Home: common.GlobalPosition_builder{Latitude: proto.Float64(40.1), Longitude: proto.Float64(-79.9)}.Build(),
			GlobalPosition: common.GlobalPosition_builder{
				Latitude: proto.Float64(40.2), Longitude: proto.Float64(-79.8),
				Altitude: proto.Float32(312), Heading: proto.Float32(heading),
			}.Build(),
			RelativePosition: common.RelativePosition_builder{Z: proto.Float32(z)}.Build(),
			VelocityBody: common.Velocity_builder{
				XVel: proto.Float32(1), YVel: proto.Float32(2), ZVel: proto.Float32(3), AngularVel: proto.Float32(4),
			}.Build(),
		}.Build(),
	}.Build()
}

func TestToVehicleJSON(t *testing.T) {
	now := time.Now()
	got := ToVehicleJSON(Vehicle{Name: v1, Plugin: "quadcopter"}, testTelemetry(now.Add(-2*time.Second), 31.5, -90), "ok", now)
	if got.Name != v1 || got.Model != "quadcopter" || got.Type != "UAV" || got.Selected || got.GCSFlow != "ok" {
		t.Errorf("identity fields = %+v", got)
	}
	if got.Battery != 82 || got.Sats != 14 || got.Mag != 1 {
		t.Errorf("battery/sats/mag = %d/%d/%d", got.Battery, got.Sats, got.Mag)
	}
	if got.Current != (Location{Lat: 40.2, Long: -79.8, Alt: 31.5}) {
		t.Errorf("current = %+v", got.Current)
	}
	if got.Home == nil || got.Home.Lat != 40.1 || got.Home.Long != -79.9 {
		t.Errorf("home = %+v", got.Home)
	}
	if got.Bearing != 270 {
		t.Errorf("bearing = %v, want 270", got.Bearing)
	}
	if got.Velocity == nil || *got.Velocity != (Velocity{1, 2, 3, 4}) {
		t.Errorf("velocity = %+v", got.Velocity)
	}
	if math.Abs(got.LastUpdated-2) > 0.01 {
		t.Errorf("last_updated = %v, want ~2", got.LastUpdated)
	}
}

func TestToVehicleJSONNegativeAlt(t *testing.T) {
	now := time.Now()
	got := ToVehicleJSON(Vehicle{Name: v1}, testTelemetry(now, -0.3, 0), "", now)
	if got.Current.Alt != 0 {
		t.Errorf("alt = %v, want 0", got.Current.Alt)
	}
}

func TestToVehicleJSONNil(t *testing.T) {
	got := ToVehicleJSON(Vehicle{Name: v1}, nil, "", time.Now())
	if got.LastUpdated != 1e6 || got.Current != (Location{}) || got.Home != nil || got.Velocity != nil ||
		got.Camera != nil || got.Setpoint != nil {
		t.Errorf("got %+v", got)
	}
	b, _ := json.Marshal(got)
	var m map[string]any
	_ = json.Unmarshal(b, &m)
	if _, ok := m["home"]; ok {
		t.Error("home present in JSON")
	}
	if _, ok := m["current"]; !ok {
		t.Error("current missing from JSON")
	}
}

// pose builds a gimbal pose; a nil angle is left unset.
func pose(pitch, yaw *float32) *common.Pose {
	return common.Pose_builder{Pitch: pitch, Yaw: yaw}.Build()
}

// cameraOf is the camera of a vehicle at heading 90 with gimbal g.
func cameraOf(g *telemetrypb.GimbalInfo) *CameraView {
	now := time.Now()
	tel := testTelemetry(now, 40, 90)
	tel.SetGimbalInfo(g)
	return ToVehicleJSON(Vehicle{Name: v1}, tel, "", now).Camera
}

func TestToVehicleJSONCamera(t *testing.T) {
	got := cameraOf(telemetrypb.GimbalInfo_builder{
		PoseNeu:  pose(proto.Float32(-30), proto.Float32(-110)),
		PoseBody: pose(proto.Float32(-10), proto.Float32(5)),
	}.Build())
	if got == nil || *got != (CameraView{Yaw: 250, Pitch: -30}) {
		t.Errorf("camera = %+v, want yaw 250 pitch -30", got)
	}
}

// cameraWith is the camera of a vehicle looking down 30 degrees whose driver
// has cameras.
func cameraWith(cameras ...config.DriverCamera) *CameraView {
	now := time.Now()
	tel := testTelemetry(now, 40, 90)
	tel.SetGimbalInfo(telemetrypb.GimbalInfo_builder{PoseNeu: pose(proto.Float32(-30), proto.Float32(90))}.Build())
	v := Vehicle{Name: v1, Driver: &config.DriverCap{Cameras: cameras}}
	return ToVehicleJSON(v, tel, "", now).Camera
}

func TestToVehicleJSONCameraFOV(t *testing.T) {
	front := config.DriverCamera{Name: "front", Primary: true, HFov: 90, VFov: 60}
	gimbal := config.DriverCamera{Name: "main", Gimbal: true, HFov: 69, VFov: 42}
	other := config.DriverCamera{Name: "down", HFov: 120, VFov: 90}
	if got := cameraWith(other, front, gimbal); got == nil || got.HFov != 69 || got.VFov != 42 {
		t.Errorf("with a gimbal camera: %+v, want its 69x42", got)
	}
	if got := cameraWith(other, front); got == nil || got.HFov != 90 || got.VFov != 60 {
		t.Errorf("with a primary camera: %+v, want its 90x60", got)
	}
	if got := cameraWith(other); got == nil || got.HFov != 120 || got.VFov != 90 {
		t.Errorf("with one camera: %+v, want its 120x90", got)
	}
	if got := cameraWith(); got == nil || got.HFov != 0 || got.VFov != 0 {
		t.Errorf("without cameras: %+v, want no FOV", got)
	}
}

func TestToVehicleJSONCameraBodyFallback(t *testing.T) {
	got := cameraOf(telemetrypb.GimbalInfo_builder{PoseBody: pose(proto.Float32(-45), nil)}.Build())
	if got == nil || *got != (CameraView{Yaw: 90, Pitch: -45}) {
		t.Errorf("camera = %+v, want yaw 90 pitch -45", got)
	}
	got = cameraOf(telemetrypb.GimbalInfo_builder{PoseBody: pose(proto.Float32(-45), proto.Float32(30))}.Build())
	if got == nil || *got != (CameraView{Yaw: 120, Pitch: -45}) {
		t.Errorf("camera = %+v, want yaw 120 pitch -45", got)
	}
}

func TestToVehicleJSONNoCamera(t *testing.T) {
	if got := cameraOf(nil); got != nil {
		t.Errorf("no gimbal: camera = %+v", got)
	}
	if got := cameraOf(telemetrypb.GimbalInfo_builder{}.Build()); got != nil {
		t.Errorf("no pose: camera = %+v", got)
	}
}

// setpointOf is the setpoint of a vehicle at global altitude 312 and
// relative altitude 40 whose telemetry carries setpoint (nil for none).
func setpointOf(t *testing.T, setpoint proto.Message) *Location {
	t.Helper()
	now := time.Now()
	tel := testTelemetry(now, 40, 90)
	if setpoint != nil {
		a, err := anypb.New(setpoint)
		if err != nil {
			t.Fatal(err)
		}
		tel.GetPositionInfo().SetSetpoint(a)
	}
	return ToVehicleJSON(Vehicle{Name: v1}, tel, "", now).Setpoint
}

func TestToVehicleJSONSetpoint(t *testing.T) {
	got := setpointOf(t, common.GlobalPosition_builder{
		Latitude: proto.Float64(40.3), Longitude: proto.Float64(-79.7), Altitude: proto.Float32(330),
	}.Build())
	if got == nil || *got != (Location{Lat: 40.3, Long: -79.7, Alt: 58}) {
		t.Errorf("setpoint = %+v, want 40.3,-79.7 at 58", got)
	}
}

func TestToVehicleJSONSetpointBelowTakeoff(t *testing.T) {
	got := setpointOf(t, common.GlobalPosition_builder{
		Latitude: proto.Float64(40.3), Longitude: proto.Float64(-79.7), Altitude: proto.Float32(250),
	}.Build())
	if got == nil || got.Alt != 0 {
		t.Errorf("setpoint = %+v, want alt 0", got)
	}
}

func TestToVehicleJSONSetpointNoGPSFix(t *testing.T) {
	now := time.Now()
	tel := testTelemetry(now, 40, 90)
	a, err := anypb.New(common.GlobalPosition_builder{
		Latitude: proto.Float64(40.3), Longitude: proto.Float64(-79.7), Altitude: proto.Float32(330),
	}.Build())
	if err != nil {
		t.Fatal(err)
	}
	tel.GetPositionInfo().SetSetpoint(a)
	tel.GetPositionInfo().ClearGlobalPosition()
	if got := ToVehicleJSON(Vehicle{Name: v1}, tel, "", now).Setpoint; got != nil {
		t.Errorf("setpoint without a GPS fix = %+v", got)
	}
}

func TestToVehicleJSONSetpointNotGlobal(t *testing.T) {
	if got := setpointOf(t, common.Velocity_builder{XVel: proto.Float32(2)}.Build()); got != nil {
		t.Errorf("velocity setpoint = %+v", got)
	}
	if got := setpointOf(t, nil); got != nil {
		t.Errorf("no setpoint = %+v", got)
	}
}

// vehiclesFixture is a fake daemon with two vehicles whose telemetry the GCS
// received, and a Vehicles handler for it.
func vehiclesFixture(t *testing.T) (*fakeDaemon, *Tracker, *Vehicles) {
	t.Helper()
	d, f, _ := trackerFixture(t)
	f.ReceivedTelemetry(v1, testTelemetry(time.Now(), 10, 0))
	f.ReceivedTelemetry(v2, testTelemetry(time.Now(), 20, 0))
	return d, f, NewVehicles(daemonpb.NewDaemonServiceClient(d.conn()), f, zerolog.Nop())
}

func getVehicles(t *testing.T, h *Vehicles) (int, []VehicleJSON, string) {
	t.Helper()
	w := httptest.NewRecorder()
	h.serveVehicles(w, httptest.NewRequest(http.MethodGet, "/api/remote/vehicles", nil))
	var out []VehicleJSON
	if w.Code == http.StatusOK {
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			t.Fatalf("body %q: %v", w.Body, err)
		}
	}
	return w.Code, out, w.Body.String()
}

func TestVehiclesEndpoint(t *testing.T) {
	d, f, h := vehiclesFixture(t)
	code, out, _ := getVehicles(t, h)
	f.Wait()
	if code != 200 || len(out) != 2 || out[0].Name != v1 || out[1].Name != v2 {
		t.Fatalf("code %d out %+v", code, out)
	}
	if !out[0].Reachable || !out[1].Reachable {
		t.Errorf("reachable = %v, %v; want both, as the daemon lists them", out[0].Reachable, out[1].Reachable)
	}
	if out[0].Current.Alt != 10 || out[1].Current.Alt != 20 {
		t.Errorf("alts = %v, %v; want each vehicle's own telemetry", out[0].Current.Alt, out[1].Current.Alt)
	}
	if d.telemetryCalls != 0 {
		t.Errorf("GetTelemetry calls = %d, want none", d.telemetryCalls)
	}
}

// TestVehiclesNoTelemetry checks that a vehicle whose telemetry the GCS
// never received is listed as stale, without asking the daemon for it.
func TestVehiclesNoTelemetry(t *testing.T) {
	d, _, _ := trackerFixture(t)
	f := NewTracker(d.conn(), FlowSpec{Engine: gcs}, zerolog.Nop())
	f.ReceivedTelemetry(v1, testTelemetry(time.Now(), 10, 0))
	code, out, _ := getVehicles(t, NewVehicles(daemonpb.NewDaemonServiceClient(d.conn()), f, zerolog.Nop()))
	f.Wait()
	if code != 200 || len(out) != 2 || out[0].LastUpdated > 100 || out[1].LastUpdated < 1e6 {
		t.Fatalf("code %d out %+v", code, out)
	}
	// Still reachable, so it can be held to get its data flowing again
	if !out[1].Reachable {
		t.Errorf("vehicle without telemetry reachable = false, want true")
	}
}

func TestVehiclesListError(t *testing.T) {
	d, _, h := vehiclesFixture(t)
	d.listErr = errNoDriver
	code, _, body := getVehicles(t, h)
	var e map[string]string
	_ = json.Unmarshal([]byte(body), &e)
	if code != http.StatusBadGateway || e["detail"] == "" {
		t.Errorf("code %d body %q", code, body)
	}
}

func TestVehiclesEmpty(t *testing.T) {
	d, _, h := vehiclesFixture(t)
	d.services = []*daemonpb.Service{}
	w := httptest.NewRecorder()
	h.serveVehicles(w, httptest.NewRequest(http.MethodGet, "/", nil))
	if w.Code != 200 || w.Body.String() != "[]\n" {
		t.Errorf("code %d body %q", w.Code, w.Body)
	}
}

func TestVehiclesFlowStatus(t *testing.T) {
	_, f, h := vehiclesFixture(t)
	getVehicles(t, h)
	f.Wait()
	_, out, _ := getVehicles(t, h)
	f.Wait()
	if len(out) != 2 || out[0].GCSFlow != "ok" {
		t.Errorf("out %+v", out)
	}
}

// unavailable lists the fixture's daemon as unavailable, with its vehicles
// gone.
func unavailable(d *fakeDaemon) {
	d.services = []*daemonpb.Service{}
	d.remotes = []*daemonpb.Daemon{
		daemonpb.Daemon_builder{Ip: "100.64.1.5", Hostname: "swap03", Error: "connection refused"}.Build(),
	}
}

func TestVehiclesDaemonUnavailable(t *testing.T) {
	d, f, h := vehiclesFixture(t)
	getVehicles(t, h)
	f.Wait()
	unavailable(d)
	code, out, _ := getVehicles(t, h)
	f.Wait()
	if code != 200 || len(out) != 2 || out[0].Name != v1 || out[1].Name != v2 {
		t.Fatalf("code %d out %+v, want both vehicles still listed", code, out)
	}
	want := VehicleJSON{
		Name: v1, Model: "quadcopter", Type: "UAV", LastUpdated: staleSeconds,
		GCSFlow: "error: daemon 100.64.1.5 unavailable: connection refused",
	}
	if !reflect.DeepEqual(out[0], want) {
		t.Errorf("vehicle = %+v, want %+v", out[0], want)
	}

	// Still unavailable: still listed
	_, out, _ = getVehicles(t, h)
	if len(out) != 2 {
		t.Errorf("out %+v, want both vehicles still listed", out)
	}

	// The daemon is gone entirely: its vehicles are dropped
	d.remotes = nil
	_, out, _ = getVehicles(t, h)
	if len(out) != 0 {
		t.Errorf("out %+v, want no vehicles", out)
	}
	// and not remembered if it becomes unavailable again
	unavailable(d)
	_, out, _ = getVehicles(t, h)
	if len(out) != 0 {
		t.Errorf("out %+v, want no vehicles", out)
	}
}

func TestVehiclesDaemonBackWithoutVehicle(t *testing.T) {
	d, f, h := vehiclesFixture(t)
	getVehicles(t, h)
	f.Wait()
	unavailable(d)
	getVehicles(t, h)
	// The daemon is back, running only v1: v2 is dropped
	d.remotes = nil
	d.services = []*daemonpb.Service{
		service(v1, daemonpb.ServiceCategory_SERVICE_CATEGORY_VEHICLE, "quadcopter", driverConfig, true),
	}
	_, out, _ := getVehicles(t, h)
	f.Wait()
	if len(out) != 1 || out[0].Name != v1 || out[0].LastUpdated > 100 {
		t.Errorf("out %+v, want only a live %s", out, v1)
	}
}

func TestVehiclesLogsUnavailableOnce(t *testing.T) {
	d, f, _ := vehiclesFixture(t)
	var buf syncBuffer
	h := NewVehicles(daemonpb.NewDaemonServiceClient(d.conn()), f, zerolog.New(&buf))
	unavailable(d)
	for range 3 {
		getVehicles(t, h)
	}
	f.Wait()
	logs := buf.String()
	if n := strings.Count(logs, "connection refused"); n != 1 {
		t.Errorf("logged the unavailable daemon %d times, want once:\n%s", n, logs)
	}
	if !strings.Contains(logs, "100.64.1.5") || !strings.Contains(logs, "swap03") {
		t.Errorf("log %q lacks the daemon's IP and hostname", logs)
	}
	// A new reason is logged again
	d.remotes[0].SetError("timed out")
	getVehicles(t, h)
	if n := strings.Count(buf.String(), "timed out"); n != 1 {
		t.Errorf("logged the new reason %d times, want once:\n%s", n, buf.String())
	}
}

// syncBuffer is a bytes.Buffer safe for concurrent use.
type syncBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *syncBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *syncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

// TestVehiclesAuto checks that a vehicle is listed as auto from when its
// mission starts until it is stopped.
func TestVehiclesAuto(t *testing.T) {
	_, f, h := vehiclesFixture(t)
	f.SetAuto([]string{v1}, true)
	_, out, _ := getVehicles(t, h)
	f.Wait()
	if !out[0].Auto || out[1].Auto {
		t.Fatalf("auto = %v, %v; want only %s", out[0].Auto, out[1].Auto, v1)
	}
	f.SetAuto([]string{v1}, false)
	_, out, _ = getVehicles(t, h)
	f.Wait()
	if out[0].Auto {
		t.Fatal("still auto after the mission stopped")
	}
}

func TestToVehicleJSONModeMotionAlerts(t *testing.T) {
	tel := testTelemetry(time.Now(), 10, 0)
	tel.SetMode(telemetrypb.Mode_MODE_RETURN_TO_HOME)
	tel.SetMotionStatus(telemetrypb.MotionStatus_MOTION_STATUS_IN_TRANSIT)
	tel.SetAlertInfo(telemetrypb.AlertInfo_builder{
		BatteryWarning:      telemetrypb.AlertInfo_BATTERY_WARNING_CRITICAL,
		GpsWarning:          telemetrypb.AlertInfo_GPS_WARNING_NO_FIX,
		MagnetometerWarning: telemetrypb.AlertInfo_MAGNETOMETER_WARNING_PERTURBATIONS,
		ConnectionWarning:   telemetrypb.AlertInfo_CONNECTION_WARNING_WEAK_CONNECTION,
		CompassWarning:      telemetrypb.AlertInfo_COMPASS_WARNING_WEAK_LOCK,
	}.Build())
	got := ToVehicleJSON(Vehicle{Name: v1}, tel, "ok", time.Now())
	if got.Mode != "RETURN_TO_HOME" || got.Motion != "IN_TRANSIT" {
		t.Errorf("mode, motion = %q, %q", got.Mode, got.Motion)
	}
	want := Alerts{Battery: "CRITICAL", GPS: "NO_FIX", Magnetometer: "PERTURBATIONS", Connection: "WEAK_CONNECTION", Compass: "WEAK_LOCK"}
	if got.Alerts != want {
		t.Errorf("alerts = %+v, want %+v", got.Alerts, want)
	}
	quiet := testTelemetry(time.Now(), 10, 0)
	quiet.ClearAlertInfo()
	b, _ := json.Marshal(ToVehicleJSON(Vehicle{Name: v1}, quiet, "ok", time.Now()))
	if !strings.Contains(string(b), `"alerts":{}`) || !strings.Contains(string(b), `"mode":""`) {
		t.Errorf("unset mode and alerts JSON = %s", b)
	}
}

// TestVehiclesRoutes checks the vehicle list's route; a zero Vehicles lists
// it, for answering it with 503 when the GCS has no daemon.
func TestVehiclesRoutes(t *testing.T) {
	var got []string
	for _, r := range (&Vehicles{}).Routes() {
		got = append(got, r.Pattern)
	}
	if want := []string{"GET /api/remote/vehicles"}; !reflect.DeepEqual(got, want) {
		t.Errorf("Routes() = %v, want %v", got, want)
	}
}

func TestCameraNames(t *testing.T) {
	if got := (Vehicle{}).CameraNames(); got == nil || len(got) != 0 {
		t.Errorf("no driver: CameraNames() = %#v, want an empty, non-nil slice", got)
	}
	v := Vehicle{Driver: &config.DriverCap{Cameras: []config.DriverCamera{{Name: "front"}, {Name: "down"}}}}
	if got, want := v.CameraNames(), []string{"front", "down"}; !reflect.DeepEqual(got, want) {
		t.Errorf("CameraNames() = %v, want %v", got, want)
	}
}
