package docscheck

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"

	"github.com/langwatch/langwatch/pkg/docsscan"
)

// Run is the docscheck CLI. It returns the process exit code — 0 when the docs
// site is structurally sound, 1 when it is not, 2 when the inputs could not be
// read.
func Run(args []string, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("docscheck", flag.ContinueOnError)
	flags.SetOutput(stderr)
	root := flags.String("root", ".", "repository root")
	docsDir := flags.String("docs", "docs", "docs site directory, relative to root")
	chart := flags.String(
		"chart",
		"charts/langwatch/Chart.yaml",
		"chart whose appVersion the docs should name, relative to root",
	)
	surfaces := SurfacePaths{}
	flags.StringVar(&surfaces.Commands, "cli", "sdks/typescript/cli-commands.json",
		"the CLI's command tree, relative to root")
	flags.StringVar(&surfaces.CLIPublished, "cli-published", "sdks/typescript/cli-commands.published.json",
		"the command tree of the CLI on npm, relative to root")
	flags.StringVar(&surfaces.Tools, "mcp", "mcp/typescript/tools.json",
		"the MCP server's tools, relative to root")
	flags.StringVar(&surfaces.MCPPublished, "mcp-published", "mcp/typescript/tools.published.json",
		"the tools of the MCP server on npm, relative to root")
	skillsDir := flags.String("skills", "skills", "skills sources, relative to root")
	asJSON := flags.Bool("json", false, "write the findings to stdout as JSON and always exit 0")
	npm := flags.Bool("npm", false, "only compare the published lists' versions with npm (online)")
	if err := flags.Parse(args); err != nil {
		return 2
	}
	if *npm {
		return runNpm(func() ([]string, error) { return StalePublished(*root, surfaces, NpmLatest) }, stdout, stderr)
	}

	inputs, err := Load(*root, *docsDir, *chart)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 2
	}
	inputs.Surfaces, err = LoadSurfaces(*root, surfaces)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 2
	}
	commands, tools, err := LoadSkillMentions(*root, *skillsDir)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 2
	}
	inputs.DocumentedCommands = append(inputs.DocumentedCommands, commands...)
	inputs.DocumentedTools = append(inputs.DocumentedTools, tools...)
	inputs.AppLinks, err = LoadAppLinks(*root, AppLinkRoots)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 2
	}
	snippetKeys, err := LoadSnippetAuthorizationKeys(*root, snippetRootsWith(*docsDir))
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 2
	}
	inputs.BareAuthorizationKeys = append(inputs.BareAuthorizationKeys, snippetKeys...)

	// Non-nil so -json renders no findings as [] rather than null.
	findings := docsscan.Check(inputs)
	if findings == nil {
		findings = []docsscan.Finding{}
	}

	if *asJSON {
		if err := json.NewEncoder(stdout).Encode(findings); err != nil {
			fmt.Fprintln(stderr, err)
			return 2
		}
		return 0
	}

	if len(findings) == 0 {
		fmt.Fprintf(
			stdout,
			"%s is sound: %d pages, %d navigation entries, %d redirects, release %s, %d documented commands and %d code names held against the CLI and the MCP server, %d docs links in the product resolved.\n",
			*docsDir,
			len(inputs.ContentPages),
			len(inputs.NavPages),
			len(inputs.Redirects),
			inputs.ChartVersion,
			len(inputs.DocumentedCommands),
			len(inputs.DocumentedTools),
			len(inputs.AppLinks),
		)
		return 0
	}

	noun := "problems"
	if len(findings) == 1 {
		noun = "problem"
	}
	fmt.Fprintf(stderr, "%s has %d %s.\n", *docsDir, len(findings), noun)
	for _, finding := range findings {
		fmt.Fprintf(stderr, "\n%s: %s\n  %s\n", finding.Kind, finding.Where, finding.Problem)
		fmt.Fprintf(stderr, "  fix: %s\n", finding.Fix)
	}
	return 1
}

// runNpm reports the published lists that npm has moved past.
func runNpm(compare func() ([]string, error), stdout, stderr io.Writer) int {
	stale, err := compare()
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 2
	}
	for _, line := range stale {
		fmt.Fprintln(stdout, line)
	}
	if len(stale) > 0 {
		return 1
	}
	fmt.Fprintln(stdout, "The published command and tool lists match the latest versions on npm.")
	return 0
}
