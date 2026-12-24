package packagesuites

import (
	"regexp"
	"slices"
	"strings"
)

// fileGlobs is what a vitest config says about which test files it collects.
type fileGlobs struct {
	include, exclude []string
	// unread is true when an include names files this reader cannot resolve, such as a variable.
	unread bool
}

// globsOf reads the include and exclude arrays of a vitest config's source. A spread or a
// variable inside an exclude is ignored; an include that is not an array is unread.
func globsOf(source string) fileGlobs {
	var globs fileGlobs
	tokens := tokenize(source)
	for i := 0; i+2 < len(tokens); i++ {
		if tokens[i+1] != ":" || (tokens[i] != "include" && tokens[i] != "exclude") {
			continue
		}
		listed := stringsIn(tokens[i+2:])
		switch {
		case tokens[i] == "exclude":
			globs.exclude = append(globs.exclude, listed...)
		case tokens[i+2] != "[":
			globs.unread = true
		default:
			addIncludes(&globs, listed)
		}
	}
	return globs
}

// addIncludes keeps the globs that name files: optimizeDeps.include lists packages instead.
func addIncludes(g *fileGlobs, listed []string) {
	for _, glob := range listed {
		if negated, ok := strings.CutPrefix(glob, "!"); ok {
			g.exclude = append(g.exclude, negated)
		} else if strings.Contains(glob, "*") || strings.Contains(glob, ".test.") {
			g.include = append(g.include, glob)
		}
	}
}

// collects is whether vitest would pick the file, a path relative to the package.
func (g fileGlobs) collects(file string) bool {
	matches := func(glob string) bool { return globPattern(glob).MatchString(file) }
	if slices.ContainsFunc(g.exclude, matches) {
		return false
	}
	if len(g.include) == 0 {
		return !g.unread
	}
	return slices.ContainsFunc(g.include, matches)
}

// stringsIn is the string literals of the array the tokens open with, none without one.
func stringsIn(tokens []string) []string {
	if tokens[0] != "[" {
		return nil
	}
	var found []string
	depth := 0
	for _, token := range tokens {
		switch {
		case token == "[":
			depth++
		case token == "]":
			depth--
		case token[0] == '"':
			found = append(found, token[1:])
		}
		if depth == 0 {
			break
		}
	}
	return found
}

var configToken = regexp.MustCompile("//[^\n]*|(?s:/\\*.*?\\*/)|\"[^\"\n]*\"|'[^'\n]*'|`[^`]*`|[A-Za-z_$][A-Za-z0-9_$]*|[\\[\\]:]")

// tokenize is a config's words, brackets, colons and string literals, comments left out. A
// literal keeps one leading quote, so it is never mistaken for a word.
func tokenize(source string) []string {
	var tokens []string
	for _, token := range configToken.FindAllString(source, -1) {
		switch token[0] {
		case '/':
		case '"', '\'', '`':
			tokens = append(tokens, "\""+token[1:len(token)-1])
		default:
			tokens = append(tokens, token)
		}
	}
	return tokens
}

var globPart = regexp.MustCompile(`\*\*/|\*\*|\*|\?|\{[^}]*\}|[^*?{]+`)

// globPattern is a vitest file glob as a regular expression over a slash-separated path.
func globPattern(glob string) *regexp.Regexp {
	var pattern strings.Builder
	pattern.WriteString("^")
	for _, part := range globPart.FindAllString(glob, -1) {
		switch {
		case part == "**/":
			pattern.WriteString("(?:.*/)?")
		case part == "**":
			pattern.WriteString(".*")
		case part == "*":
			pattern.WriteString("[^/]*")
		case part == "?":
			pattern.WriteString("[^/]")
		case part[0] == '{':
			choices := strings.Split(strings.Trim(part, "{}"), ",")
			for i := range choices {
				choices[i] = regexp.QuoteMeta(choices[i])
			}
			pattern.WriteString("(?:" + strings.Join(choices, "|") + ")")
		default:
			pattern.WriteString(regexp.QuoteMeta(part))
		}
	}
	return regexp.MustCompile(pattern.String() + "$")
}
