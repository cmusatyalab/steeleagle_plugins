package aicredentials

import (
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/httpapi"
)

const (
	api     = "/api/ai/credentials"
	maxBody = 32 << 10
)

type providerStatus struct {
	Configured bool   `json:"configured"`
	Source     string `json:"source"`
}

type credentialStatus struct {
	CanManage bool           `json:"can_manage"`
	OpenAI    providerStatus `json:"openai"`
	Anthropic providerStatus `json:"anthropic"`
}

func (s *Store) status(canManage bool) credentialStatus {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return credentialStatus{
		CanManage: canManage,
		OpenAI:    statusOf(s.saved.OpenAI, s.env.OpenAI),
		Anthropic: statusOf(s.saved.Anthropic, s.env.Anthropic),
	}
}

func statusOf(saved, env string) providerStatus {
	switch {
	case saved != "":
		return providerStatus{Configured: true, Source: "saved"}
	case env != "":
		return providerStatus{Configured: true, Source: "environment"}
	default:
		return providerStatus{Source: "missing"}
	}
}

// Routes returns the credential routes: which keys are set, and setting or
// removing a key over a direct, same-origin loopback connection. No answer
// is cached.
func (s *Store) Routes() []httpapi.Route {
	return []httpapi.Route{
		{Pattern: "GET " + api, Handler: noStore(s.serveStatus)},
		{Pattern: "PUT " + api + "/{provider}", Handler: noStore(s.serveUpdate)},
		{Pattern: "DELETE " + api + "/{provider}", Handler: noStore(s.serveUpdate)},
	}
}

// noStore keeps browsers and proxies from caching h's answers.
func noStore(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		h(w, r)
	}
}

func (s *Store) serveStatus(w http.ResponseWriter, r *http.Request) {
	httpapi.JSON(w, http.StatusOK, s.status(s.canManage(r, false)))
}

func (s *Store) serveUpdate(w http.ResponseWriter, r *http.Request) {
	if !s.canManage(r, true) {
		httpapi.Error(w, http.StatusForbidden, "Credential changes require a direct, same-origin loopback connection.")
		return
	}
	provider := r.PathValue("provider")
	if provider != openAI && provider != anthropic {
		httpapi.Error(w, http.StatusNotFound, "Unknown credential provider.")
		return
	}
	key := ""
	if r.Method == http.MethodPut {
		body := struct {
			Key string `json:"key"`
		}{}
		decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBody))
		decoder.DisallowUnknownFields()
		err := decoder.Decode(&body)
		if err == nil {
			err = decoder.Decode(new(json.RawMessage))
			if err == nil {
				err = errors.New("unexpected trailing JSON")
			} else if errors.Is(err, io.EOF) {
				err = nil
			}
		}
		var oversized *http.MaxBytesError
		if errors.As(err, &oversized) {
			httpapi.Error(w, http.StatusRequestEntityTooLarge, "Credential request is too large.")
			return
		}
		key = strings.TrimSpace(body.Key)
		if err != nil || !validKey(key) {
			httpapi.Error(w, http.StatusBadRequest, "Provide a valid key in a JSON object.")
			return
		}
	}
	if err := s.replace(provider, key); err != nil {
		httpapi.Error(w, http.StatusInternalServerError, "The credential could not be saved.")
		return
	}
	httpapi.JSON(w, http.StatusOK, s.status(true))
}

func (s *Store) canManage(r *http.Request, requireOrigin bool) bool {
	if s.path == "" {
		return false
	}
	remote, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil || !net.ParseIP(remote).IsLoopback() {
		return false
	}
	host, err := url.Parse("http://" + r.Host)
	if err != nil || host.Host != r.Host || strings.HasSuffix(r.Host, ":") {
		return false
	}
	if port := host.Port(); port != "" {
		if n, err := strconv.ParseUint(port, 10, 16); err != nil || n == 0 {
			return false
		}
	}
	localhost := strings.EqualFold(host.Hostname(), "localhost") && !strings.HasPrefix(r.Host, "[")
	if !localhost && !net.ParseIP(host.Hostname()).IsLoopback() {
		return false
	}
	for name := range r.Header {
		name = strings.ToLower(name)
		switch name {
		case "forwarded", "via", "x-real-ip", "x-client-ip", "true-client-ip", "cf-connecting-ip", "x-rewrite-url":
			return false
		}
		if strings.HasPrefix(name, "x-forwarded") || strings.HasPrefix(name, "proxy-") ||
			strings.HasPrefix(name, "x-proxy-") || strings.HasPrefix(name, "x-original-") {
			return false
		}
	}
	origins := r.Header.Values("Origin")
	if len(origins) == 0 {
		return !requireOrigin
	}
	scheme := "http://"
	if r.TLS != nil {
		scheme = "https://"
	}
	return len(origins) == 1 && origins[0] == scheme+r.Host
}
