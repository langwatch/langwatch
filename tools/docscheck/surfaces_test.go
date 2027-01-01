package docscheck

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"
)

// repoWithSurfaces is a docs tree, a skill and the four lists, with one page
// naming a command that only main has.
func repoWithSurfaces(t *testing.T, page string) string {
	t.Helper()
	root := t.TempDir()
	writeFixture(t, root, productRoots())
	pages := append(writeAPIReferenceFixture(t, root), "a")
	navigation, err := json.Marshal(map[string]map[string][]string{"navigation": {"pages": pages}})
	if err != nil {
		t.Fatal(err)
	}
	writeFixture(t, root, map[string]string{
		"charts/langwatch/Chart.yaml":                 "name: langwatch\nversion: 1.0.0\nappVersion: 3.12.0\n",
		"docs/docs.json":                              string(navigation),
		"docs/a.mdx":                                  page,
		"skills/tracing/SKILL.mdx":                    "# Tracing\n\nRun `langwatch trace search --since 1d`.\n",
		"skills/_compiled/cli/tracing/SKILL.md":       "Run `langwatch made-up`.\n",
		"sdks/typescript/cli-commands.json":           `{"":{"flags":[]},"trace":{"flags":[]},"trace search":{"flags":["--since"]},"monitor":{"flags":[]},"monitor results":{"flags":[],"args":1}}`,
		"sdks/typescript/cli-commands.published.json": `{"version":"3.5.0","commands":{"":{"flags":[]},"trace":{"flags":[]},"trace search":{"flags":["--since"]},"monitor":{"flags":[]}}}`,
		"mcp/typescript/tools.json":                   `{"tools":["search_traces"]}`,
		"mcp/typescript/tools.published.json":         `{"version":"3.5.0","tools":["search_traces"]}`,
	})
	return root
}

func run(root string) (int, string) {
	var stdout, stderr bytes.Buffer
	code := Run([]string{"-root", root}, &stdout, &stderr)
	return code, stdout.String() + stderr.String()
}

// @scenario "The check reads the pages, the skills and the lists"
func TestRunHoldsPagesAndSkillsAgainstTheLists(t *testing.T) {
	code, out := run(repoWithSurfaces(t, "Read `langwatch monitor results mon_1`.\n"))
	if code != 1 || !strings.Contains(out, "unreleased-command: docs/a.mdx:1") {
		t.Fatalf("Run() = %d, %q; want the unreleased command on the page reported", code, out)
	}
	if strings.Contains(out, "made-up") {
		t.Errorf("Run() read a compiled skill copy: %q", out)
	}

	code, out = run(repoWithSurfaces(t, "Needs `langwatch` 3.6.0 or later: `langwatch monitor results mon_1`.\n"))
	if code != 0 {
		t.Errorf("Run() = %d, %q; want a page with its version line to pass", code, out)
	}
}

// An absent list must stop the check, not read as "the CLI has no commands".
func TestRunRefusesWithoutTheLists(t *testing.T) {
	root := repoWithSurfaces(t, "body\n")
	if code, out := run(root + "/missing"); code != 2 {
		t.Errorf("Run() on a tree without lists = %d, %q; want 2", code, out)
	}
	var stdout, stderr bytes.Buffer
	if code := Run([]string{"-root", root, "-cli", "nope.json"}, &stdout, &stderr); code != 2 {
		t.Errorf("Run() with a missing command list = %d; want 2", code)
	}
}
