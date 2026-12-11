package rtc

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/httpapi"
)

const (
	// maxOfferSize is the largest offer a browser may send.
	maxOfferSize = 1 << 20
	// gatherTimeout is how long an answer waits for its ICE candidates.
	gatherTimeout = 10 * time.Second
)

// Routes serves browsers' video connections:
//
//   - POST /api/webrtc/offer: an [Offer], answered with an [Answer]
//   - GET /api/streams: the producers the hub has received from, as
//     [StreamInfo]s
func (h *Hub) Routes() []httpapi.Route {
	return []httpapi.Route{
		{Pattern: "POST /api/webrtc/offer", Handler: h.ServeOffer},
		{Pattern: "GET /api/streams", Handler: h.ServeStreams},
	}
}

// ServeOffer answers an [Offer] that is POSTed as JSON with an [Answer].
func (h *Hub) ServeOffer(w http.ResponseWriter, r *http.Request) {
	var offer Offer
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxOfferSize)).Decode(&offer); err != nil {
		httpapi.Error(w, http.StatusBadRequest, "invalid offer: "+err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), gatherTimeout)
	defer cancel()
	answer, err := h.Connect(ctx, offer)
	switch {
	case errors.Is(err, ErrClosed):
		httpapi.Error(w, http.StatusServiceUnavailable, err.Error())
		return
	case err != nil:
		httpapi.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	httpapi.JSON(w, http.StatusOK, answer)
}

// ServeStreams lists the producers the hub has received from as JSON
// [StreamInfo]s.
func (h *Hub) ServeStreams(w http.ResponseWriter, r *http.Request) {
	streams := h.Streams()
	if streams == nil {
		streams = []StreamInfo{}
	}
	httpapi.JSON(w, http.StatusOK, streams)
}
