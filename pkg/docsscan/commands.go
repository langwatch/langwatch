package docsscan

import (
	"regexp"
	"slices"
	"strings"
)

var (
	tokenPattern       = regexp.MustCompile(`"[^"]*"|'[^']*'|\S+`)
	wordPattern        = regexp.MustCompile(`^[a-z][a-z0-9-]*$`)
	placeholderPattern = regexp.MustCompile(`^(?:<|\[|\{|\$|\.\.\.|…|"|')`)
	// subcommandSlot is a placeholder where a subcommand's name would go; a
	// quoted word there is an argument, read by the group's default subcommand.
	subcommandSlot = regexp.MustCompile(`^(?:<|\[|\{|\$|\.\.\.|…)`)
	flagPattern    = regexp.MustCompile(`^--?[a-zA-Z]`)
)

// commandIndex answers what a tree has under a path: a child by name or alias,
// and whether a path has children at all.
type commandIndex struct {
	tree    CommandTree
	byName  map[string]string
	parents map[string]bool
}

func indexCommands(tree CommandTree) commandIndex {
	index := commandIndex{tree: tree, byName: map[string]string{}, parents: map[string]bool{}}
	for path, entry := range tree {
		if path == "" {
			continue
		}
		parent, name := splitPath(path)
		index.parents[parent] = true
		index.byName[joinPath(parent, name)] = path
		for _, alias := range entry.Aliases {
			index.byName[joinPath(parent, alias)] = path
		}
	}
	return index
}

func splitPath(path string) (parent, name string) {
	at := strings.LastIndex(path, " ")
	if at < 0 {
		return "", path
	}
	return path[:at], path[at+1:]
}

func joinPath(parent, name string) string {
	if parent == "" {
		return name
	}
	return parent + " " + name
}

func (c commandIndex) child(path, word string) (string, bool) {
	found, ok := c.byName[joinPath(path, word)]
	return found, ok
}

// flags is every flag a command answers to: its own and every parent's.
func (c commandIndex) flags(path string) []string {
	flags := []string{"-h", "--help"}
	flags = append(flags, c.tree[""].Flags...)
	words := strings.Fields(path)
	for at := range words {
		flags = append(flags, c.tree[strings.Join(words[:at+1], " ")].Flags...)
	}
	return flags
}

// resolution is what a documented command means in a tree.
type resolution struct {
	// template is a command written with a placeholder for its name.
	template bool
	// unknown is the words the tree has no command for.
	unknown string
	path    string
	flags   []string
}

func tokenize(text string) []string {
	return tokenPattern.FindAllString(text, -1)
}

func resolveCommand(index commandIndex, text string) resolution {
	tokens := tokenize(text)
	// A name with a dot or a slash is a host, a path or a list of names, not a command.
	if len(tokens) == 0 || placeholderPattern.MatchString(tokens[0]) || strings.ContainsAny(tokens[0], "./") {
		return resolution{template: true}
	}
	path, at := descend(index, tokens)
	next := ""
	if at < len(tokens) {
		next = tokens[at]
	}
	if index.parents[path] && subcommandSlot.MatchString(next) {
		return resolution{template: true}
	}
	path = withDefault(index, path, next)
	if wordPattern.MatchString(next) && index.parents[path] && index.tree[path].Args == 0 {
		return resolution{unknown: joinPath(path, next)}
	}
	if path == "" && !flagPattern.MatchString(tokens[0]) {
		return resolution{unknown: tokens[0]}
	}
	return resolution{path: path, flags: flagsIn(tokens[at:])}
}

// descend follows the leading words of a command down the tree.
func descend(index commandIndex, tokens []string) (string, int) {
	path := ""
	at := 0
	for ; at < len(tokens) && wordPattern.MatchString(tokens[at]); at++ {
		child, ok := index.child(path, tokens[at])
		if !ok {
			break
		}
		path = child
	}
	return path, at
}

// withDefault steps into the subcommand a group runs when none is named.
func withDefault(index commandIndex, path, next string) string {
	fallback := index.tree[path].Default
	if fallback == "" || !index.parents[path] {
		return path
	}
	if _, named := index.child(path, next); named {
		return path
	}
	return joinPath(path, fallback)
}

func flagsIn(tokens []string) []string {
	var flags []string
	for _, token := range tokens {
		if flagPattern.MatchString(token) {
			flags = append(flags, strings.SplitN(token, "=", 2)[0])
		}
	}
	return flags
}

func missingFlags(index commandIndex, path string, flags []string) []string {
	if index.tree[path].Open {
		return nil
	}
	known := index.flags(path)
	var missing []string
	for _, flag := range flags {
		if !slices.Contains(known, flag) {
			missing = append(missing, flag)
		}
	}
	return missing
}

func checkCommands(in Inputs) []Finding {
	if in.Surfaces == nil {
		return nil
	}
	rule := commandRule{
		source:    indexCommands(in.Surfaces.Commands),
		published: indexCommands(in.Surfaces.CLIPublished.Commands),
		release:   in.Surfaces.CLIPublished,
	}
	var findings []Finding
	for _, mention := range in.DocumentedCommands {
		if finding := rule.finding(mention); finding != nil {
			findings = append(findings, *finding)
		}
	}
	return findings
}

// commandRule holds documented commands against the CLI's tree and the release's.
type commandRule struct {
	source    commandIndex
	published commandIndex
	release   Published
}

func (c commandRule) finding(mention Mention) *Finding {
	resolved := resolveCommand(c.source, mention.Text)
	if resolved.template {
		return nil
	}
	if resolved.unknown != "" {
		return unknownCommand(mention, "The CLI has no command `langwatch "+resolved.unknown+"`.")
	}
	if missing := missingFlags(c.source, resolved.path, resolved.flags); missing != nil {
		return unknownCommand(mention, "`langwatch "+resolved.path+"` has no "+strings.Join(missing, ", ")+".")
	}
	what := unreleasedPart(c.published, resolved)
	if what == "" {
		return nil
	}
	return unreleased{kind: UnreleasedCommand, what: what, pkg: CLIPackage, release: c.release}.finding(mention)
}

// unreleasedPart names what of a resolved command the published tree lacks.
func unreleasedPart(published commandIndex, resolved resolution) string {
	if _, ok := published.tree[resolved.path]; !ok {
		return "`langwatch " + resolved.path + "`"
	}
	if missing := missingFlags(published, resolved.path, resolved.flags); missing != nil {
		return strings.Join(missing, ", ") + " of `langwatch " + resolved.path + "`"
	}
	return ""
}

func unknownCommand(mention Mention, problem string) *Finding {
	return &Finding{
		Kind:    UnknownCommand,
		Where:   whereOf(mention),
		Problem: "`langwatch " + mention.Text + "`: " + problem,
		Fix: "Write the command as `langwatch <command> --help` lists it " +
			"(sdks/typescript/src/cli/program.ts), or take it off the page.",
	}
}

func checkTools(in Inputs) []Finding {
	if in.Surfaces == nil {
		return nil
	}
	rule := toolRule{
		source:    setOf(in.Surfaces.Tools),
		published: setOf(in.Surfaces.MCPPublished.Tools),
		release:   in.Surfaces.MCPPublished,
	}
	var findings []Finding
	for _, mention := range in.DocumentedTools {
		if finding := rule.finding(mention); finding != nil {
			findings = append(findings, *finding)
		}
	}
	return findings
}

// toolRule holds documented tool names against the server's tools and the release's.
type toolRule struct {
	source    map[string]bool
	published map[string]bool
	release   Published
}

func (t toolRule) finding(mention Mention) *Finding {
	name := mention.Text
	if !strings.HasPrefix(name, "platform_") && !t.source[name] && !t.published[name] {
		return nil
	}
	if !t.source[name] {
		return &Finding{
			Kind:    UnknownTool,
			Where:   whereOf(mention),
			Problem: "The MCP server has no tool `" + name + "`.",
			Fix:     "Name a tool the server registers (mcp/typescript/src/create-mcp-server.ts), or take it off the page.",
		}
	}
	if t.published[name] {
		return nil
	}
	return unreleased{kind: UnreleasedTool, what: "The tool `" + name + "`", pkg: MCPPackage, release: t.release}.finding(mention)
}
