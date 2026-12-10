package mission

import (
	"math"
	"strconv"
)

// RegistryToSchema builds the /api/schema body the palette and FieldInput
// consume.
func RegistryToSchema(ix *TypeIndex) map[string]any {
	actions := map[string]any{}
	for q, base := range ix.actions {
		actions[ix.keys["actions"][q]] = typeSchema(ix, q, base)
	}
	events := map[string]any{}
	for q, base := range ix.events {
		events[ix.keys["events"][q]] = typeSchema(ix, q, base)
	}
	enums := map[string]any{}
	for q, base := range ix.enums {
		if isFeatureType(q) {
			continue
		}
		values := []string{}
		for _, f := range fieldList(base, false) {
			values = append(values, str(f, "name"))
		}
		enums[ix.keys["enums"][q]] = map[string]any{
			"type":        q,
			"description": str(base, "comment"),
			"values":      values,
		}
	}
	return map[string]any{"actions": actions, "events": events, "enums": enums}
}

func typeSchema(ix *TypeIndex, qualified string, base map[string]any) map[string]any {
	return map[string]any{
		"type":        qualified,
		"description": str(base, "comment"),
		"fields":      schemaFields(ix, base),
	}
}

func schemaFields(ix *TypeIndex, base map[string]any) []any {
	out := []any{}
	for _, f := range fieldList(base, false) {
		out = append(out, schemaField(ix, f, true))
	}
	for _, f := range fieldList(base, true) {
		out = append(out, schemaField(ix, f, false))
	}
	return out
}

func schemaField(ix *TypeIndex, f map[string]any, required bool) map[string]any {
	goType := str(f, "type")
	entry := map[string]any{
		"name":        str(f, "name"),
		"go_type":     goType,
		"required":    required,
		"description": str(f, "comment"),
	}
	kind := ix.Kind(goType)
	switch kind {
	case "feature":
		entry["type"] = "string"
		entry["map_feature"] = true
		entry["feature_type"] = Bare(goType)
	case "engine":
		entry["type"] = "string"
		entry["engine_type"] = Bare(goType)
	case "enum":
		entry["type"] = "string"
		key, _ := ix.Key("enums", goType)
		entry["enum_type"] = key
	case "object":
		entry["type"] = "object"
		entry["object_type"] = Bare(goType)
		entry["nested_fields"] = schemaFields(ix, ix.datatypes[goType])
	case "number", "integer", "boolean", "array":
		entry["type"] = kind
	default:
		entry["type"] = "string"
	}
	if value := str(f, "value"); !required && value != "" {
		entry["default"] = typedDefault(kind, value)
	}
	return entry
}

// typedDefault turns a field's #optional[...] default (always a string in
// the registry) into the JSON type the frontend's inputs hold.
func typedDefault(kind, value string) any {
	switch kind {
	case "number":
		if f, err := strconv.ParseFloat(value, 64); err == nil && !math.IsInf(f, 0) && !math.IsNaN(f) {
			return f
		}
		return value
	case "integer":
		if n, err := strconv.ParseInt(value, 10, 64); err == nil {
			return n
		}
		return value
	case "boolean":
		return value == "true"
	case "enum":
		return Bare(value)
	}
	return value
}
