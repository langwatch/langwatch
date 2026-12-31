package docscheck

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"

	"github.com/langwatch/langwatch/pkg/docsscan"
)

type siteOptions struct {
	root     string
	docsDir  string
	chart    string
	skills   string
	surfaces SurfacePaths
}

// Run returns 0 on success, 1 for findings, and 2 for input errors.
func Run(args []string, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("docscheck", flag.ContinueOnError)
	flags.SetOutput(stderr)
	var site siteOptions
	flags.StringVar(&site.root, "root", ".", "repository root")
	flags.StringVar(&site.docsDir, "docs", "docs", "docs site directory, relative to root")
	flags.StringVar(&site.chart, "chart", "charts/langwatch/Chart.yaml",
		"chart whose appVersion the docs should name, relative to root",
	)
	flags.StringVar(&site.surfaces.Commands, "cli", "sdks/typescript/cli-commands.json",
		"the CLI's command tree, relative to root")
	flags.StringVar(&site.surfaces.CLIPublished, "cli-published", "sdks/typescript/cli-commands.published.json",
		"the command tree of the CLI on npm, relative to root")
	flags.StringVar(&site.surfaces.Tools, "mcp", "mcp/typescript/tools.json",
		"the MCP server's tools, relative to root")
	flags.StringVar(&site.surfaces.MCPPublished, "mcp-published", "mcp/typescript/tools.published.json",
		"the tools of the MCP server on npm, relative to root")
	flags.StringVar(&site.skills, "skills", "skills", "skills sources, relative to root")
	apiOnly := flags.Bool("api-paths", false, "only check API paths in hand-written docs")
	asJSON := flags.Bool("json", false, "write findings as JSON and exit 0 when inputs are valid")
	npm := flags.Bool("npm", false, "only compare the published lists' versions with npm (online)")
	if err := flags.Parse(args); err != nil {
		return 2
	}
	if *npm {
		return runNpm(func() ([]string, error) { return StalePublished(site.root, site.surfaces, NpmLatest) }, stdout, stderr)
	}

	report, err := site.check(*apiOnly)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 2
	}
	return report.write(*asJSON, stdout, stderr)
}

type checkReport struct {
	docsDir  string
	summary  string
	findings []docsscan.Finding
}

func (site siteOptions) check(apiOnly bool) (checkReport, error) {
	report := checkReport{docsDir: site.docsDir}
	apiPaths, err := loadAPIPaths(site.root, site.docsDir)
	if err != nil {
		return report, err
	}
	if apiOnly {
		report.findings = docsscan.CheckAPIPaths(apiPaths)
		report.summary = fmt.Sprintf("%d API path references checked against %s.", len(apiPaths.Refs), apiPaths.Document)
		return report, nil
	}

	inputs, err := site.load()
	if err != nil {
		return report, err
	}
	inputs.APIPaths = &apiPaths
	report.findings = docsscan.Check(inputs)
	report.summary = fmt.Sprintf(
		"%s is sound: %d pages, %d navigation entries, %d redirects, release %s, %d documented commands and %d code names held against the CLI and the MCP server, %d docs links in the product resolved, %d API path references checked.",
		site.docsDir,
		len(inputs.ContentPages),
		len(inputs.NavPages),
		len(inputs.Redirects),
		inputs.ChartVersion,
		len(inputs.DocumentedCommands),
		len(inputs.DocumentedTools),
		len(inputs.AppLinks),
		len(apiPaths.Refs),
	)
	return report, nil
}

func (site siteOptions) load() (docsscan.Inputs, error) {
	inputs, err := Load(site.root, site.docsDir, site.chart)
	if err != nil {
		return inputs, err
	}
	inputs.Surfaces, err = LoadSurfaces(site.root, site.surfaces)
	if err != nil {
		return inputs, err
	}
	commands, tools, err := LoadSkillMentions(site.root, site.skills)
	if err != nil {
		return inputs, err
	}
	inputs.DocumentedCommands = append(inputs.DocumentedCommands, commands...)
	inputs.DocumentedTools = append(inputs.DocumentedTools, tools...)
	inputs.AppLinks, err = LoadAppLinks(site.root, AppLinkRoots)
	return inputs, err
}

func (report checkReport) write(asJSON bool, stdout, stderr io.Writer) int {
	findings := report.findings
	if asJSON {
		if findings == nil {
			findings = []docsscan.Finding{}
		}
		if err := json.NewEncoder(stdout).Encode(findings); err != nil {
			fmt.Fprintln(stderr, err)
			return 2
		}
		return 0
	}

	if len(findings) == 0 {
		fmt.Fprintln(stdout, report.summary)
		return 0
	}

	noun := "problems"
	if len(findings) == 1 {
		noun = "problem"
	}
	fmt.Fprintf(stderr, "%s has %d %s.\n", report.docsDir, len(findings), noun)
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
