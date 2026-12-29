package docscheck

import (
	"strings"
	"testing"
)

// @scenario "A published list left behind a release is reported"
func TestAPublishedListLeftBehindAReleaseIsReported(t *testing.T) {
	root := repoWithSurfaces(t, "# A\n")
	paths := SurfacePaths{
		CLIPublished: "sdks/typescript/cli-commands.published.json",
		MCPPublished: "mcp/typescript/tools.published.json",
	}
	onNpm := map[string]string{"langwatch": "3.6.0", "@langwatch/mcp-server": "3.5.0"}
	stale, err := StalePublished(root, paths, func(pkg string) (string, error) { return onNpm[pkg], nil })
	if err != nil {
		t.Fatal(err)
	}
	if len(stale) != 1 || !strings.Contains(stale[0], "cli-commands.published.json is for langwatch 3.5.0, npm has 3.6.0") {
		t.Fatalf("want the CLI list named with both versions, got %q", stale)
	}

	onNpm["langwatch"] = "3.5.0"
	stale, err = StalePublished(root, paths, func(pkg string) (string, error) { return onNpm[pkg], nil })
	if err != nil || len(stale) != 0 {
		t.Fatalf("lists that match npm are not stale, got %q, %v", stale, err)
	}
}
