package mission

import (
	"strings"
)

// FeatureTypes are the params types whose constants are generated from the
// mission's GeoJSON, one per drawn feature: the frontend picks these from the
// Map tab instead of from a fixed enum.
var FeatureTypes = []string{
	"params.Point",
	"params.LineString",
	"params.MultiLineString",
	"params.Polygon",
}

// EngineTypes are the params types whose constants the SDK generates from the
// mission manifest's engines, one per engine: a field of one of these types
// names a flow engine.
var EngineTypes = []string{
	"params.DetectionEngine",
	"params.ClassificationEngine",
	"params.GuidanceEngine",
	"params.PositionEngine",
	"params.GenericEngine",
}

func isEngineType(t string) bool {
	for _, e := range EngineTypes {
		if e == t {
			return true
		}
	}
	return false
}

// constName is how the SDK spells an engine name inside a generated constant
// (sdk/preprocess/const_gen.go constNameReplacer).
func constName(name string) string {
	return strings.NewReplacer(".", "_", "/", "_").Replace(name)
}

func isFeatureType(t string) bool {
	for _, f := range FeatureTypes {
		if f == t {
			return true
		}
	}
	return false
}

var numberTypes = map[string]bool{"float32": true, "float64": true}

var integerTypes = map[string]bool{
	"int": true, "int8": true, "int16": true, "int32": true, "int64": true,
	"uint": true, "uint8": true, "uint16": true, "uint32": true, "uint64": true,
}

// Bare turns 'actions.Patrol' into 'Patrol'.
func Bare(q string) string {
	if i := strings.LastIndex(q, "."); i >= 0 {
		return q[i+1:]
	}
	return q
}

// Qualifier turns 'enums.AltitudeMode' into 'enums'; "" for an unqualified name.
func Qualifier(q string) string {
	if i := strings.LastIndex(q, "."); i >= 0 {
		return q[:i]
	}
	return ""
}

// fieldList returns a registry base's required fields followed by its
// optional ones, as field maps.
func fieldList(base map[string]any, optional bool) []map[string]any {
	key := "fields"
	if optional {
		key = "optFields"
	}
	raw, _ := base[key].([]any)
	out := make([]map[string]any, 0, len(raw))
	for _, f := range raw {
		if m, ok := f.(map[string]any); ok {
			out = append(out, m)
		}
	}
	return out
}

func allFields(base map[string]any) []map[string]any {
	return append(fieldList(base, false), fieldList(base, true)...)
}

func str(m map[string]any, key string) string {
	s, _ := m[key].(string)
	return s
}

// section reads one registry section as qualified name -> base.
func section(registry map[string]any, name string) map[string]map[string]any {
	out := map[string]map[string]any{}
	raw, _ := registry[name].(map[string]any)
	for q, b := range raw {
		if m, ok := b.(map[string]any); ok {
			out[q] = m
		} else {
			out[q] = map[string]any{}
		}
	}
	return out
}

// displayKeys maps qualified name to frontend key: the bare name, unless
// another type in the same section shares it, in which case the qualified name.
func displayKeys(bases map[string]map[string]any) map[string]string {
	counts := map[string]int{}
	for q := range bases {
		counts[Bare(q)]++
	}
	keys := make(map[string]string, len(bases))
	for q := range bases {
		if counts[Bare(q)] == 1 {
			keys[q] = Bare(q)
		} else {
			keys[q] = q
		}
	}
	return keys
}

// TypeIndex holds lookups over an eaglec type registry (`eaglec schema`
// output).
type TypeIndex struct {
	actions, events, datatypes, enums map[string]map[string]any
	keys                              map[string]map[string]string
	byKey                             map[string]map[string]string
	fieldTypes                        map[string]map[string]string
	fieldOrder                        map[string][]string
}

// NewTypeIndex indexes a decoded registry.
func NewTypeIndex(registry map[string]any) *TypeIndex {
	ix := &TypeIndex{
		actions:    section(registry, "actions"),
		events:     section(registry, "events"),
		datatypes:  section(registry, "datatypes"),
		enums:      section(registry, "enums"),
		fieldTypes: map[string]map[string]string{},
		fieldOrder: map[string][]string{},
	}
	plainEnums := map[string]map[string]any{}
	for q, b := range ix.enums {
		if !isFeatureType(q) {
			plainEnums[q] = b
		}
	}
	ix.keys = map[string]map[string]string{
		"actions": displayKeys(ix.actions),
		"events":  displayKeys(ix.events),
		"enums":   displayKeys(plainEnums),
	}
	ix.byKey = map[string]map[string]string{}
	for sec, keys := range ix.keys {
		ix.byKey[sec] = map[string]string{}
		for q, k := range keys {
			ix.byKey[sec][k] = q
		}
	}
	for _, sec := range []map[string]map[string]any{ix.actions, ix.events, ix.datatypes} {
		for q, base := range sec {
			types := map[string]string{}
			for _, f := range allFields(base) {
				name := str(f, "name")
				types[name] = str(f, "type")
				ix.fieldOrder[q] = append(ix.fieldOrder[q], name)
			}
			ix.fieldTypes[q] = types
		}
	}
	return ix
}

// Key returns the frontend key of a qualified type in a section ("actions",
// "events" or "enums").
func (ix *TypeIndex) Key(section, qualified string) (string, bool) {
	k, ok := ix.keys[section][qualified]
	return k, ok
}

// Qualify is the inverse of Key.
func (ix *TypeIndex) Qualify(section, key string) (string, bool) {
	q, ok := ix.byKey[section][key]
	return q, ok
}

// FieldType returns the Go type of a field of an action, event or datatype.
func (ix *TypeIndex) FieldType(qualified, field string) (string, bool) {
	t, ok := ix.fieldTypes[qualified][field]
	return t, ok
}

// Kind classifies a Go type: feature, engine, enum, object, array, number, integer,
// boolean, string or unknown.
func (ix *TypeIndex) Kind(goType string) string {
	if isFeatureType(goType) {
		return "feature"
	}
	if isEngineType(goType) {
		return "engine"
	}
	if _, ok := ix.enums[goType]; ok {
		return "enum"
	}
	if _, ok := ix.datatypes[goType]; ok {
		return "object"
	}
	switch {
	case strings.HasPrefix(goType, "[]"):
		return "array"
	case numberTypes[goType]:
		return "number"
	case integerTypes[goType]:
		return "integer"
	case goType == "bool":
		return "boolean"
	case goType == "string":
		return "string"
	}
	return "unknown"
}
