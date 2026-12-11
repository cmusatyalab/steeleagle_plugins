package rtc

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/httpapi"
)

// serveRoutes serves hub's routes, mounted as the GCS mounts them.
func serveRoutes(t *testing.T, hub *Hub) *httptest.Server {
	t.Helper()
	mux := http.NewServeMux()
	httpapi.Mount(mux, hub.Routes())
	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)
	return server
}

// detail returns a JSON error answer's {"detail"}, failing on anything else.
func detail(t *testing.T, resp *http.Response) string {
	t.Helper()
	if got := resp.Header.Get("Content-Type"); got != "application/json" {
		t.Fatalf("error answered as %q, want application/json", got)
	}
	var body struct {
		Detail string `json:"detail"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	return body.Detail
}

func TestRoutes(t *testing.T) {
	var patterns []string
	for _, r := range newTestHub(t).Routes() {
		patterns = append(patterns, r.Pattern)
	}
	want := []string{"POST /api/webrtc/offer", "GET /api/streams"}
	if !slices.Equal(patterns, want) {
		t.Fatalf("patterns %v, want %v", patterns, want)
	}
}

func TestOfferErrorsAreJSON(t *testing.T) {
	hub := newTestHub(t)
	server := serveRoutes(t, hub)

	resp, err := http.Post(server.URL+"/api/webrtc/offer", "application/json", strings.NewReader("not json"))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if got := detail(t, resp); resp.StatusCode != http.StatusBadRequest || !strings.HasPrefix(got, "invalid offer: ") {
		t.Errorf("bad offer: got %d %q, want 400 \"invalid offer: …\"", resp.StatusCode, got)
	}

	_, sdp := newBrowser(t, 0)
	hub.Close()
	body, _ := json.Marshal(Offer{SDP: sdp})
	resp, err = http.Post(server.URL+"/api/webrtc/offer", "application/json", bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if got := detail(t, resp); resp.StatusCode != http.StatusServiceUnavailable || got != ErrClosed.Error() {
		t.Errorf("closed hub: got %d %q, want 503 %q", resp.StatusCode, got, ErrClosed.Error())
	}
}

func TestStreamsRouteListsNoneAsEmpty(t *testing.T) {
	server := serveRoutes(t, newTestHub(t))
	resp, err := http.Get(server.URL + "/api/streams")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var buf bytes.Buffer
	_, _ = buf.ReadFrom(resp.Body)
	if resp.StatusCode != http.StatusOK || buf.String() != "[]\n" {
		t.Fatalf("got %d %q, want 200 \"[]\\n\"", resp.StatusCode, buf.String())
	}
}
