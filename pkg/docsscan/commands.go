package docsscan

import (
	"regexp"
	"slices"
	"strings"
)

var (
	tokenPattern       = regexp.MustCompile(`"[^"]*"|'[^']*'|\S+`)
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
	return append([]string{"-h", "--help"}, c.collect(path, func(e CommandEntry) []string { return e.Flags })...)
}

// values is every flag of a command, its own or a parent's, that takes a value.
func (c commandIndex) values(path string) []string {
	return c.collect(path, func(e CommandEntry) []string { return e.Values })
}

func (c commandIndex) collect(path string, of func(CommandEntry) []string) []string {
	found := slices.Clone(of(c.tree[""]))
	words := strings.Fields(path)
	for at := range words {
		found = append(found, of(c.tree[strings.Join(words[:at+1], " ")])...)
	}
	return found
}

// attachedValue reports a short flag written with its value, `-ojson` for `-o json`.
func (c commandIndex) attachedValue(path, flag string) bool {
	return len(flag) > 2 && flag[1] != '-' && slices.Contains(c.values(path), flag[:2])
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
	path, at, lead := descend(index, tokens)
	next := ""
	if at < len(tokens) {
		next = tokens[at]
	}
	if index.parents[path] && subcommandSlot.MatchString(next) {
		return resolution{template: true}
	}
	path = withDefault(index, path, next)
	if isBareWord(next) && index.parents[path] && index.tree[path].Args == 0 {
		return resolution{unknown: joinPath(path, next)}
	}
	return resolution{path: path, flags: append(lead, flagsIn(tokens[at:])...)}
}

// isBareWord is a token that can only be a command's name: no flag, quote or
// placeholder, and no list of names written as prose (`list/get`, `list,`).
func isBareWord(token string) bool {
	return token != "" && !flagPattern.MatchString(token) && !placeholderPattern.MatchString(token) &&
		!strings.ContainsAny(token, "/,")
}

// descend follows the command's names down the tree, reading the options
// written before them (`langwatch --agent trace search`) and their values.
func descend(index commandIndex, tokens []string) (path string, at int, lead []string) {
	for ; at < len(tokens); at++ {
		token := tokens[at]
		if flagPattern.MatchString(token) {
			lead = append(lead, strings.SplitN(token, "=", 2)[0])
			at += skipsValue(index, path, token)
			continue
		}
		child, ok := index.child(path, token)
		if !ok {
			break
		}
		path = child
	}
	// An option written last, without its value, would step past the end.
	return path, min(at, len(tokens)), lead
}

// skipsValue is 1 when an option takes its value from the next token.
func skipsValue(index commandIndex, path, token string) int {
	if strings.Contains(token, "=") || !slices.Contains(index.values(path), token) {
		return 0
	}
	return 1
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
		if !slices.Contains(known, flag) && !index.attachedValue(path, flag) {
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
