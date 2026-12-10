package mission

import (
	"encoding/json"
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"
)

// GraphToAst converts the frontend's graph into eaglec AST JSON, with
// header's Modules: and Imports: and no Role:. Unknown type names pass
// through unqualified so the compiler reports them on their decl. A nil
// Params, Events or Edges is the same as an empty one.
//
// An engine field's value names a flow engine. With a nil engines map the name
// is used as written; otherwise it must be a key of engines, and its value (the
// engine's resolved name) is what the generated constant names.
func GraphToAst(g Graph, ix *TypeIndex, header map[string]any, engines map[string]string) (map[string]any, error) {
	return graphToAstWithMode(g, ix, header, engines, resolvedEngineNames)
}

// graphToPortableAst preserves template engine names for a DSL import/export
// round trip. The compiler path resolves them to SDK constants separately.
func graphToPortableAst(g Graph, ix *TypeIndex, header map[string]any) (map[string]any, error) {
	return graphToAstWithMode(g, ix, header, nil, portableEngineNames)
}

type engineNamesMode int

const (
	resolvedEngineNames engineNamesMode = iota
	portableEngineNames
	previewEngineNames
)

func graphToAstWithMode(g Graph, ix *TypeIndex, header map[string]any, engines map[string]string, mode engineNamesMode) (map[string]any, error) {
	type block struct {
		action string
		rules  []any
	}
	var blocks []*block
	byAction := map[string]*block{}
	for _, e := range g.Edges {
		b := byAction[e.Source]
		if b == nil {
			b = &block{action: e.Source, rules: []any{}}
			byAction[e.Source] = b
			blocks = append(blocks, b)
		}
		b.rules = append(b.rules, map[string]any{"Event": e.EventID, "Next": e.Target})
	}

	actionDecls := []any{}
	for _, n := range g.Nodes {
		d, err := astDecl(ix, "actions", n, engines, mode)
		if err != nil {
			return nil, err
		}
		actionDecls = append(actionDecls, d)
	}
	eventDecls := []any{}
	for _, e := range g.Events {
		d, err := astDecl(ix, "events", GraphNode(e), engines, mode)
		if err != nil {
			return nil, err
		}
		eventDecls = append(eventDecls, d)
	}
	ast := map[string]any{
		"Modules": header["Modules"],
		"Imports": header["Imports"],
		"Actions": map[string]any{"Decls": actionDecls},
		"Events":  map[string]any{"Decls": eventDecls},
	}
	if climbDeclaration(ast) != nil {
		addClimbImport(ast)
	}
	if g.StartID != nil && *g.StartID != "" {
		bs := []any{}
		for _, b := range blocks {
			bs = append(bs, map[string]any{"Action": b.action, "Rules": b.rules})
		}
		ast["Mission"] = map[string]any{"Start": *g.StartID, "Blocks": bs}
	}
	return ast, nil
}

// orderedParams lists a params object's keys the way the type declares its
// fields (JSON objects decode unordered), with undeclared keys after, sorted.
func orderedParams(ix *TypeIndex, qualified string, params map[string]any) []string {
	keys := make([]string, 0, len(params))
	seen := map[string]bool{}
	for _, name := range ix.fieldOrder[qualified] {
		if _, ok := params[name]; ok && !seen[name] {
			seen[name] = true
			keys = append(keys, name)
		}
	}
	var rest []string
	for k := range params {
		if !seen[k] {
			rest = append(rest, k)
		}
	}
	sort.Strings(rest)
	return append(keys, rest...)
}

func astDecl(ix *TypeIndex, sec string, instance GraphNode, engines map[string]string, mode engineNamesMode) (map[string]any, error) {
	qualified, ok := ix.Qualify(sec, instance.TypeName)
	if !ok {
		qualified = instance.TypeName
	}
	attrs := []any{}
	for _, key := range orderedParams(ix, qualified, instance.Params) {
		goType, _ := ix.FieldType(qualified, key)
		value, err := astValue(ix, goType, instance.Params[key], &engineCtx{
			engines: engines, mode: mode, node: instance.InstanceID, field: key,
		})
		if err != nil {
			return nil, err
		}
		if value != nil {
			attrs = append(attrs, map[string]any{"Key": key, "Value": value})
		}
	}
	return map[string]any{"Type": qualified, "Name": instance.InstanceID, "Attrs": attrs}, nil
}

// numberText renders a decoded JSON number as its JSON text.
func numberText(v any) (string, bool) {
	switch n := v.(type) {
	case json.Number:
		return n.String(), true
	case float64:
		return strconv.FormatFloat(n, 'f', -1, 64), true
	case float32:
		return strconv.FormatFloat(float64(n), 'f', -1, 32), true
	case int:
		return strconv.Itoa(n), true
	case int64:
		return strconv.FormatInt(n, 10), true
	case int32:
		return strconv.FormatInt(int64(n), 10), true
	case uint64:
		return strconv.FormatUint(n, 10), true
	}
	return "", false
}

func isIntLiteral(s string) bool { return !strings.ContainsAny(s, ".eE") }

// engineCtx carries what an engine field needs while its value is converted:
// the flow's engines (nil for none known) and the top-level node and field the
// value sits in, for the error.
type engineCtx struct {
	engines map[string]string
	mode    engineNamesMode
	node    string
	field   string
}

// astValue converts one plain-JSON param value into an AST Value, shaped by
// the field's Go type when it's known. It returns nil for an unset value
// (null or "").
func astValue(ix *TypeIndex, goType string, value any, ec *engineCtx) (map[string]any, error) {
	if value == nil || value == "" {
		return nil, nil
	}
	kind := "unknown"
	if goType != "" {
		kind = ix.Kind(goType)
	}
	if kind == "feature" {
		return map[string]any{"Ident": fmt.Sprintf("%s_%v", goType, value)}, nil
	}
	if s, isStr := value.(string); kind == "engine" && isStr {
		if ec.mode == portableEngineNames || ec.mode == previewEngineNames && placeholder(s, goType) {
			return map[string]any{"String": s}, nil
		}
		full := s
		if ec.engines != nil {
			var ok bool
			if full, ok = ec.engines[s]; !ok {
				return nil, fmt.Errorf("mission uses engine %s in %s.%s, but the flow has no such engine", s, ec.node, ec.field)
			}
		}
		return map[string]any{"Ident": Bare(goType) + "_" + constName(full)}, nil
	}
	if s, isStr := value.(string); kind == "enum" && isStr {
		if strings.Contains(s, ".") {
			return map[string]any{"Ident": s}, nil
		}
		return map[string]any{"Ident": Qualifier(goType) + "." + s}, nil
	}
	if obj, isObj := value.(map[string]any); isObj {
		if kind != "object" {
			t := goType
			if t == "" {
				t = "unknown"
			}
			return nil, fmt.Errorf("%s.%s: expected %s, got an object", ec.node, ec.field, t)
		}
		args := []any{}
		for _, key := range orderedParams(ix, goType, obj) {
			ft, _ := ix.FieldType(goType, key)
			nested, err := astValue(ix, ft, obj[key], ec)
			if err != nil {
				return nil, err
			}
			if nested != nil {
				args = append(args, map[string]any{"Key": key, "Value": nested})
			}
		}
		return map[string]any{"Inline": map[string]any{"Type": goType, "Args": args}}, nil
	}
	if b, isBool := value.(bool); isBool {
		if b {
			return map[string]any{"Ident": "true"}, nil
		}
		return map[string]any{"Ident": "false"}, nil
	}
	if text, isNum := numberText(value); isNum {
		f, err := strconv.ParseFloat(text, 64)
		if err != nil {
			return nil, fmt.Errorf("invalid number %q", text)
		}
		switch {
		case kind == "number":
			return map[string]any{"Float": json.Number(strconv.FormatFloat(f, 'f', -1, 64))}, nil
		case kind == "integer" && f == math.Trunc(f):
			if isIntLiteral(text) {
				return map[string]any{"Int": json.Number(text)}, nil
			}
			return map[string]any{"Int": json.Number(strconv.FormatFloat(f, 'f', 0, 64))}, nil
		case isIntLiteral(text):
			return map[string]any{"Int": json.Number(text)}, nil
		}
		return map[string]any{"Float": json.Number(text)}, nil
	}
	if list, isList := value.([]any); isList {
		elemType := ""
		if kind == "array" {
			elemType = goType[2:]
		}
		elems := []any{}
		for _, e := range list {
			v, err := astValue(ix, elemType, e, ec)
			if err != nil {
				return nil, err
			}
			if v != nil {
				elems = append(elems, v)
			}
		}
		return map[string]any{"Array": map[string]any{"Elems": elems}}, nil
	}
	return map[string]any{"String": fmt.Sprint(value)}, nil
}
