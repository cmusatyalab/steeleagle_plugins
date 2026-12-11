package ai

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/cmusatyalab/steeleagle/config"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/ai/aiconfig"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/ai/inferredmission"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/ai/nl2dsl"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/flows"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/httpapi"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/mission"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/rtc"
	"github.com/rs/zerolog"
)

func TestLiveDetectorUsesSelectedSourceAndActiveFlow(t *testing.T) {
	const gcs, vehicle, producer = "10.0.0.1", "10.0.0.2.drone", "10.0.0.2.drone.front"
	const result = "steeleagle_protocol/v1/messages/result/DetectionResult"
	detection, classification := "detection", "classification"
	cat := flows.Catalog{Daemons: []flows.Daemon{
		{IP: gcs, Local: true, Engines: []flows.Engine{
			{Name: gcs + ".objects", Typed: true, Category: &detection, Result: result},
			{Name: gcs + ".other", Typed: true, Category: &detection, Result: result},
			{Name: gcs + ".tiles", Typed: true, Category: &classification, Result: result},
		}},
		{IP: "10.0.0.2", Engines: []flows.Engine{
			{Name: "10.0.0.2.remote", Typed: true, Category: &detection, Result: result},
		}},
	}}
	flow := &config.FlowConfig{
		Producers: []config.Producer{{Name: "vehicle.front"}, {Name: "vehicle.rear"}},
		Edges: []config.Edge{
			{From: "vehicle.front", To: "local.decoder"},
			{From: "local.decoder", To: "remote.objects"},
			{From: "local.decoder", To: "remote.tiles"},
			{From: "local.decoder", To: "local.remote"},
			{From: "vehicle.rear", To: "remote.other"},
		},
	}
	if got := liveDetector(cat, flow, gcs, vehicle, producer); got != gcs+".objects" {
		t.Fatalf("detector for %s = %q", producer, got)
	}
	oldFlow := &config.FlowConfig{
		Producers: []config.Producer{{Name: "front"}},
		Edges:     []config.Edge{{From: "front", To: gcs + ".objects"}},
	}
	if got := liveDetector(cat, oldFlow, gcs, vehicle, producer); got != gcs+".objects" {
		t.Fatalf("detector for legacy flow = %q", got)
	}
	flow.Edges = append(flow.Edges, config.Edge{From: "vehicle.front", To: "remote.other"})
	if got := liveDetector(cat, flow, gcs, vehicle, producer); got != "" {
		t.Fatalf("ambiguous detector must not be chosen, got %q", got)
	}
}

func TestAIProvidersUseStoredKeyChanges(t *testing.T) {
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	t.Setenv("OPENAI_API_KEY", "")
	t.Setenv("ANTHROPIC_API_KEY", "")
	store, err := openAICredentials("127.0.0.1.gcs")
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	httpapi.Mount(mux, store.Routes())
	chat, vision := Providers(aiconfig.Defaults(), store.Key)
	if chat.Configured() || vision.Configured() {
		t.Fatal("providers started with a key despite an empty store and environment")
	}

	seen := make(chan string, 4)
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen <- r.Header.Get("Authorization")
		_, _ = w.Write([]byte(`{"output":[{"type":"output_text","text":"fixture"}]}`))
	}))
	defer model.Close()
	chat.BaseURL, vision.BaseURL = model.URL, model.URL

	change := func(method, payload string) {
		t.Helper()
		req := httptest.NewRequest(method, "http://localhost:8002/api/ai/credentials/openai", strings.NewReader(payload))
		req.RemoteAddr = "127.0.0.1:1234"
		req.Header.Set("Origin", "http://localhost:8002")
		if payload != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		res := httptest.NewRecorder()
		mux.ServeHTTP(res, req)
		if res.Code != http.StatusOK {
			t.Fatalf("%s credential returned %d: %s", method, res.Code, res.Body)
		}
	}

	for _, key := range []string{"first-fixture-key", "replacement-fixture-key"} {
		change(http.MethodPut, `{"key":"`+key+`"}`)
		for _, provider := range []nl2dsl.Provider{chat, vision} {
			if _, err := provider.Complete(context.Background(), nl2dsl.Request{}); err != nil {
				t.Fatal(err)
			}
			if got := <-seen; got != "Bearer "+key {
				t.Fatal("provider request did not use the current credential")
			}
		}
	}
	sameService, err := openAICredentials("127.0.0.2.gcs")
	if err != nil || sameService.Key("openai") != "replacement-fixture-key" {
		t.Fatalf("credential did not survive reopen under the same service name: %v", err)
	}
	otherService, err := openAICredentials("127.0.0.2.another-gcs")
	if err != nil || otherService.Key("openai") != "" {
		t.Fatalf("a different GCS service inherited the saved key: %v", err)
	}
	change(http.MethodDelete, "")
	if chat.Configured() || vision.Configured() {
		t.Fatal("providers still report a key after it was cleared")
	}
}

func TestDetectorOptionsAreTheVehiclesAndTheGCSsDetectors(t *testing.T) {
	detection, classification := "detection", "classification"
	result := "steeleagle_protocol/v1/messages/result/DetectionResult"
	cat := flows.Catalog{Daemons: []flows.Daemon{
		{IP: "10.0.0.1", Local: true, Engines: []flows.Engine{
			{Name: "10.0.0.1.detection", Typed: true, Category: &detection, Result: result},
			{Name: "10.0.0.1.tiles", Typed: true, Category: &classification, Result: result},
		}},
		{IP: "10.0.0.2", Engines: []flows.Engine{{Name: "10.0.0.2.box_rerank", Typed: true, Category: &detection, Result: result}}},
		{IP: "10.0.0.3", Engines: []flows.Engine{{Name: "10.0.0.3.other", Typed: true, Category: &detection, Result: result}}},
	}}
	got := detectorOptions(cat, "10.0.0.1", "10.0.0.2.drone")
	want := []inferredmission.DetectorOption{
		{Name: "local.box_rerank", Engine: "10.0.0.2.box_rerank"},
		{Name: "remote.detection", Engine: "10.0.0.1.detection", Evidence: true},
	}
	if !slices.Equal(got, want) {
		t.Fatalf("got %+v, want %+v", got, want)
	}
	// A vehicle on the GCS's daemon names its engines local
	if got := detectorOptions(cat, "10.0.0.1", "10.0.0.1.sim"); len(got) != 1 || got[0].Name != "local.detection" || !got[0].Evidence {
		t.Fatalf("got %+v", got)
	}
}

// failingCompiler is a mission compiler that fails every call.
type failingCompiler struct{}

func (failingCompiler) Registry(context.Context, []byte) (map[string]any, error) {
	return nil, errors.New("no compiler")
}

func (failingCompiler) Build(context.Context, mission.BuildRequest) ([]byte, error) {
	return nil, errors.New("no compiler")
}

// TestRoutesWhenInferenceUnavailable ensures that when Inferred Mission
// can't start, each of its routes says so, and the chat is still served.
func TestRoutesWhenInferenceUnavailable(t *testing.T) {
	isolateConfig(t)
	t.Setenv("STEELEAGLE_INFERRED_MISSION_DATA", "")
	file := filepath.Join(t.TempDir(), "file")
	if err := os.WriteFile(file, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	opts := aiconfig.Defaults()
	opts.DataDir = filepath.Join(file, "x")
	missions := mission.NewService(failingCompiler{}, mission.CompilerConfig{}, "", nil, nil, zerolog.Nop())
	f := New(t.Context(), opts, Deps{Engine: "100.64.0.1.gcs", Missions: missions,
		Streams: func() []rtc.StreamInfo { return nil }, Log: zerolog.Nop()})
	defer f.Close()
	if f.Inference() != nil {
		t.Fatal("Inferred Mission started in a data directory under a file")
	}
	mux := http.NewServeMux()
	httpapi.Mount(mux, f.Routes())
	const want = `{"detail":"Inferred Mission is unavailable. Check the GCS data directory and settings."}` + "\n"
	for _, r := range (&inferredmission.Service{}).Routes(nil) {
		method, path, _ := strings.Cut(r.Pattern, " ")
		for _, param := range []string{"{session}", "{section}", "{frame}", "{file}", "{asset}"} {
			path = strings.ReplaceAll(path, param, "x")
		}
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(method, path, nil))
		if body, _ := io.ReadAll(rec.Body); rec.Code != http.StatusServiceUnavailable || string(body) != want {
			t.Errorf("%s = %d %q, want 503 and the detail", r.Pattern, rec.Code, body)
		}
	}
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/chat/status", nil))
	if rec.Code != http.StatusOK {
		t.Errorf("GET /api/chat/status = %d, want 200", rec.Code)
	}
}

// TestWireInferenceWithoutDaemonSetsNothing ensures that without a daemon
// Inferred Mission is given no detector catalog, and with one it is.
func TestWireInferenceWithoutDaemonSetsNothing(t *testing.T) {
	isolateConfig(t)
	t.Setenv("STEELEAGLE_INFERRED_MISSION_DATA", "")
	missions := mission.NewService(failingCompiler{}, mission.CompilerConfig{}, "", nil, nil, zerolog.Nop())
	detectors := func(d Deps) (int, string) {
		t.Helper()
		opts := aiconfig.Defaults()
		opts.DataDir = t.TempDir()
		d.Engine, d.Missions, d.Log = "100.64.0.1.gcs", missions, zerolog.Nop()
		d.Streams = func() []rtc.StreamInfo { return nil }
		f := New(t.Context(), opts, d)
		defer f.Close()
		if f.Inference() == nil {
			t.Fatal("Inferred Mission didn't start")
		}
		mux := http.NewServeMux()
		httpapi.Mount(mux, f.Routes())
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/inferred-mission/detectors?vehicle=100.64.0.2.drone", nil))
		return rec.Code, rec.Body.String()
	}
	if code, body := detectors(Deps{}); code != http.StatusOK || body != "[]\n" {
		t.Errorf("without a daemon: %d %q, want 200 []", code, body)
	}
	failing := func(context.Context) (flows.Catalog, error) { return flows.Catalog{}, errors.New("daemon down") }
	if code, _ := detectors(Deps{Catalog: failing}); code != http.StatusServiceUnavailable {
		t.Errorf("with a daemon whose catalog fails: %d, want 503", code)
	}
}

// isolateConfig points the user config dir, where New keeps the saved AI
// keys, at a temporary directory, so a test neither reads nor writes the
// developer's own.
func isolateConfig(t *testing.T) {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("XDG_CONFIG_HOME", dir)
	t.Setenv("HOME", dir)
}
