// The plugin's args, which the daemon passes as JSON.

package main

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"

	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/ai/aiconfig"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/mission"
)

// Defaults of the args, matching gcs.plugin.toml. The daemon passes only the
// args set in its config, so any arg left unset is defaulted here; the others
// default to their zero values (no ICE servers, any WebRTC port, and the
// compiler's own defaults).
const (
	defaultHTTPAddr      = ":8002"
	defaultMaxInputSize  = 4 << 20
	defaultPrometheusURL = "http://localhost:9090"
)

// args are the plugin's args.
type args struct {
	HTTPAddr     string   `json:"http_addr"`
	ICEServers   []string `json:"ice_servers"`
	WebRTCPorts  string   `json:"webrtc_ports"`
	MaxInputSize int      `json:"max_input_size"`
	// Compiler configures compiling missions; see mission.CompilerConfig.
	Compiler mission.CompilerConfig `json:"compiler"`
	// DumpDir is where the H.264 frames that arrive are recorded, as they
	// came from Uriel; empty to record none. See package dump.
	DumpDir string `json:"dump_dir"`
	// PrometheusURL is where the Metrics page's numbers are queried.
	PrometheusURL string `json:"prometheus_url"`
	// DefaultFlow is the flow TOML the Flow Builder starts with (absolute or
	// relative to the files directory), names relative to the vehicle;
	// empty for none. DefaultFlowVehicle is the vehicle it is for.
	DefaultFlow        string           `json:"default_flow"`
	DefaultFlowVehicle string           `json:"default_flow_vehicle"`
	AI                 aiconfig.Options `json:"ai"`
}

// parseArgs reads the plugin's args from JSON, defaulting the ones it leaves
// out as gcs.plugin.toml does.
func parseArgs(content string) (args, error) {
	a := args{HTTPAddr: defaultHTTPAddr, MaxInputSize: defaultMaxInputSize, PrometheusURL: defaultPrometheusURL,
		AI: aiconfig.Defaults()}
	if content != "" {
		if err := json.Unmarshal([]byte(content), &a); err != nil {
			return args{}, fmt.Errorf("invalid plugin args: %w", err)
		}
	}
	if a.MaxInputSize <= 0 {
		return args{}, fmt.Errorf("invalid plugin args: max_input_size must be positive, not %d", a.MaxInputSize)
	}
	return a, nil
}

// parsePorts reads a port range "min-max"; empty for any port.
func parsePorts(s string) (uint16, uint16, error) {
	if s == "" {
		return 0, 0, nil
	}
	lo, hi, ok := strings.Cut(s, "-")
	if !ok {
		return 0, 0, fmt.Errorf("invalid port range %q: want min-max", s)
	}
	min, err := strconv.ParseUint(lo, 10, 16)
	if err != nil {
		return 0, 0, fmt.Errorf("invalid port range %q: %w", s, err)
	}
	max, err := strconv.ParseUint(hi, 10, 16)
	if err != nil {
		return 0, 0, fmt.Errorf("invalid port range %q: %w", s, err)
	}
	if min == 0 || min > max {
		return 0, 0, fmt.Errorf("invalid port range %q", s)
	}
	return uint16(min), uint16(max), nil
}
