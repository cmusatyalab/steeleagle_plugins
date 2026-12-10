package mission

import (
	"fmt"
	"math"
	"strconv"
	"strings"
)

// AstToDSL renders eaglec AST JSON as DSL text, in the grammar of
// sdk/dsl/compiler/parser/ast.go. It fails for a string holding both quote
// characters or a non-finite float, which the DSL can't write.
func AstToDSL(ast map[string]any) (string, error) {
	var parts []string
	if role := asStr(asMap(ast["Role"])["Name"]); role != "" {
		parts = append(parts, "Role "+role+":")
	}
	if modules := asList(asMap(ast["Modules"])["Modules"]); len(modules) > 0 {
		lines := []string{"Modules:"}
		for _, m := range modules {
			line, err := moduleLine(asMap(m))
			if err != nil {
				return "", err
			}
			lines = append(lines, "    "+line)
		}
		parts = append(parts, strings.Join(lines, "\n"))
	}
	if imports := asList(asMap(ast["Imports"])["Imports"]); len(imports) > 0 {
		lines := []string{"Imports:"}
		for _, i := range imports {
			imp := asMap(i)
			path, err := quote(asStr(imp["Path"]))
			if err != nil {
				return "", err
			}
			alias := ""
			if a := asStr(imp["Alias"]); a != "" {
				alias = a + " "
			}
			lines = append(lines, "    "+alias+path)
		}
		parts = append(parts, strings.Join(lines, "\n"))
	}
	for _, stanza := range []string{"Data", "Actions", "Events"} {
		decls := astDecls(ast, stanza)
		if len(decls) == 0 {
			continue
		}
		lines := []string{stanza + ":"}
		for _, d := range decls {
			decl := asMap(d)
			attrs, err := renderAttrs(decl["Attrs"])
			if err != nil {
				return "", err
			}
			lines = append(lines, fmt.Sprintf("    %s %s(%s)", asStr(decl["Type"]), asStr(decl["Name"]), attrs))
		}
		parts = append(parts, strings.Join(lines, "\n"))
	}
	mission := asMap(ast["Mission"])
	if start := asStr(mission["Start"]); start != "" {
		lines := []string{"Mission:", "    Start " + start}
		for _, b := range asList(mission["Blocks"]) {
			block := asMap(b)
			lines = append(lines, "    During "+asStr(block["Action"])+":")
			for _, r := range asList(block["Rules"]) {
				rule := asMap(r)
				lines = append(lines, fmt.Sprintf("        %s -> %s", asStr(rule["Event"]), asStr(rule["Next"])))
			}
		}
		parts = append(parts, strings.Join(lines, "\n"))
	}
	return strings.Join(parts, "\n\n") + "\n", nil
}

func moduleLine(module map[string]any) (string, error) {
	line, err := quote(asStr(module["Path"]))
	if err != nil {
		return "", err
	}
	if v := asStr(module["Version"]); v != "" {
		line += " " + v
	}
	if o := asStr(module["Override"]); o != "" {
		q, err := quote(o)
		if err != nil {
			return "", err
		}
		line += " => " + q
	}
	return line, nil
}

// quote writes a DSL string. The DSL has no escapes, so it is quoted with
// whichever quote character it doesn't contain.
func quote(s string) (string, error) {
	if !strings.Contains(s, `"`) {
		return `"` + s + `"`, nil
	}
	if !strings.Contains(s, `'`) {
		return "'" + s + "'", nil
	}
	return "", fmt.Errorf("can't write a DSL string containing both quote characters: %s", s)
}

func renderAttrs(attrs any) (string, error) {
	var out []string
	for _, a := range asList(attrs) {
		attr := asMap(a)
		v, err := renderValue(asMap(attr["Value"]))
		if err != nil {
			return "", err
		}
		out = append(out, asStr(attr["Key"])+"="+v)
	}
	return strings.Join(out, ", "), nil
}

func renderValue(value map[string]any) (string, error) {
	if v, ok := value["Float"]; ok {
		return renderFloat(toFloat(v))
	}
	if v, ok := value["Int"]; ok {
		if text, ok := numberText(v); ok && isIntLiteral(text) {
			return text, nil
		}
		return strconv.FormatInt(toInt(v), 10), nil
	}
	if v, ok := value["String"]; ok {
		return quote(asStr(v))
	}
	if v, ok := value["Array"]; ok {
		var elems []string
		for _, e := range asList(asMap(v)["Elems"]) {
			s, err := renderValue(asMap(e))
			if err != nil {
				return "", err
			}
			elems = append(elems, s)
		}
		return "[" + strings.Join(elems, ", ") + "]", nil
	}
	if v, ok := value["Inline"]; ok {
		inline := asMap(v)
		attrs, err := renderAttrs(inline["Args"])
		if err != nil {
			return "", err
		}
		return asStr(inline["Type"]) + "(" + attrs + ")", nil
	}
	return asStr(value["Ident"]), nil
}

// renderFloat writes a float in the DSL's Float token form (-?digits.digits):
// always a decimal point, never an exponent. It matches the Python backend's
// output: the shortest round-trip digits where Python's repr has no exponent
// (decimal exponent in [-4, 16)), else 20 decimal places with trailing zeros
// trimmed.
func renderFloat(f float64) (string, error) {
	if math.IsNaN(f) || math.IsInf(f, 0) {
		return "", fmt.Errorf("can't write a non-finite float in the DSL: %v", f)
	}
	s := strconv.FormatFloat(f, 'f', -1, 64)
	if f != 0 {
		if exp := int(math.Floor(math.Log10(math.Abs(f)))); exp < -4 || exp >= 16 {
			// Log10 can be off by one at a power of ten; ask for the exponent itself
			e := strconv.FormatFloat(f, 'e', -1, 64)
			exp, _ = strconv.Atoi(e[strings.IndexByte(e, 'e')+1:])
			if exp < -4 || exp >= 16 {
				s = strings.TrimRight(strconv.FormatFloat(f, 'f', 20, 64), "0")
			}
		}
	}
	if strings.HasSuffix(s, ".") {
		s += "0"
	}
	if !strings.Contains(s, ".") {
		s += ".0"
	}
	return s, nil
}
