package pins

import (
	"encoding/json"
	"mime"
	"net/http"
	"time"

	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/httpapi"
)

// maxSettingsBody bounds a settings request's body.
const maxSettingsBody = 1024

// notJSON is the answer to a change sent without a JSON content type.
const notJSON = "content type must be application/json"

// Routes serves the pins and their settings:
//
//   - GET /api/pins: {"settings": Settings, "pins": [Pin...]}
//   - PUT /api/pins/settings: replaces the settings, answering them
//   - POST /api/pins/clear: removes every pin, answering {"cleared": N}
//
// The changes need a JSON content type, which a browser only sends to
// another site after a CORS preflight, so other sites can't make them.
func (s *Store) Routes() []httpapi.Route {
	return []httpapi.Route{
		{Pattern: "GET /api/pins", Handler: s.serveList},
		{Pattern: "PUT /api/pins/settings", Handler: s.serveSettings},
		{Pattern: "POST /api/pins/clear", Handler: s.serveClear},
	}
}

func (s *Store) serveList(w http.ResponseWriter, _ *http.Request) {
	httpapi.JSON(w, http.StatusOK, pinsResponse{Settings: s.Settings(), Pins: s.Snapshot(time.Now())})
}

func (s *Store) serveSettings(w http.ResponseWriter, r *http.Request) {
	if !isJSON(r) {
		httpapi.Error(w, http.StatusUnsupportedMediaType, notJSON)
		return
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxSettingsBody))
	dec.DisallowUnknownFields()
	var settings Settings
	if err := dec.Decode(&settings); err != nil {
		httpapi.Error(w, http.StatusBadRequest, "invalid settings: "+err.Error())
		return
	}
	if err := s.SetSettings(settings); err != nil {
		httpapi.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	httpapi.JSON(w, http.StatusOK, s.Settings())
}

func (s *Store) serveClear(w http.ResponseWriter, r *http.Request) {
	if !isJSON(r) {
		httpapi.Error(w, http.StatusUnsupportedMediaType, notJSON)
		return
	}
	httpapi.JSON(w, http.StatusOK, map[string]int{"cleared": s.Clear()})
}

// pinsResponse is the answer to GET /api/pins.
type pinsResponse struct {
	Settings Settings `json:"settings"`
	Pins     []Pin    `json:"pins"`
}

func isJSON(r *http.Request) bool {
	t, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	return err == nil && t == "application/json"
}
