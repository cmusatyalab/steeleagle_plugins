package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	framepb "github.com/cmusatyalab/steeleagle/api/go/steeleagle_protocol/v1/messages/frame"
	daemonpb "github.com/cmusatyalab/steeleagle/api/go/steeleagle_protocol/v1/services/daemon"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/control"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/daemons"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/fleet"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/flows"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/httpapi"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/metrics"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/mission"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/pins"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/presence"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/rtc"
	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/rs/zerolog"
	"google.golang.org/grpc"
	"google.golang.org/protobuf/types/known/timestamppb"
)

func TestServesUIConfig(t *testing.T) {
	hub, err := rtc.NewHub(rtc.Options{}, zerolog.Nop())
	if err != nil {
		t.Fatal(err)
	}
	defer hub.Close()
	server := httptest.NewServer(newHandler(testRoutes(hub, testVehicles(), nil), uiConfig{Mapbox: "pk.test"}, filepath.Join(t.TempDir(), "missing"), zerolog.Nop()))
	defer server.Close()
	resp, err := http.Get(server.URL + "/api/config")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var got map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&got); err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != 200 || got["mapbox"] != "pk.test" {
		t.Errorf("GET /api/config = %d %v, want 200 with the mapbox token", resp.StatusCode, got)
	}
}

func TestParseArgs(t *testing.T) {
	a, err := parseArgs("")
	if err != nil {
		t.Fatal(err)
	}
	if a.HTTPAddr != ":8002" || a.MaxInputSize != 4<<20 || a.ICEServers != nil || a.WebRTCPorts != "" || a.DumpDir != "" || a.PrometheusURL != "http://localhost:9090" {
		t.Errorf("parseArgs(\"\") = %+v, want the defaults of gcs.plugin.toml", a)
	}
	// The daemon passes only the args the config sets
	a, err = parseArgs(`{"http_addr": ":9000", "ice_servers": ["stun:example.com"]}`)
	if err != nil {
		t.Fatal(err)
	}
	if a.HTTPAddr != ":9000" || !slices.Equal(a.ICEServers, []string{"stun:example.com"}) || a.MaxInputSize != 4<<20 {
		t.Errorf("parseArgs() = %+v, want the set args over the defaults", a)
	}
	if a, err = parseArgs(`{"dump_dir": "/tmp/frames"}`); err != nil || a.DumpDir != "/tmp/frames" {
		t.Errorf("parseArgs() = %+v, %v, want the dump directory", a, err)
	}
	for _, invalid := range []string{`{`, `{"max_input_size": 0}`, `{"max_input_size": "big"}`} {
		if _, err := parseArgs(invalid); err == nil {
			t.Errorf("parseArgs(%s) succeeded, want an error", invalid)
		}
	}
}

func TestParsePorts(t *testing.T) {
	if lo, hi, err := parsePorts(""); err != nil || lo != 0 || hi != 0 {
		t.Errorf("parsePorts(\"\") = %d, %d, %v, want any port", lo, hi, err)
	}
	if lo, hi, err := parsePorts("50000-50100"); err != nil || lo != 50000 || hi != 50100 {
		t.Errorf("parsePorts() = %d, %d, %v, want 50000-50100", lo, hi, err)
	}
	for _, invalid := range []string{"50000", "a-b", "0-10", "200-100", "1-70000"} {
		if _, _, err := parsePorts(invalid); err == nil {
			t.Errorf("parsePorts(%q) succeeded, want an error", invalid)
		}
	}
}

var stubVehicles = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
	io.WriteString(w, "stub vehicles")
})

// TestServesPresence ensures that /ws/presence is a websocket rather than
// the web UI's index.html.
func TestServesPresence(t *testing.T) {
	web := t.TempDir()
	os.WriteFile(filepath.Join(web, "index.html"), []byte("index"), 0o644)
	hub, err := rtc.NewHub(rtc.Options{}, zerolog.Nop())
	if err != nil {
		t.Fatal(err)
	}
	defer hub.Close()
	server := httptest.NewServer(newHandler(testRoutes(hub, testVehicles(), nil), uiConfig{}, web, zerolog.Nop()))
	defer server.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(server.URL, "http")+"/ws/presence", nil)
	if err != nil {
		t.Fatalf("dial /ws/presence: %v", err)
	}
	defer conn.CloseNow()
	var msg presence.Message
	if err := wsjson.Read(ctx, conn, &msg); err != nil {
		t.Fatal(err)
	}
	if len(msg.Viewers) != 1 || msg.Viewers[0].ID != msg.You {
		t.Errorf("presence = %+v, want just this viewer", msg)
	}
}

// TestHandler ensures that the web UI's files are served, with its
// index.html for the paths it routes, and that unknown API paths aren't.
func TestHandler(t *testing.T) {
	web := t.TempDir()
	os.WriteFile(filepath.Join(web, "index.html"), []byte("index"), 0o644)
	os.Mkdir(filepath.Join(web, "assets"), 0o755)
	os.WriteFile(filepath.Join(web, "assets", "app.js"), []byte("app"), 0o644)
	hub, err := rtc.NewHub(rtc.Options{}, zerolog.Nop())
	if err != nil {
		t.Fatal(err)
	}
	defer hub.Close()
	server := httptest.NewServer(newHandler(testRoutes(hub, []httpapi.Route{{Pattern: "GET /api/remote/vehicles", Handler: stubVehicles}}, nil), uiConfig{}, web, zerolog.Nop()))
	defer server.Close()

	for path, want := range map[string]string{
		"/":                    "index",
		"/assets/app.js":       "app",
		"/vehicles/drone1":     "index",
		"/assets":              "index",
		"/../../etc/passwd":    "index",
		"/api/streams":         "[]\n",
		"/api/remote/vehicles": "stub vehicles",
	} {
		resp, err := http.Get(server.URL + path)
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if resp.StatusCode != http.StatusOK || string(body) != want {
			t.Errorf("GET %s = %d %q, want %q", path, resp.StatusCode, body, want)
		}
	}
	// Control endpoints are served, and say when there's no daemon
	resp, err := http.Post(server.URL+"/api/command", "application/json", strings.NewReader(`{"land": true, "vehicles": ["a"]}`))
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusServiceUnavailable {
		t.Errorf("POST /api/command = %d, want %d", resp.StatusCode, http.StatusServiceUnavailable)
	}
	resp, err = http.Get(server.URL + "/api/missing")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusNotFound {
		t.Errorf("GET /api/missing = %d, want %d", resp.StatusCode, http.StatusNotFound)
	}
}

// TestHandlerWithoutWeb ensures that the API is still served without a
// built web UI.
func TestHandlerWithoutWeb(t *testing.T) {
	hub, err := rtc.NewHub(rtc.Options{}, zerolog.Nop())
	if err != nil {
		t.Fatal(err)
	}
	defer hub.Close()
	server := httptest.NewServer(newHandler(testRoutes(hub, []httpapi.Route{{Pattern: "GET /api/remote/vehicles", Handler: stubVehicles}}, nil), uiConfig{}, filepath.Join(t.TempDir(), "missing"), zerolog.Nop()))
	defer server.Close()
	resp, err := http.Get(server.URL + "/api/streams")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Errorf("GET /api/streams = %d, want %d", resp.StatusCode, http.StatusOK)
	}
}

// TestHandlerWithoutDaemon ensures that the vehicles route says when the GCS
// has no connection to the daemon.
func TestHandlerWithoutDaemon(t *testing.T) {
	hub, err := rtc.NewHub(rtc.Options{}, zerolog.Nop())
	if err != nil {
		t.Fatal(err)
	}
	defer hub.Close()
	server := httptest.NewServer(newHandler(testRoutes(hub, testVehicles(), nil), uiConfig{}, filepath.Join(t.TempDir(), "missing"), zerolog.Nop()))
	defer server.Close()
	resp, err := http.Get(server.URL + "/api/remote/vehicles")
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusServiceUnavailable || !strings.Contains(string(body), `{"detail":"the GCS has no connection to the daemon"}`) {
		t.Errorf("GET /api/remote/vehicles = %d %q, want 503 and the detail", resp.StatusCode, body)
	}
}

// TestPlanRoutesWithoutDaemon ensures that, without a daemon, the Plan
// page's routes that need it say why, and the others still work.
func TestPlanRoutesWithoutDaemon(t *testing.T) {
	hub, err := rtc.NewHub(rtc.Options{}, zerolog.Nop())
	if err != nil {
		t.Fatal(err)
	}
	defer hub.Close()
	server := httptest.NewServer(newHandler(testRoutes(hub, testVehicles(), nil), uiConfig{}, filepath.Join(t.TempDir(), "missing"), zerolog.Nop()))
	defer server.Close()

	const noDaemon = `{"detail":"the GCS has no connection to the daemon"}` + "\n"
	for _, tc := range []struct {
		method, path, body string
		code               int
		want               string // the whole body, if not empty
	}{
		{"GET", "/api/remote/vehicles", "", http.StatusServiceUnavailable, noDaemon},
		{"POST", "/api/upload", "", http.StatusServiceUnavailable, noDaemon},
		{"POST", "/api/deploy", "{}", http.StatusServiceUnavailable, noDaemon},
		{"GET", "/api/flows/catalog", "", http.StatusServiceUnavailable, noDaemon},
		{"POST", "/api/flows/push", "{}", http.StatusServiceUnavailable, noDaemon},
		{"POST", "/api/flows/from_toml", `{"toml":"x"}`, http.StatusUnprocessableEntity, ""},
		{"GET", "/api/flows/default", "", http.StatusOK, `{"configured":false}` + "\n"},
	} {
		req, err := http.NewRequest(tc.method, server.URL+tc.path, strings.NewReader(tc.body))
		if err != nil {
			t.Fatal(err)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if resp.StatusCode != tc.code || (tc.want != "" && string(body) != tc.want) {
			t.Errorf("%s %s = %d %q, want %d %q", tc.method, tc.path, resp.StatusCode, body, tc.code, tc.want)
		}
	}
}

// testMissions returns the mission service of a GCS with an unavailable
// compiler.
func testMissions() *mission.Service {
	return mission.NewService(unavailableCompiler{errors.New("no go")}, mission.CompilerConfig{}, "", nil, nil, zerolog.Nop())
}

// testPages is every page's routes as run fills them, with test stand-ins
// for the daemon-backed pages, vehicles for the Control page's vehicle
// routes, and no Metrics or AI routes (a test that needs them sets them).
func testPages(hub *rtc.Hub, vehicles []httpapi.Route) pages {
	return pages{
		Video:       hub.Routes(),
		Control:     testControl(),
		Vehicles:    vehicles,
		Pins:        pins.NewStore().Routes(),
		Plan:        testPlan(testMissions()),
		Presence:    presence.New(zerolog.Nop()).Routes(),
		Orchestrate: testDaemons(),
	}
}

// testRoutes is testPages' routes, with metricRoutes as the Metrics page's.
func testRoutes(hub *rtc.Hub, vehicles, metricRoutes []httpapi.Route) []httpapi.Route {
	p := testPages(hub, vehicles)
	p.Metrics = metricRoutes
	return p.routes()
}

// testPlan returns the Plan page's routes for a GCS with no daemon, no
// default flow, and missions as its mission service.
func testPlan(missions *mission.Service) []httpapi.Route {
	return planRoutes(nil, missions, nil, "100.64.0.1", flows.DefaultFlow{}, zerolog.Nop())
}

// testVehicles returns the vehicle list's route for a GCS with no daemon.
func testVehicles() []httpapi.Route {
	return httpapi.Unavailable((&fleet.Vehicles{}).Routes(), errNoDaemon.Error())
}

// TestParseArgsCompiler ensures that the compiler's config is read from the
// plugin args.
func TestParseArgsCompiler(t *testing.T) {
	a, err := parseArgs(`{"compiler":{"timeout_s":60,"imports":[{"path":"x/y"}]}}`)
	if err != nil {
		t.Fatal(err)
	}
	if a.Compiler.TimeoutS != 60 || len(a.Compiler.Imports) != 1 || a.Compiler.Imports[0].Path != "x/y" {
		t.Errorf("Compiler = %+v, want timeout_s 60 and import x/y", a.Compiler)
	}
}

// TestNoDaemonMissionRoutes ensures that uploading and deploying say when the
// GCS has no connection to the daemon.
func TestNoDaemonMissionRoutes(t *testing.T) {
	hub, err := rtc.NewHub(rtc.Options{}, zerolog.Nop())
	if err != nil {
		t.Fatal(err)
	}
	defer hub.Close()
	server := httptest.NewServer(newHandler(testRoutes(hub, testVehicles(), nil), uiConfig{}, filepath.Join(t.TempDir(), "missing"), zerolog.Nop()))
	defer server.Close()
	for _, path := range []string{"/api/upload", "/api/deploy", "/api/flows/push"} {
		resp, err := http.Post(server.URL+path, "application/json", strings.NewReader("{}"))
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if resp.StatusCode != http.StatusServiceUnavailable || !strings.Contains(string(body), "the GCS has no connection to the daemon") {
			t.Errorf("POST %s = %d %q, want 503 and the detail", path, resp.StatusCode, body)
		}
	}
	for _, route := range (&daemons.Handler{}).Routes() {
		req := strings.SplitN(route.Pattern, " ", 2)
		r, _ := http.NewRequest(req[0], server.URL+req[1], strings.NewReader("{}"))
		resp, err := http.DefaultClient.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if resp.StatusCode != http.StatusServiceUnavailable || !strings.Contains(string(body), "the GCS has no connection to the daemon") {
			t.Errorf("%s %s = %d %q, want 503 and the detail", req[0], req[1], resp.StatusCode, body)
		}
	}
}

// TestCompilerRoutesRegistered ensures that the compiler routes are served
// even when the compiler is unavailable, and say why.
func TestCompilerRoutesRegistered(t *testing.T) {
	hub, err := rtc.NewHub(rtc.Options{}, zerolog.Nop())
	if err != nil {
		t.Fatal(err)
	}
	defer hub.Close()
	server := httptest.NewServer(newHandler(testRoutes(hub, testVehicles(), nil), uiConfig{}, filepath.Join(t.TempDir(), "missing"), zerolog.Nop()))
	defer server.Close()
	resp, err := http.Get(server.URL + "/api/schema")
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusServiceUnavailable || !strings.Contains(string(body), "FSM compiler unavailable: no go") {
		t.Errorf("GET /api/schema = %d %q, want 503 and the reason", resp.StatusCode, body)
	}
	for _, path := range []string{"/api/compile", "/api/render_dsl", "/api/parse_dsl", "/api/build"} {
		resp, err := http.Post(server.URL+path, "application/json", strings.NewReader("{}"))
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode == http.StatusNotFound {
			t.Errorf("POST %s = 404, want it registered", path)
		}
	}
}

// TestCatalogRoute503WithoutDaemon ensures that the flow catalog route says
// when the GCS has no connection to the daemon.
func TestCatalogRoute503WithoutDaemon(t *testing.T) {
	hub, err := rtc.NewHub(rtc.Options{}, zerolog.Nop())
	if err != nil {
		t.Fatal(err)
	}
	defer hub.Close()
	server := httptest.NewServer(newHandler(testRoutes(hub, testVehicles(), nil), uiConfig{}, filepath.Join(t.TempDir(), "missing"), zerolog.Nop()))
	defer server.Close()
	resp, err := http.Get(server.URL + "/api/flows/catalog")
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusServiceUnavailable || !strings.Contains(string(body), `{"detail":"the GCS has no connection to the daemon"}`) {
		t.Errorf("GET /api/flows/catalog = %d %q, want 503 and the detail", resp.StatusCode, body)
	}
}

// countingDaemon is a daemon client that counts its ListServices calls.
type countingDaemon struct {
	daemonpb.DaemonServiceClient
	calls int
}

func (d *countingDaemon) ListServices(context.Context, *daemonpb.ListServicesRequest, ...grpc.CallOption) (*daemonpb.ListServicesResponse, error) {
	d.calls++
	return daemonpb.ListServicesResponse_builder{Services: []*daemonpb.Service{
		daemonpb.Service_builder{Name: "100.64.0.1.alpha", Category: daemonpb.ServiceCategory_SERVICE_CATEGORY_VEHICLE, Running: true}.Build(),
		daemonpb.Service_builder{Name: "100.64.0.1.yolo", Category: daemonpb.ServiceCategory_SERVICE_CATEGORY_ENGINE}.Build(),
	}}.Build(), nil
}

// TestDaemonListerListsOnce ensures that the vehicles and the flow catalog
// come from one ListServices call.
func TestDaemonListerListsOnce(t *testing.T) {
	d := &countingDaemon{}
	vs, cat, err := daemonLister(d, "100.64.0.1", "cloudlet033")(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if d.calls != 1 {
		t.Errorf("ListServices called %d times, want 1", d.calls)
	}
	if len(vs) != 1 || vs[0].Name != "100.64.0.1.alpha" {
		t.Errorf("vehicles = %+v", vs)
	}
	if _, ok := cat.Engine("100.64.0.1.yolo"); !ok {
		t.Errorf("catalog = %+v", cat)
	}
}

// testControl returns the control routes of a GCS without a daemon.
func testControl() []httpapi.Route {
	return httpapi.Unavailable((&control.Controller{}).Routes(), errNoDaemon.Error())
}

// configDaemon is a daemon client whose GetConfiguration answers with toml or
// err.
type configDaemon struct {
	daemonpb.DaemonServiceClient
	toml string
	err  error
}

func (d configDaemon) GetConfiguration(context.Context, *daemonpb.GetConfigurationRequest, ...grpc.CallOption) (*daemonpb.GetConfigurationResponse, error) {
	return daemonpb.GetConfigurationResponse_builder{ConfigToml: []byte(d.toml)}.Build(), d.err
}

func TestDaemonHostname(t *testing.T) {
	osHost, _ := os.Hostname()
	tests := []struct {
		name string
		d    configDaemon
		want string
	}{
		{"configured", configDaemon{toml: "[daemon]\nhostname = \"cloudlet033\"\n"}, "cloudlet033"},
		{"default", configDaemon{toml: "[daemon]\nport = 5000\n"}, "eagled"},
		{"rpc fails", configDaemon{err: errors.New("unimplemented")}, osHost},
		{"bad toml", configDaemon{toml: "[daemon"}, osHost},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := daemonHostname(context.Background(), tc.d, zerolog.Nop()); got != tc.want {
				t.Errorf("daemonHostname() = %q, want %q", got, tc.want)
			}
		})
	}
}

func testDaemons() []httpapi.Route {
	return httpapi.Unavailable((&daemons.Handler{}).Routes(), errNoDaemon.Error())
}

func TestServesMetrics(t *testing.T) {
	hub, err := rtc.NewHub(rtc.Options{}, zerolog.Nop())
	if err != nil {
		t.Fatal(err)
	}
	defer hub.Close()
	reg := prometheus.NewRegistry()
	metrics.NewFrameAge(reg).Observe("drone", framepb.EncodedFrame_builder{Timestamp: timestamppb.Now()}.Build(), time.Now())
	server := httptest.NewServer(newHandler(testRoutes(hub, testVehicles(), metrics.Routes(reg, http.NotFound, http.NotFound)), uiConfig{}, filepath.Join(t.TempDir(), "missing"), zerolog.Nop()))
	defer server.Close()

	resp, err := http.Get(server.URL + "/metrics")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK || !strings.Contains(string(body), "gcs_frame_age_seconds") {
		t.Errorf("GET /metrics = %d %q, want 200 with gcs_frame_age_seconds", resp.StatusCode, body)
	}
}

func TestServesNoTargetsWithoutADaemon(t *testing.T) {
	hub, err := rtc.NewHub(rtc.Options{}, zerolog.Nop())
	if err != nil {
		t.Fatal(err)
	}
	defer hub.Close()
	routes := metrics.Routes(prometheus.NewRegistry(), metrics.NewTargetsHandler(noDaemonConfigs{}, zerolog.Nop()), http.NotFound)
	server := httptest.NewServer(newHandler(testRoutes(hub, testVehicles(), routes), uiConfig{}, filepath.Join(t.TempDir(), "missing"), zerolog.Nop()))
	defer server.Close()

	resp, err := http.Get(server.URL + "/api/metrics/targets")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK || strings.TrimSpace(string(body)) != "[]" {
		t.Errorf("GET /api/metrics/targets = %d %q, want 200 []", resp.StatusCode, body)
	}
}

func TestReadKeys(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, mapboxKeyFile), []byte("tok\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv(filesEnv, dir)
	t.Setenv("OPENAI_API_KEY", "set")
	if got := readKeys(zerolog.Nop()); got != (uiConfig{Mapbox: "tok"}) {
		t.Errorf("readKeys = %+v, want Mapbox tok", got)
	}
}

// TestNewDaemonDepsListsOnceForCatalogAndVehicles ensures that the catalog
// and the running vehicles each come from one listing of the daemon.
func TestNewDaemonDepsListsOnceForCatalogAndVehicles(t *testing.T) {
	client := &countingDaemon{}
	d := newDaemonDeps(nil, client, "100.64.0.1", "eagled")
	cat, err := d.catalog(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := cat.Engine("100.64.0.1.yolo"); !ok {
		t.Errorf("catalog = %+v", cat)
	}
	vs, err := d.running(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(vs) != 1 || vs[0].Name != "100.64.0.1.alpha" {
		t.Errorf("vehicles = %+v", vs)
	}
	if client.calls != 2 {
		t.Errorf("ListServices called %d times, want 2 (one per call)", client.calls)
	}
}

// TestPageRoutesWithoutDaemon ensures that, without a daemon, each page's
// builder serves its daemon routes as 503s under the same patterns.
func TestPageRoutesWithoutDaemon(t *testing.T) {
	patterns := func(routes []httpapi.Route) []string {
		var out []string
		for _, r := range routes {
			out = append(out, r.Pattern)
		}
		return out
	}
	unavailable := func(name string, got, want []httpapi.Route) {
		t.Helper()
		if !slices.Equal(patterns(got), patterns(want)) {
			t.Errorf("%s patterns = %v, want %v", name, patterns(got), patterns(want))
		}
		for _, r := range got {
			rec := httptest.NewRecorder()
			r.Handler(rec, httptest.NewRequest("GET", "/", nil))
			if body := rec.Body.String(); rec.Code != http.StatusServiceUnavailable || body != `{"detail":"the GCS has no connection to the daemon"}`+"\n" {
				t.Errorf("%s %s = %d %q, want 503 and the detail", name, r.Pattern, rec.Code, body)
			}
		}
	}
	ctl, vehicles, tracker := controlRoutes(nil, "100.64.0.1.gcs", zerolog.Nop())
	unavailable("control", ctl, (&control.Controller{}).Routes())
	unavailable("vehicles", vehicles, (&fleet.Vehicles{}).Routes())
	if tracker != nil {
		t.Error("tracker without a daemon")
	}
	orchestration, configs := orchestrationRoutes(nil, daemons.Self{}, zerolog.Nop())
	unavailable("orchestration", orchestration, (&daemons.Handler{}).Routes())
	if _, ok := configs.(noDaemonConfigs); !ok {
		t.Errorf("configs = %T, want noDaemonConfigs", configs)
	}
}
