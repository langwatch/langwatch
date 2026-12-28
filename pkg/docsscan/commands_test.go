package docsscan_test

import (
	"strings"
	"testing"

	"github.com/langwatch/langwatch/pkg/docsscan"
)

// surfaces is a small CLI and MCP server: `monitor results`, `--only-when` and
// `platform_get_monitor_results` are on main but not in the published 3.5.0.
func surfaces() *docsscan.Surfaces {
	global := []string{"--json", "-o"}
	return &docsscan.Surfaces{
		Commands: docsscan.CommandTree{
			"":                {Flags: global},
			"trace":           {Flags: nil},
			"trace search":    {Flags: []string{"--since", "--limit"}},
			"monitor":         {Flags: nil},
			"monitor list":    {Flags: nil},
			"monitor update":  {Flags: []string{"--only-when", "--sample"}, Args: 1},
			"monitor results": {Flags: []string{"--failed"}, Args: 1},
			"virtual-keys":    {Aliases: []string{"vk"}},
			"virtual-keys ls": {Flags: nil},
			"query":           {Default: "run"},
			"query run":       {Flags: []string{"--param"}, Args: 1},
			"docs":            {Args: 1},
			"claude":          {Open: true},
		},
		CLIPublished: docsscan.Published{Version: "3.5.0", Commands: docsscan.CommandTree{
			"":                {Flags: global},
			"trace":           {Flags: nil},
			"trace search":    {Flags: []string{"--since", "--limit"}},
			"monitor":         {Flags: nil},
			"monitor list":    {Flags: nil},
			"monitor update":  {Flags: []string{"--sample"}, Args: 1},
			"virtual-keys":    {Aliases: []string{"vk"}},
			"virtual-keys ls": {Flags: nil},
			"query":           {Default: "run"},
			"query run":       {Flags: []string{"--param"}, Args: 1},
			"docs":            {Args: 1},
			"claude":          {Open: true},
		}},
		Tools:        []string{"search_traces", "platform_list_monitors", "platform_get_monitor_results"},
		MCPPublished: docsscan.Published{Version: "3.5.0", Tools: []string{"search_traces", "platform_list_monitors"}},
	}
}

// page reads a page's text the way docscheck does and checks it.
func page(contents string) docsscan.Inputs {
	commands, tools := docsscan.FindMentions("docs/page.mdx", contents)
	return docsscan.Inputs{DocumentedCommands: commands, DocumentedTools: tools, Surfaces: surfaces()}
}

// @scenario "A command the CLI does not have is reported"
func TestACommandTheCLIDoesNotHaveIsReported(t *testing.T) {
	for _, text := range []string{
		"Run `langwatch me` to see who you are.",
		"```bash\nlangwatch monitor templates\n```",
		"```bash\n$ npx -y langwatch@latest trace export\n```",
	} {
		findings := only(t, page(text), docsscan.UnknownCommand)
		if findings[0].Where == "" || !strings.Contains(findings[0].Problem, "no command") {
			t.Errorf("%q: reported %+v, want the command the CLI lacks", text, findings[0])
		}
	}
}

// @scenario "A flag the command does not have is reported"
func TestAFlagTheCommandDoesNotHaveIsReported(t *testing.T) {
	findings := only(t, page("```bash\nlangwatch trace search --period 7d | jq .\n```"), docsscan.UnknownCommand)
	if !strings.Contains(findings[0].Problem, "--period") {
		t.Errorf("reported %q, want the flag named", findings[0].Problem)
	}
}

// @scenario "A command on main but not on npm needs a line naming its version"
func TestAnUnreleasedCommandNeedsAVersionLine(t *testing.T) {
	only(t, page("Read the scores with `langwatch monitor results <id> --failed`."), docsscan.UnreleasedCommand)
	only(t, page("```bash\nlangwatch monitor update mon_1 \\\n  --only-when '[]'\n```"), docsscan.UnreleasedCommand)
	only(t, page("Look up a tool with `platform_get_monitor_results`."), docsscan.UnreleasedTool)
}

// @scenario "A line naming a later version covers the commands under it"
func TestALineNamingALaterVersionCoversTheSection(t *testing.T) {
	only(t, page("## Results\n\nThis needs `langwatch` 3.6.0 or later.\n\n"+
		"```bash\nlangwatch monitor results mon_1 --failed\n```\n"+
		"Ask `platform_get_monitor_results`; it needs `@langwatch/mcp-server` 3.6.0 or later."))
}

// @scenario "A line naming the published version or older does not cover it"
func TestALineNamingThePublishedVersionDoesNotCoverIt(t *testing.T) {
	findings := only(t, page("This needs `langwatch` 3.5.0 or later: `langwatch monitor results mon_1`."),
		docsscan.UnreleasedCommand)
	if !strings.Contains(findings[0].Problem, "not later") {
		t.Errorf("reported %q, want the line's version called out", findings[0].Problem)
	}
}

// @scenario "A version line ends at the next heading"
func TestAVersionLineEndsAtTheNextHeading(t *testing.T) {
	only(t, page("## Results\n\nNeeds `langwatch` 3.6.0 or later.\n\n## Other\n\n`langwatch monitor results mon_1`"),
		docsscan.UnreleasedCommand)
}

// @scenario "A version line above the first heading covers the whole page"
func TestAVersionLineAboveTheFirstHeadingCoversThePage(t *testing.T) {
	only(t, page("Needs `langwatch` 3.6.0 or later.\n\n## One\n\n`langwatch monitor results mon_1`\n\n"+
		"## Two\n\n`langwatch monitor update mon_1 --only-when '[]'`"))
}

// @scenario "Aliases, default subcommands, placeholders and wrappers read as the CLI reads them"
func TestCommandFormsTheCLIAcceptsAreNotReported(t *testing.T) {
	only(t, page(strings.Join([]string{
		"`langwatch vk ls`",
		"`langwatch query \"SELECT 1\" --param a=1`",
		"`langwatch docs integration/python`",
		"`langwatch <command> --help`",
		"`langwatch monitor <subcommand>`",
		"`langwatch claude --project acme --yolo`",
		"`langwatch trace search --since=7d -o json`",
		"`langwatch --help`",
		"`search_traces` and `get_current_trace` (a Python helper, not a tool)",
	}, "\n")))
}

// A quoted statement after a group with a default subcommand is that
// subcommand's argument, so the flags after it are still checked.
func TestFlagsAfterAQuotedArgumentAreChecked(t *testing.T) {
	only(t, page("`langwatch query \"SELECT 1\" --bogus`"), docsscan.UnknownCommand)
}

// @scenario "An MCP tool the server does not have is reported"
func TestAToolTheServerDoesNotHaveIsReported(t *testing.T) {
	findings := only(t, page("Call `platform_check_everything`."), docsscan.UnknownTool)
	if !strings.Contains(findings[0].Problem, "platform_check_everything") {
		t.Errorf("reported %q, want the tool named", findings[0].Problem)
	}
}

// Without the lists, the rules stay out of the other rules' tests.
func TestNoSurfacesNoCommandFindings(t *testing.T) {
	in := page("`langwatch me`")
	in.Surfaces = nil
	only(t, in)
}

// @scenario "Commands are read in every form a page writes them"
func TestCommandsAreReadInEveryFormAPageWritesThem(t *testing.T) {
	commands, _ := docsscan.FindMentions("docs/page.mdx", strings.Join([]string{
		"Run `langwatch trace search --since 7d` first.",
		"````md",
		"```bash",
		"langwatch inside a four-backtick fence",
		"```",
		"````",
		"```bash",
		"$ npx -y langwatch@latest monitor list",
		"langwatch monitor update mon_1 \\",
		"  --sample 0.5 | jq .",
		"- run: npx langwatch trace search --limit 5",
		"langwatch test-suite run s_1 --note \"$(git log -1 --pretty=%s)\"",
		"```",
		"Prose about langwatch monitor list is not code.",
	}, "\n"))
	want := []string{
		"trace search --since 7d",
		"inside a four-backtick fence",
		"monitor list",
		"monitor update mon_1 --sample 0.5",
		"trace search --limit 5",
		"test-suite run s_1 --note",
	}
	got := make([]string, 0, len(commands))
	for _, command := range commands {
		got = append(got, command.Text)
	}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Errorf("read %q, want %q", got, want)
	}
}
