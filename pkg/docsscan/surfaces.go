package docsscan

import (
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// The `langwatch` commands and MCP tool names a page tells people to use, held
// against the CLI's own command tree and the MCP server's own tool list, and
// against what the latest release on npm has. Spec:
// specs/ci/docs-commands-check.feature.

const (
	// UnknownCommand is a `langwatch` command or flag the CLI does not have.
	UnknownCommand Kind = "unknown-command"
	// UnreleasedCommand is a command or flag the CLI has on main but the
	// published package does not, with no line naming the version it needs.
	UnreleasedCommand Kind = "unreleased-command"
	// UnknownTool is an MCP tool name the server does not have.
	UnknownTool Kind = "unknown-tool"
	// UnreleasedTool is an MCP tool the published server does not have, with
	// no line naming the version it needs.
	UnreleasedTool Kind = "unreleased-tool"
)

// The npm packages a version line can name.
const (
	CLIPackage = "langwatch"
	MCPPackage = "@langwatch/mcp-server"
)

// CommandEntry is one command of the CLI, as sdks/typescript/cli-commands.json
// holds it: its other names, the flags it declares and how it takes words.
type CommandEntry struct {
	Aliases []string `json:"aliases,omitempty"`
	Flags   []string `json:"flags"`
	// Values are the flags that take a value (`--output json`, `-ojson`).
	Values  []string `json:"values,omitempty"`
	Args    int      `json:"args,omitempty"`
	Default string   `json:"default,omitempty"`
	// Open is a command that takes flags it does not declare (the coding-tool
	// wrappers), so its flags are not checked.
	Open bool `json:"open,omitempty"`
}

// CommandTree is every command by its path as typed; "" is the program.
type CommandTree map[string]CommandEntry

// Published is what the latest release on npm has.
type Published struct {
	Version  string      `json:"version"`
	Commands CommandTree `json:"commands,omitempty"`
	Tools    []string    `json:"tools,omitempty"`
}

// Surfaces is the CLI and the MCP server as the source has them and as npm has
// them. Nil in Inputs leaves the command and tool rules out.
type Surfaces struct {
	Commands     CommandTree
	CLIPublished Published
	Tools        []string
	MCPPublished Published
}

// VersionLine is a line such as "needs `langwatch` 3.6.0 or later". Above a
// page's first heading it covers the whole page; below one, the rest of its
// section.
type VersionLine struct {
	Package string
	Version string
	Line    int
}

// Mention is one command (what follows `langwatch `) or one tool name written
// on a page, with the version lines that stand over it.
type Mention struct {
	File         string
	Line         int
	Text         string
	VersionLines []VersionLine
}

var (
	versionLinePattern = regexp.MustCompile("`(langwatch|@langwatch/mcp-server)` (\\d+\\.\\d+\\.\\d+) or later")
	headingPattern     = regexp.MustCompile(`^#{2,6} `)
	fencePattern       = regexp.MustCompile("^\\s*(`{3,}|~{3,})(.*)$")
	codeSpanPattern    = regexp.MustCompile("`([^`]+)`")
	commandPattern     = regexp.MustCompile(`(?s)^(?:-\s+)?(?:run:\s+)?(?:\$\s+)?` +
		`(?:(?:do|then|else|if|while|until|time|exec|!)\s+)*` + // shell keywords
		`(?:env\s+(?:-\S+\s+)*)?` + // env and its flags
		`(?:[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|[^\s"'])*\s+)*` + // NAME=value assignments, quoted or not
		`(?:xargs\s+(?:-[A-Za-z]+(?:\s+(?:\{\}|\d+))?\s+)*)?` + // xargs and its flags
		`(?:(?:npx|bunx)\s+(?:(?:-y|--yes)\s+)?|(?:pnpm|yarn)\s+dlx\s+)?` + // package runners
		`langwatch(?:@[\w.^~-]+)?\s+(\S.*)$`)
	toolNamePattern = regexp.MustCompile(`\b[a-z]+(?:_[a-z0-9]+)+\b`)
)

// pageReader walks one page line by line, keeping the fence state and the
// version lines in force.
type pageReader struct {
	file  string
	lines []string
	// fence is the run of backticks or tildes that opened the block, "" outside one.
	fence string
	// pageVersions are the lines above the first heading: they cover the whole
	// page. sectionVersions cover the rest of their section.
	pageVersions    []VersionLine
	sectionVersions []VersionLine
	headed          bool
	commands        []Mention
	tools           []Mention
}

// FindMentions pulls the `langwatch` commands (fenced lines and code spans)
// and the tool-like names (code spans) out of one page.
func FindMentions(file, contents string) (commands, tools []Mention) {
	reader := &pageReader{file: file, lines: strings.Split(contents, "\n")}
	for at := range reader.lines {
		reader.read(at)
	}
	return reader.commands, reader.tools
}

func (r *pageReader) read(at int) {
	raw := r.lines[at]
	if r.toggleFence(raw) {
		return
	}
	if r.fence == "" && headingPattern.MatchString(raw) {
		r.sectionVersions = nil
		r.headed = true
	}
	r.readVersions(at, raw)
	if r.fence != "" {
		r.addCommand(at, r.continued(at))
	}
	for _, span := range codeSpanPattern.FindAllStringSubmatch(raw, -1) {
		code := strings.TrimSpace(span[1])
		r.addCommand(at, code)
		for _, name := range toolNamePattern.FindAllString(code, -1) {
			r.tools = append(r.tools, r.mention(at, name))
		}
	}
}

func (r *pageReader) readVersions(at int, raw string) {
	for _, match := range versionLinePattern.FindAllStringSubmatch(raw, -1) {
		line := VersionLine{Package: match[1], Version: match[2], Line: at + 1}
		if r.headed {
			r.sectionVersions = append(r.sectionVersions, line)
		} else {
			r.pageVersions = append(r.pageVersions, line)
		}
	}
}

// toggleFence opens or closes a fenced block. As in CommonMark, only a bare run
// of the same character, at least as long as the opener, closes it.
func (r *pageReader) toggleFence(raw string) bool {
	match := fencePattern.FindStringSubmatch(raw)
	if match == nil {
		return false
	}
	run, rest := match[1], strings.TrimSpace(match[2])
	if r.fence == "" {
		r.fence = run
		return true
	}
	if run[0] == r.fence[0] && len(run) >= len(r.fence) && rest == "" {
		r.fence = ""
		return true
	}
	return false
}

// maxContinued bounds how far a line is joined, so a stray apostrophe in a
// fenced block cannot swallow the rest of the page.
const maxContinued = 20

// continued joins a fenced line with the lines it carries on to: after a
// trailing backslash, or while a quoted argument is still open.
func (r *pageReader) continued(at int) string {
	code := strings.TrimSpace(r.lines[at])
	for next := at + 1; next < len(r.lines) && next <= at+maxContinued; next++ {
		if strings.HasSuffix(code, "\\") {
			code = strings.TrimSpace(strings.TrimSuffix(code, "\\")) + " " + strings.TrimSpace(r.lines[next])
		} else if openQuote(code) {
			code += "\n" + r.lines[next]
		} else {
			break
		}
	}
	return code
}

// addCommand records every `langwatch` call of a line: a chain may run several.
func (r *pageReader) addCommand(at int, code string) {
	for _, segment := range commandsOf(code) {
		if match := commandPattern.FindStringSubmatch(segment); match != nil {
			r.commands = append(r.commands, r.mention(at, strings.TrimSpace(match[1])))
		}
	}
}

func (r *pageReader) mention(at int, text string) Mention {
	versions := append(slices.Clone(r.pageVersions), r.sectionVersions...)
	return Mention{File: r.file, Line: at + 1, Text: text, VersionLines: versions}
}

// coveredBy is the newest version line for pkg over a mention, if any.
func coveredBy(mention Mention, pkg string) (VersionLine, bool) {
	for i := len(mention.VersionLines) - 1; i >= 0; i-- {
		if mention.VersionLines[i].Package == pkg {
			return mention.VersionLines[i], true
		}
	}
	return VersionLine{}, false
}

// newer reports whether semver a is later than b.
func newer(a, b string) bool {
	left, right := strings.Split(a, "."), strings.Split(b, ".")
	for i := 0; i < 3 && i < len(left) && i < len(right); i++ {
		if left[i] != right[i] {
			l, _ := strconv.Atoi(left[i])
			r, _ := strconv.Atoi(right[i])
			return l > r
		}
	}
	return false
}

// unreleased is something a page names that the published package lacks.
type unreleased struct {
	kind    Kind
	what    string
	pkg     string
	release Published
}

// finding is nil when a version line later than the release stands over the
// mention.
func (u unreleased) finding(mention Mention) *Finding {
	line, covered := coveredBy(mention, u.pkg)
	if covered && newer(line.Version, u.release.Version) {
		return nil
	}
	finding := Finding{
		Kind:    u.kind,
		Where:   whereOf(mention),
		Problem: u.what + " is not in `" + u.pkg + "` " + u.release.Version + ", the version on npm.",
		Fix: "Put it under a line that names the version it needs, such as \"needs `" + u.pkg +
			"` <next version> or later\", or take it off the page until that version is released.",
	}
	if covered {
		finding.Problem += " The line at " + strconv.Itoa(line.Line) + " names " + line.Version + ", which is not later."
	}
	return &finding
}

func whereOf(mention Mention) string {
	return mention.File + ":" + strconv.Itoa(mention.Line)
}
