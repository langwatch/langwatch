package docscheck

import (
	"strings"
	"testing"
)

// @scenario "An Authorization header that sends a bare key is reported"
func TestRunReportsABareKeyInAPageAndASnippet(t *testing.T) {
	root := repoWithSurfaces(t, "```yaml\nheaders:\n  Authorization: ${LANGWATCH_API_KEY}\n```\n")
	writeFixture(t, root, map[string]string{
		SnippetRoots[0] + "/java/springai.snippet.yaml": "headers:\n  Authorization: ${LANGWATCH_API_KEY} # +\n",
		SnippetRoots[1] + "/java/springai.snippet.yaml": "headers:\n  Authorization: Bearer ${LANGWATCH_API_KEY} # +\n",
	})

	code, out := run(root)
	if code != 1 ||
		!strings.Contains(out, "bare-authorization-key: docs/a.mdx:3") ||
		!strings.Contains(out, "bare-authorization-key: "+SnippetRoots[0]+"/java/springai.snippet.yaml:2") {
		t.Fatalf("Run() = %d, %q; want the page and the first snippet reported", code, out)
	}
	if strings.Contains(out, SnippetRoots[1]) {
		t.Errorf("Run() reported the snippet that already sends Bearer: %q", out)
	}
}

func TestASnippetFolderTheCheckoutLacksIsAnError(t *testing.T) {
	if _, err := LoadSnippetAuthorizationKeys(t.TempDir(), SnippetRoots); err == nil {
		t.Fatal("LoadSnippetAuthorizationKeys() read no folders and returned no error")
	}
}
