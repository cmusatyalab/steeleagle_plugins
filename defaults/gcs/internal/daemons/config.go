package daemons

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/BurntSushi/toml"
	daemonpb "github.com/cmusatyalab/steeleagle/api/go/steeleagle_protocol/v1/services/daemon"
	"github.com/cmusatyalab/steeleagle/config"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/ai/aiconfig"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/daemonrpc"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/fleet"
	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/httpapi"
)

// configPayload is a candidate config, as a form or as raw TOML, and the
// daemon it is for.
type configPayload struct {
	IP         string          `json:"ip"`
	ConfigHash string          `json:"config_hash"`
	To         string          `json:"to"`
	Form       json.RawMessage `json:"form"`
	RawTOML    *string         `json:"raw_toml"`
}

// candidate is the config text a payload stands for: the raw TOML exactly as
// given, or the form rendered.
func (p configPayload) candidate() ([]byte, error) {
	if p.RawTOML != nil {
		return []byte(*p.RawTOML), nil
	}
	if len(p.Form) == 0 || string(p.Form) == "null" {
		return nil, errors.New("a form or raw_toml is required")
	}
	f, err := DecodeFormJSON(bytes.NewReader(p.Form))
	if err != nil {
		return nil, fmt.Errorf("invalid form: %w", err)
	}
	raw, err := RenderForm(f)
	if err != nil {
		return nil, errors.New("the form cannot be rendered as TOML; check the argument values")
	}
	return raw, nil
}

// checkResult is what a check finds in a candidate config. Blocking is
// whether Apply refuses it. Missing packages block only on the GCS's own
// daemon, which takes the GCS down with it if its services fail.
type checkResult struct {
	Errors   []string `json:"errors"`
	Warnings []string `json:"warnings"`
	Blocking bool     `json:"blocking"`
}

func hashConfig(raw []byte) string {
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

func (h *Handler) own(ip string) bool { return ip == h.self.IP }

// ReadConfig reads the config of the daemon at ip.
func (h *Handler) ReadConfig(ctx context.Context, ip string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(daemonrpc.Routed(ctx, ip), readTimeout)
	defer cancel()
	resp, err := h.daemon.GetConfiguration(ctx, &daemonpb.GetConfigurationRequest{})
	if err != nil {
		return nil, err
	}
	return resp.GetConfigToml(), nil
}

// serveGetConfig serves GET /api/daemons/config?ip=: {raw_toml, config_hash,
// form, form_error, own, self_service}. When legacy credentials are removed
// from the response, a notice explains how applying the config removes them.
func (h *Handler) serveGetConfig(w http.ResponseWriter, r *http.Request) {
	ip := r.URL.Query().Get("ip")
	if ip == "" {
		httpapi.Error(w, http.StatusBadRequest, "a daemon ip is required")
		return
	}
	raw, err := h.ReadConfig(r.Context(), ip)
	if err != nil {
		h.log.Warn().Err(err).Str("daemon", ip).Msg("get daemon config")
		httpapi.RPCError(w, err, authHint)
		return
	}
	document, issues, err := inspectConfigCredentials(raw)
	if err != nil {
		httpapi.Error(w, http.StatusUnprocessableEntity, "The daemon configuration cannot be displayed because its TOML is invalid. Fix it on the daemon host. "+err.Error())
		return
	}
	out := map[string]any{"config_hash": hashConfig(raw), "own": h.own(ip), "self_service": ""}
	if len(issues) > 0 {
		var sanitized bytes.Buffer
		if err := toml.NewEncoder(&sanitized).Encode(document); err != nil {
			httpapi.Error(w, http.StatusUnprocessableEntity, "Legacy GCS credential fields could not be removed from the displayed configuration. Remove them on the daemon host.")
			return
		}
		raw = sanitized.Bytes()
		out["config_notice"] = "Legacy GCS credential fields were omitted from this view, so the displayed TOML was reformatted and comments were removed. Applying this configuration removes those fields from the daemon. Use API credentials under GCS AI settings."
	}
	out["raw_toml"] = string(raw)
	if h.own(ip) {
		_, out["self_service"] = fleet.SplitName(h.self.Engine)
	}
	if f, err := parseFormDocument(document); err != nil {
		out["form"], out["form_error"] = nil, err.Error()
	} else {
		out["form"] = f
	}
	httpapi.JSON(w, http.StatusOK, out)
}

// serveConvert serves POST /api/daemons/config/convert: {"to": "raw",
// "form"} → {"raw_toml"}; {"to": "form", "raw_toml"} → {"form"}, or 422
// with a TOMLError, or the reason the form can't show it, as the detail.
func (h *Handler) serveConvert(w http.ResponseWriter, r *http.Request) {
	var p configPayload
	if !httpapi.Decode(w, r, httpapi.LargeBody, &p) {
		return
	}
	switch p.To {
	case "raw":
		p.RawTOML = nil
		raw, err := p.candidate()
		if err != nil {
			httpapi.Error(w, http.StatusBadRequest, err.Error())
			return
		}
		if _, ok := convertibleConfig(w, raw); !ok {
			return
		}
		httpapi.JSON(w, http.StatusOK, map[string]string{"raw_toml": string(raw)})
	case "form":
		if p.RawTOML == nil {
			httpapi.Error(w, http.StatusBadRequest, "raw_toml is required")
			return
		}
		document, ok := convertibleConfig(w, []byte(*p.RawTOML))
		if !ok {
			return
		}
		f, err := parseFormDocument(document)
		if err != nil {
			httpapi.Error(w, http.StatusUnprocessableEntity, err.Error())
			return
		}
		httpapi.JSON(w, http.StatusOK, map[string]any{"form": f})
	default:
		httpapi.Error(w, http.StatusBadRequest, `to must be "raw" or "form"`)
	}
}

func convertibleConfig(w http.ResponseWriter, raw []byte) (map[string]any, bool) {
	document, issues, err := inspectConfigCredentials(raw)
	if err != nil {
		httpapi.JSON(w, http.StatusUnprocessableEntity, map[string]any{"detail": err})
		return nil, false
	}
	if len(issues) > 0 {
		httpapi.Error(w, http.StatusUnprocessableEntity, strings.Join(issues, " "))
		return nil, false
	}
	return document, true
}

// check validates raw as the daemon does, and warns of the packages it
// needs that the daemon at ip doesn't have.
func (h *Handler) check(ctx context.Context, ip string, raw []byte) (checkResult, error) {
	res := checkResult{Errors: []string{}, Warnings: []string{}}
	_, issues, err := inspectConfigCredentials(raw)
	if err != nil {
		res.Errors = append(res.Errors, err.Error())
		res.Blocking = h.own(ip)
		return res, nil
	}
	if len(issues) > 0 {
		res.Errors, res.Blocking = issues, true
		return res, nil
	}
	dc, err := config.ParseDaemonConfigFromBytes(raw)
	if err != nil {
		var parseErr toml.ParseError
		if errors.As(err, &parseErr) {
			err = safeTOMLError(err)
		}
		res.Errors = append(res.Errors, err.Error())
	} else {
		res.Errors = append(res.Errors, checkGCSAI(dc)...)
		pkgs, err := h.packages(ctx, ip)
		if err != nil {
			return res, err
		}
		if w := MissingPackages(formOf(dc), pkgs); w != nil {
			res.Warnings = w
		}
	}
	res.Blocking = h.own(ip) && (len(res.Errors) > 0 || len(res.Warnings) > 0)
	return res, nil
}

// checkGCSAI validates AI options before Apply can restart the GCS.
func checkGCSAI(dc *config.DaemonConfig) []string {
	var issues []string
	for _, svc := range dc.Services {
		if svc.Plugin.Plugin != "gcs" || svc.Simulate {
			continue
		}
		if value, ok := svc.Plugin.Args["ai"]; ok {
			raw, err := json.Marshal(value)
			if err == nil {
				_, err = aiconfig.Parse(raw)
			}
			if err != nil {
				issues = append(issues, fmt.Sprintf("%s: %s", svc.Name, err))
			}
		}
	}
	return issues
}

// formOf is the part of a parsed config the package check reads.
func formOf(dc *config.DaemonConfig) Form {
	var f Form
	if dc.Simulator.Package != "" {
		f.Simulator = &SimulatorForm{Package: dc.Simulator.Package}
	}
	for _, s := range dc.Services {
		f.Services = append(f.Services, ServiceForm{Name: s.Name, Type: string(s.Type), Simulate: s.Simulate,
			Plugin: PluginForm{Plugin: s.Plugin.Plugin, Package: s.Plugin.Package}})
	}
	return f
}

// readCandidate reads a check or apply body and its candidate config,
// answering 400 and returning false if it can't.
func readCandidate(w http.ResponseWriter, r *http.Request) (configPayload, []byte, bool) {
	var p configPayload
	if !httpapi.Decode(w, r, httpapi.LargeBody, &p) {
		return p, nil, false
	}
	if p.IP == "" {
		httpapi.Error(w, http.StatusBadRequest, "a daemon ip is required")
		return p, nil, false
	}
	raw, err := p.candidate()
	if err != nil {
		httpapi.Error(w, http.StatusBadRequest, err.Error())
		return p, nil, false
	}
	return p, raw, true
}

// serveCheck serves POST /api/daemons/config/check {"ip", "form" |
// "raw_toml"}: {errors, warnings, blocking}.
func (h *Handler) serveCheck(w http.ResponseWriter, r *http.Request) {
	p, raw, ok := readCandidate(w, r)
	if !ok {
		return
	}
	res, err := h.check(r.Context(), p.IP, raw)
	if err != nil {
		h.log.Warn().Err(err).Str("daemon", p.IP).Msg("check daemon config")
		httpapi.RPCError(w, err, authHint)
		return
	}
	httpapi.JSON(w, http.StatusOK, res)
}

// serveApply serves PUT /api/daemons/config {"ip", "config_hash", "form" |
// "raw_toml"}: {"ok": true} once the daemon has taken the config (it then
// restarts). The config changing since it was read is a 409 conflict (best
// effort: the daemon has no atomic check); a config that fails the check is
// a 422 with its errors, as are its warnings on the GCS's own daemon.
func (h *Handler) serveApply(w http.ResponseWriter, r *http.Request) {
	p, raw, ok := readCandidate(w, r)
	if !ok {
		return
	}
	// Applying runs to the end even if the page goes away
	ctx := context.WithoutCancel(r.Context())
	current, err := h.ReadConfig(ctx, p.IP)
	if err != nil {
		h.log.Warn().Err(err).Str("daemon", p.IP).Msg("re-read daemon config")
		httpapi.RPCError(w, err, authHint)
		return
	}
	if hashConfig(current) != p.ConfigHash {
		httpapi.JSON(w, http.StatusConflict, map[string]any{"conflict": true, "detail": "the config changed since it was loaded"})
		return
	}
	res, err := h.check(ctx, p.IP, raw)
	if err != nil {
		h.log.Warn().Err(err).Str("daemon", p.IP).Msg("check daemon config")
		httpapi.RPCError(w, err, authHint)
		return
	}
	switch {
	case len(res.Errors) > 0:
		httpapi.JSON(w, http.StatusUnprocessableEntity, map[string]any{"detail": "the config is invalid: " + strings.Join(res.Errors, "; "), "errors": res.Errors})
		return
	case res.Blocking:
		httpapi.JSON(w, http.StatusUnprocessableEntity, map[string]any{"detail": "refused on the GCS's own daemon: " + strings.Join(res.Warnings, "; "), "errors": res.Warnings})
		return
	}
	cctx, cancel := context.WithTimeout(daemonrpc.Routed(ctx, p.IP), writeTimeout)
	defer cancel()
	if _, err := h.daemon.Configure(cctx, daemonpb.ConfigureRequest_builder{ConfigToml: string(raw)}.Build()); err != nil {
		h.log.Warn().Err(err).Str("daemon", p.IP).Msg("configure daemon")
		httpapi.RPCError(w, err, authHint)
		return
	}
	h.log.Info().Str("daemon", p.IP).Msg("configured daemon, restarting")
	httpapi.JSON(w, http.StatusOK, map[string]bool{"ok": true})
}
