package docscheck

import (
	"bytes"
	"os"
	"path/filepath"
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

// @scenario "An Authorization header that sends a bare key is reported"
func TestRunReportsABareKeyInADocsSnippet(t *testing.T) {
	root := repoWithSurfaces(t, "import Shared from \"/snippets/shared.mdx\";\n\n<Shared />\n")
	writeFixture(t, root, map[string]string{
		"docs/snippets/shared.mdx": "```java\n.addHeader(\"Authorization\", System.getenv(\"LANGWATCH_API_KEY\"))\n```\n",
	})

	code, out := run(root)
	if code != 1 || !strings.Contains(out, "bare-authorization-key: docs/snippets/shared.mdx:2") {
		t.Fatalf("Run() = %d, %q; want the docs snippet reported at its own line", code, out)
	}
}

// @scenario "An Authorization header that sends a bare key is reported"
func TestRunReadsTheSnippetsOfTheDocsFolderItIsGiven(t *testing.T) {
	root := repoWithSurfaces(t, "## A\n")
	if err := os.Rename(filepath.Join(root, "docs"), filepath.Join(root, "manual")); err != nil {
		t.Fatal(err)
	}
	writeFixture(t, root, map[string]string{
		"manual/snippets/shared.mdx": "```yaml\nheaders:\n  Authorization: ${LANGWATCH_API_KEY}\n```\n",
	})

	var stdout, stderr bytes.Buffer
	code := Run([]string{"-root", root, "-docs", "manual"}, &stdout, &stderr)
	out := stdout.String() + stderr.String()
	if code != 1 || !strings.Contains(out, "bare-authorization-key: manual/snippets/shared.mdx:3") {
		t.Fatalf("Run(-docs manual) = %d, %q; want the snippet under manual reported", code, out)
	}
}

func TestASnippetFolderTheCheckoutLacksIsAnError(t *testing.T) {
	if _, err := LoadSnippetAuthorizationKeys(t.TempDir(), SnippetRoots); err == nil {
		t.Fatal("LoadSnippetAuthorizationKeys() read no folders and returned no error")
	}
}
