package mission

import (
	"encoding/json"
	"fmt"
	"go/token"
	"strings"
)

var geometries = map[string]bool{"Point": true, "LineString": true, "MultiLineString": true, "Polygon": true}

// PrepareGeoJSON checks the Map tab's GeoJSON as eaglec takes it. It returns
// nil data when there are no features, since eaglec rejects an empty file,
// and an error per feature eaglec would reject, naming the feature. It mirrors
// the SDK's geo.parse rules plus the Go-identifier rule for the generated
// params.<Geometry>_<name> constants.
func PrepareGeoJSON(text string) (data []byte, errs []string) {
	if strings.TrimSpace(text) == "" {
		return nil, nil
	}
	var collection any
	if err := json.Unmarshal([]byte(text), &collection); err != nil {
		return nil, []string{"Map features are not valid GeoJSON: " + err.Error()}
	}
	obj, _ := collection.(map[string]any)
	rawFeatures := obj["features"]
	if rawFeatures == nil {
		return nil, nil
	}
	features, ok := rawFeatures.([]any)
	if !ok {
		return nil, []string{"Map features are not valid GeoJSON: features must be a list"}
	}
	if len(features) == 0 {
		return nil, nil
	}
	seen := map[string]bool{}
	for i, f := range features {
		n := i + 1
		feature, ok := f.(map[string]any)
		if !ok {
			errs = append(errs, fmt.Sprintf("Map feature %d is not a valid GeoJSON feature", n))
			continue
		}
		props, _ := feature["properties"].(map[string]any)
		geom, _ := feature["geometry"].(map[string]any)
		name, _ := props["name"].(string)
		if name == "" {
			errs = append(errs, fmt.Sprintf("Map feature %d has no name", n))
			continue
		}
		if seen[name] {
			errs = append(errs, fmt.Sprintf("Map feature name '%s' is used more than once", name))
			continue
		}
		seen[name] = true
		gt, _ := geom["type"].(string)
		if !geometries[gt] {
			shown := "None"
			if g, present := geom["type"]; present && g != nil {
				shown = fmt.Sprint(g)
			}
			errs = append(errs, fmt.Sprintf("Map feature '%s' is a %s, but only Point, LineString, MultiLineString and Polygon features are supported", name, shown))
			continue
		}
		if !token.IsIdentifier(gt + "_" + name) {
			errs = append(errs, fmt.Sprintf("Map feature '%s' can only contain letters, digits and underscores", name))
		}
	}
	return []byte(text), errs
}
