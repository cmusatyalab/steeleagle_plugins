// The GCS's Mapbox token, stored by main.jsx before the first render. It is
// kept here, not on mapbox-gl, so the app can start without loading the map
// library; each map gives it to mapbox-gl as it creates its Map.
//
// mapbox-gl throws from the Map constructor when it has no access token,
// which, thrown from a mount effect, unmounts the whole app to a blank page,
// so the maps check hasMapboxToken() as they render and draw MapUnavailable
// instead.
let token = '';

export function setMapboxToken(value) {
    token = value ?? '';
}

export const mapboxToken = () => token;

export const hasMapboxToken = () => !!token;

export const MISSING_TOKEN_DETAIL =
    "No Mapbox access token is configured, so maps are disabled. Put the token in the file .mapbox in the GCS daemon's files directory ($STEELEAGLE_FILES), then restart the GCS.";
