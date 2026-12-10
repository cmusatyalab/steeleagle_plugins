package flows

import (
	"fmt"
	"net/http"

	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/httpapi"
	"google.golang.org/grpc/status"
)

type pushFlowRequest struct {
	Flow *Template `json:"flow"`
}

// servePush serves POST /api/flows/push, the Flow Builder's push of its flow
// to its vehicle, to test the flow without deploying a mission: it resolves
// the request's flow for the vehicle it was designed for, and sets it as
// that vehicle's flow.
func (h *Handler) servePush(w http.ResponseWriter, r *http.Request) {
	var req pushFlowRequest
	if !httpapi.Decode(w, r, httpapi.LargeBody, &req) {
		return
	}
	if req.Flow.Empty() {
		httpapi.Error(w, http.StatusBadRequest, "The flow is empty")
		return
	}
	name := req.Flow.Vehicle
	if name == "" {
		httpapi.Error(w, http.StatusBadRequest, "Select the flow's vehicle first")
		return
	}
	vs, cat, err := h.list(r.Context())
	if err != nil {
		httpapi.Error(w, http.StatusServiceUnavailable, "Cannot list vehicles: "+err.Error())
		return
	}
	i := -1
	for j := range vs {
		if vs[j].Name == name {
			i = j
		}
	}
	if i < 0 {
		httpapi.Error(w, http.StatusNotFound, fmt.Sprintf("Vehicle %s is not running", name))
		return
	}
	v := vs[i]
	if v.DriverErr != nil {
		httpapi.Error(w, http.StatusUnprocessableEntity, "Driver config: "+v.DriverErr.Error())
		return
	}
	// No mission reads the manifest, so it has no name or roles
	res, err := req.Flow.Resolve(cat, h.gcsIP, v, v.CameraNames(), "", nil)
	if err != nil {
		httpapi.Error(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	if err := h.set.SetFlow(r.Context(), name, res.Flow); err != nil {
		httpapi.Error(w, http.StatusBadGateway, "Cannot set the vehicle's flow: "+status.Convert(err).Message())
		return
	}
	httpapi.JSON(w, http.StatusOK, map[string]string{"vehicle": name})
}
