// Package ai is the GCS's AI features: the Plan page's AI Assistant (chat),
// Inferred Mission, and their settings and keys, behind one hook, New.
//
// Its packages:
//   - aiconfig: the non-secret AI settings, from the GCS plugin's args;
//   - aicredentials: the AI providers' keys, kept out of configs;
//   - nl2dsl: the model providers, and drafting missions from text;
//   - chat: the AI Assistant's routes;
//   - inferredmission: inferring missions from videos and live cameras.
package ai

import (
	"context"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/ai/aiconfig"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/ai/aicredentials"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/ai/chat"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/ai/inferredmission"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/ai/nl2dsl"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/feed"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/fleet"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/flows"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/httpapi"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/mission"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/rtc"
	"github.com/rs/zerolog"
)

// unavailable is what Inferred Mission's routes answer when it couldn't
// start.
const unavailable = "Inferred Mission is unavailable. Check the GCS data directory and settings."

// Deps is what the AI features use of the rest of the GCS.
type Deps struct {
	// Engine is the GCS's engine; the saved keys are named after it.
	Engine string
	// GCSIP is the IP of the GCS's daemon.
	GCSIP string
	// Missions compiles and checks the missions the AI drafts.
	Missions *mission.Service
	// Streams lists the streams the GCS receives; live runs may observe
	// the cameras among them. Required.
	Streams func() []rtc.StreamInfo
	// Results subscribes to an engine's results (see feed.Subscriber).
	Results func(ctx context.Context, name string, handle func(feed.Result))
	// Catalog, FlowOf and Sender reach the daemon: all three are set with
	// one, and all nil without. FlowOf returns the flow a vehicle runs, and
	// Sender sends missions to vehicles.
	Catalog mission.CatalogFunc
	FlowOf  func(ctx context.Context, vehicle string) ([]byte, error)
	Sender  *mission.Sender
	// PlanningFlow is the flow inferred missions plan with, for a vehicle;
	// nil for none.
	PlanningFlow func(ctx context.Context, vehicle string) (flows.Template, bool, error)
	Log          zerolog.Logger
}

// Features is the AI features of a running GCS.
type Features struct {
	credentials *aicredentials.Store
	chat        *chat.Handler
	inference   *inferredmission.Service
	streams     func() []rtc.StreamInfo
}

// New starts the AI features with the settings opts. If Inferred Mission
// can't start, New warns and the rest still works.
func New(ctx context.Context, opts aiconfig.Options, d Deps) *Features {
	log := d.Log
	credentials, err := openAICredentials(d.Engine)
	if err != nil {
		log.Warn().Err(err).Msg("saved AI credentials unavailable; using process environment")
		credentials, _ = aicredentials.Open("")
	}
	provider, vision := Providers(opts, credentials.Key)
	generator := nl2dsl.Generator{Model: provider, Compiler: d.Missions}
	chatAPI := chat.New(provider, generator, func() chat.Credentials {
		return chat.Credentials{OpenAI: credentials.Key("openai") != "", Anthropic: credentials.Key("anthropic") != ""}
	})
	dataDir := defaultString(os.Getenv("STEELEAGLE_INFERRED_MISSION_DATA"), opts.DataDir)
	var configErr error
	if dataDir == "" {
		var root string
		root, configErr = os.UserConfigDir()
		if configErr == nil {
			dataDir = filepath.Join(root, "steeleagle", "gcs", "inferred-mission")
		}
	}
	var inference *inferredmission.Service
	if configErr == nil {
		inference, configErr = inferredmission.New(ctx, dataDir, opts.InferredMission, vision, provider, generator, log)
	}
	if configErr != nil {
		log.Warn().Err(configErr).Msg("inferred mission unavailable")
	}
	if inference != nil {
		WireInference(inference, d)
		if d.PlanningFlow != nil {
			inference.SetPlanningFlow(d.PlanningFlow)
		}
	}
	return &Features{credentials: credentials, chat: chatAPI, inference: inference, streams: d.Streams}
}

// Routes returns the AI features' routes: the keys, the AI Assistant, and
// Inferred Mission, whose routes answer 503 if it couldn't start.
func (f *Features) Routes() []httpapi.Route {
	inference := httpapi.Unavailable((&inferredmission.Service{}).Routes(nil), unavailable)
	if f.inference != nil {
		inference = f.inference.Routes(f.sources)
	}
	var routes []httpapi.Route
	routes = append(routes, f.credentials.Routes()...)
	routes = append(routes, f.chat.Routes()...)
	return append(routes, inference...)
}

// sources are the cameras live runs may observe: those that sent a frame in
// the last 30 seconds.
func (f *Features) sources() []inferredmission.Source {
	var sources []inferredmission.Source
	for _, stream := range f.streams() {
		if stream.Kind == "video" && time.Since(stream.LastSeen) < 30*time.Second {
			sources = append(sources, inferredmission.Source{Producer: stream.Producer, Vehicle: stream.Vehicle})
		}
	}
	return sources
}

// Inference returns Inferred Mission, nil if it couldn't start.
func (f *Features) Inference() *inferredmission.Service {
	return f.inference
}

// Close stops Inferred Mission.
func (f *Features) Close() {
	if f.inference != nil {
		f.inference.Close()
	}
}

// Providers returns the chat and vision model providers of the AI settings
// opts, which read their keys with key.
func Providers(args aiconfig.Options, key func(provider string) string) (chatProvider, visionProvider nl2dsl.Provider) {
	openAIBase := os.Getenv("OPENAI_BASE_URL")
	provider := strings.ToLower(defaultString(args.ChatProvider, "openai"))
	model := defaultString(args.ChatModel, "gpt-6.1-sol")
	chatProvider = nl2dsl.Provider{Name: provider, ModelID: model, BaseURL: openAIBase,
		LookupKey: func() string { return key(provider) },
		Reasoning: reasoning(model, args.ChatReasoning), Temperature: args.ChatTemperature}
	if provider == "anthropic" {
		chatProvider.ModelID = defaultString(args.ChatModel, "claude-sonnet-4-20250514")
		chatProvider.BaseURL, chatProvider.Reasoning = os.Getenv("ANTHROPIC_BASE_URL"), ""
	}
	visionModel := defaultString(args.VisionModel, "gpt-6.1-sol")
	visionProvider = nl2dsl.Provider{Name: "openai", ModelID: visionModel,
		LookupKey: func() string { return key("openai") },
		BaseURL:   defaultString(os.Getenv("STEELEAGLE_VISION_BASE_URL"), openAIBase), Reasoning: reasoning(visionModel, args.VisionReasoning), Temperature: args.VisionTemperature}
	return chatProvider, visionProvider
}

func reasoning(model, configured string) string {
	if configured == "" && strings.HasPrefix(model, "gpt-6.1-sol") {
		return "medium"
	}
	return configured
}

func defaultString(value, fallback string) string {
	if value == "" {
		return fallback
	}
	return value
}

func openAICredentials(engine string) (*aicredentials.Store, error) {
	root, err := os.UserConfigDir()
	if err != nil {
		return nil, err
	}
	// The service name is stable if the daemon moves to another IP address.
	_, service := fleet.SplitName(engine)
	path := filepath.Join(root, "steeleagle", "gcs", "credentials", url.PathEscape(service)+".json")
	return aicredentials.Open(path)
}
