package packagesuites

import (
	"regexp"
	"slices"
	"strings"
)

// fileGlobs is what a vitest config says about which test files it collects.
type fileGlobs struct {
	include, exclude []string
	// unread is true when the config picks files by something this reader cannot resolve, such
	// as a variable. Such a config collects nothing, so the file it may miss is reported.
	unread bool
}

// otherGlobs are the config keys whose include and exclude do not name test files.
var otherGlobs = []string{"coverage", "typecheck", "optimizeDeps", "deps", "server"}

// knownLists are the names an exclude may spread: vitest's own defaults, and the files the
// package's test:repo script runs instead.
var knownLists = []string{"configDefaults", "exclude", "repoScans"}

// The shared config of the browser lane collects browserGlob unless the config names its own
// include (packages/vitest-config/src/vitest-browser-config.ts).
const (
	browserBuilder = "defineBrowserVitestConfig"
	browserGlob    = "**/*.browser.test.{ts,tsx}"
)

// openBuilders add no include of their own, so vitest's default holds.
var openBuilders = []string{"defineConfig", "defineModuleVitestConfig", "mergeConfig"}

var configBuilder = regexp.MustCompile(`^define\w*Config$`)

// addBuilders reads what the config's builder collects by itself: an unknown one is unread, and so
// is any other name the config exports.
func addBuilders(g *fileGlobs, tokens []string) {
	for i, token := range tokens {
		switch {
		case token == browserBuilder:
			if len(g.include) == 0 {
				g.include = []string{browserGlob}
			}
		case (configBuilder.MatchString(token) || isExported(tokens, i)) && !slices.Contains(openBuilders, token):
			g.unread = true
		}
	}
}

// isExported is whether the token is the name the config exports: a builder it calls or a variable.
func isExported(tokens []string, i int) bool {
	return i > 1 && tokens[i-1] == "default" && tokens[i-2] == "export" && tokens[i] != "{"
}

// globsOf reads the include and exclude arrays of a vitest config's source.
func globsOf(source string) fileGlobs {
	var globs fileGlobs
	tokens := tokenize(source)
	for i := 1; i+2 < len(tokens); i++ {
		if tokens[i-1] != "{" && tokens[i-1] != "," {
			continue
		}
		switch key := tokens[i]; {
		case slices.Contains(otherGlobs, key) && tokens[i+1] == ":" && tokens[i+2] == "{":
			i += 2 + len(balanced(tokens[i+2:], "{", "}"))
		case key == "include" || key == "exclude":
			addGlobs(&globs, key, tokens[i+1:])
		case key == "dir" || key == "projects":
			globs.unread = true
		}
	}
	addBuilders(&globs, tokens)
	return globs
}

// addGlobs reads the array a key holds, given the tokens after the key.
func addGlobs(g *fileGlobs, key string, rest []string) {
	if rest[0] != ":" || rest[1] != "[" {
		g.unread = true
		return
	}
	var listed []string
	for _, token := range balanced(rest[1:], "[", "]") {
		if token[0] == '"' {
			listed = append(listed, token[1:])
		} else if !slices.Contains([]string{"[", "]", ","}, token) && (key == "include" || !slices.Contains(knownLists, token)) {
			g.unread = true
		}
	}
	if key == "exclude" {
		g.exclude = append(g.exclude, listed...)
		return
	}
	addIncludes(g, listed)
}

// addIncludes keeps the globs that name files, a negated one as an exclude.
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
	if g.unread || slices.ContainsFunc(g.exclude, matches) {
		return false
	}
	return len(g.include) == 0 || slices.ContainsFunc(g.include, matches)
}

// balanced is the tokens up to the one closing the bracket they open with.
func balanced(tokens []string, opening, closing string) []string {
	depth := 0
	for i, token := range tokens {
		switch token {
		case opening:
			depth++
		case closing:
			depth--
		}
		if depth == 0 {
			return tokens[:i]
		}
	}
	return tokens
}

var configToken = regexp.MustCompile("//[^\n]*|(?s:/\\*.*?\\*/)|\"[^\"\n]*\"|'[^'\n]*'|`[^`]*`|[A-Za-z_$][A-Za-z0-9_$]*|[\\[\\]{},:]")

// tokenize is a config's words, brackets, commas, colons and string literals, comments left out. A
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
