package mission

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

// legacyImportHeader is the DSL header the Plan page wrote before the SDK
// renamed it to Imports:
var legacyImportHeader = regexp.MustCompile(`(?m)^(\s*)Import(\s*):`)

// UpgradeLegacyDSL rewrites the pre-rename `Import:` header to `Imports:`, so
// files exported before the SDK grammar change still load, and returns a
// warning saying so (none if nothing changed). Everything else the old exports
// wrote -- bare type names and enum values, string map-feature names -- the
// current grammar already accepts.
func UpgradeLegacyDSL(dsl string) (string, []string) {
	if !legacyImportHeader.MatchString(dsl) {
		return dsl, nil
	}
	return legacyImportHeader.ReplaceAllString(dsl, "${1}Imports${2}:"),
		[]string{"Converted the old Import: header to Imports:"}
}

// asMap, asList and asStr read decoded AST JSON leniently: a missing or
// wrongly typed value is the zero value.
func asMap(v any) map[string]any {
	m, _ := v.(map[string]any)
	return m
}

func asList(v any) []any {
	l, _ := v.([]any)
	return l
}

func asStr(v any) string {
	s, _ := v.(string)
	return s
}

func astDecls(ast map[string]any, stanza string) []any {
	return asList(asMap(ast[stanza])["Decls"])
}

// GraphRoles lists the roles the mission graph declares, for the deployed
// manifest's info.roles. The graph carries no role yet, so it is always nil;
// it is the hook for when it does.
func GraphRoles(g Graph) []string { return nil }

// AstToGraph converts eaglec AST JSON (from `eaglec parse`) into the
// frontend's graph, plus the mission's own modules and imports and warnings
// about anything the canvas can't represent. Data decls referenced by an ident
// are inlined into the params that reference them. Numbers may be json.Number
// or float64; Float values come out as float64 and Int values as int64.
//
// engines maps an engine's ident suffix (constName of its name in the flow's
// vehicle's mission, such as local_yolo) to the template name the canvas
// stores; nil keeps the suffix as it is. An engine missing from a non-nil
// map keeps its suffix and is warned about.
func AstToGraph(ast map[string]any, ix *TypeIndex, engines map[string]string) map[string]any {
	return astToGraph(ast, ix, engines, true)
}

func astToGraph(ast map[string]any, ix *TypeIndex, engines map[string]string, warnUnknownEngines bool) map[string]any {
	warnings := []any{}
	data := map[string]map[string]any{}
	var dataOrder []string
	for _, d := range astDecls(ast, "Data") {
		m := asMap(d)
		name := asStr(m["Name"])
		if _, dup := data[name]; !dup {
			dataOrder = append(dataOrder, name)
		}
		data[name] = m
	}
	used := map[string]bool{}
	fc := &fromCtx{ix: ix, data: data, used: used, engines: engines}
	if warnUnknownEngines {
		fc.engineWarnings = &warnings
	}

	instances := func(stanza, sec string) []any {
		out := []any{}
		for _, d := range astDecls(ast, stanza) {
			decl := asMap(d)
			key := typeKey(ix, sec, asStr(decl["Type"]), &warnings)
			owner, ok := ix.Qualify(sec, key)
			if !ok {
				owner = asStr(decl["Type"])
			}
			out = append(out, map[string]any{
				"instance_id": asStr(decl["Name"]),
				"type_name":   key,
				"params":      fc.attrs(owner, decl["Attrs"]),
			})
		}
		return out
	}
	nodes := instances("Actions", "actions")
	events := instances("Events", "events")

	mission := asMap(ast["Mission"])
	edges := []any{}
	for _, b := range asList(mission["Blocks"]) {
		block := asMap(b)
		for _, r := range asList(block["Rules"]) {
			rule := asMap(r)
			edges = append(edges, map[string]any{
				"source":   asStr(block["Action"]),
				"event_id": asStr(rule["Event"]),
				"target":   asStr(rule["Next"]),
			})
		}
	}
	if role := asStr(asMap(ast["Role"])["Name"]); role != "" {
		warnings = append(warnings, fmt.Sprintf("Role %s is ignored: the GCS compiles missions without a role", role))
	}
	for _, name := range dataOrder {
		if !used[name] {
			warnings = append(warnings, fmt.Sprintf("Data %s is not used by any action or event and was dropped", name))
		}
	}

	var startID any
	if s := asStr(mission["Start"]); s != "" {
		startID = s
	}
	modules := []any{}
	for _, m := range asList(asMap(ast["Modules"])["Modules"]) {
		mod := asMap(m)
		modules = append(modules, map[string]any{
			"path":     asStr(mod["Path"]),
			"version":  asStr(mod["Version"]),
			"override": asStr(mod["Override"]),
		})
	}
	imports := []any{}
	for _, i := range asList(asMap(ast["Imports"])["Imports"]) {
		imp := asMap(i)
		imports = append(imports, map[string]any{"path": asStr(imp["Path"]), "alias": asStr(imp["Alias"])})
	}
	return map[string]any{
		"nodes":    nodes,
		"events":   events,
		"edges":    edges,
		"start_id": startID,
		"modules":  modules,
		"imports":  imports,
		"warnings": warnings,
	}
}

// typeKey is the frontend key for a decl's type. A bare name the palette knows
// ("Land") is accepted as-is; anything else unknown is warned about and shown
// by its bare name.
func typeKey(ix *TypeIndex, sec, typeName string, warnings *[]any) string {
	if k, ok := ix.Key(sec, typeName); ok {
		return k
	}
	if _, ok := ix.Qualify(sec, typeName); ok {
		return typeName
	}
	*warnings = append(*warnings, fmt.Sprintf("%s is not a known %s type", typeName, strings.TrimSuffix(sec, "s")))
	return Bare(typeName)
}

// fromCtx is what converting an AST back into graph params needs: the data
// decls by name, which of them got used, the engine names (see AstToGraph),
// and the warnings to add to.
type fromCtx struct {
	ix             *TypeIndex
	data           map[string]map[string]any
	used           map[string]bool
	engines        map[string]string
	engineWarnings *[]any
}

func (fc *fromCtx) attrs(owner string, attrs any) map[string]any {
	out := map[string]any{}
	for _, a := range asList(attrs) {
		attr := asMap(a)
		key := asStr(attr["Key"])
		ft, _ := fc.ix.FieldType(owner, key)
		out[key] = fc.value(ft, asMap(attr["Value"]))
	}
	return out
}

// engine is the canvas's name for the engine an ident of goType names.
func (fc *fromCtx) engine(goType, ident string) string {
	suffix := strings.TrimPrefix(Bare(ident), Bare(goType)+"_")
	if name := fc.engines[suffix]; name != "" {
		return name
	}
	if fc.engines != nil && fc.engineWarnings != nil {
		*fc.engineWarnings = append(*fc.engineWarnings, fmt.Sprintf("Engine %s is not in the flow", ident))
	}
	return suffix
}

// value converts one AST Value into the plain-JSON param the frontend holds.
func (fc *fromCtx) value(goType string, value map[string]any) any {
	ix := fc.ix
	if v, ok := value["Float"]; ok {
		return toFloat(v)
	}
	if v, ok := value["Int"]; ok {
		return toInt(v)
	}
	if v, ok := value["String"]; ok {
		return asStr(v)
	}
	if v, ok := value["Array"]; ok {
		elemType := ""
		if strings.HasPrefix(goType, "[]") {
			elemType = goType[2:]
		}
		out := []any{}
		for _, e := range asList(asMap(v)["Elems"]) {
			out = append(out, fc.value(elemType, asMap(e)))
		}
		return out
	}
	if v, ok := value["Inline"]; ok {
		inline := asMap(v)
		owner := goType
		if owner == "" {
			owner = asStr(inline["Type"])
		}
		return fc.attrs(owner, inline["Args"])
	}
	ident := asStr(value["Ident"])
	switch ident {
	case "true":
		return true
	case "false":
		return false
	}
	if d, ok := fc.data[ident]; ok {
		fc.used[ident] = true
		owner := goType
		if owner == "" {
			owner = asStr(d["Type"])
		}
		return fc.attrs(owner, d["Attrs"])
	}
	if goType != "" && ix.Kind(goType) == "feature" {
		return strings.TrimPrefix(Bare(ident), Bare(goType)+"_")
	}
	if goType != "" && ix.Kind(goType) == "engine" {
		return fc.engine(goType, ident)
	}
	return Bare(ident)
}

func toFloat(v any) float64 {
	text, ok := numberText(v)
	if !ok {
		return 0
	}
	f, _ := strconv.ParseFloat(text, 64)
	return f
}

func toInt(v any) int64 {
	text, ok := numberText(v)
	if !ok {
		return 0
	}
	if n, err := strconv.ParseInt(text, 10, 64); err == nil {
		return n
	}
	f, _ := strconv.ParseFloat(text, 64)
	return int64(f)
}
