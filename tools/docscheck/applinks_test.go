package docscheck

import (
	"slices"
	"strings"
	"testing"

	"github.com/langwatch/langwatch/pkg/docsscan"
)

// @scenario "Test files and the docs site's own code are not read"
func TestLoadAppLinksSkipsTestsStoriesAndTheDocsSite(t *testing.T) {
	root := t.TempDir()
	const url = `"https://langwatch.ai/docs/gone"`
	writeFixture(t, root, productRoots())
	writeFixture(t, root, map[string]string{
		"modules/a/browser/src/ui/a.tsx":            "const a = " + url + ";\n",
		"enterprise/modules/b/process/src/b.ts":     "\nconst b = " + url + ";\n",
		"services/c/main.go":                        "var c = " + url + "\n",
		"modules/a/browser/src/ui/a.test.tsx":       url,
		"modules/a/browser/src/ui/a.stories.tsx":    url,
		"modules/a/browser/tests/a.ts":              url,
		"modules/a/browser/src/__tests__/a.ts":      url,
		"services/c/main_test.go":                   url,
		"sdks/python/tests/test_c.py":               url,
		"apps/docs/src/lib/site-path.ts":            url,
		"modules/a/node_modules/x/index.js":         url,
		"modules/a/browser/dist/index.js":           url,
		"sdks/python/CHANGELOG.md":                  url,
		"sdks/python/README.md":                     "see " + url,
		"sdks/python/examples/a.ipynb":              url,
		"docs/integration/python/guide.mdx":         url,
		"packages/mail/src/templates/a-mail.tsx":    "url: " + url,
		"sdks/typescript/src/cli/commands/docs.tsx": "x",
	})

	links, err := LoadAppLinks(root, AppLinkRoots)
	if err != nil {
		t.Fatalf("LoadAppLinks() errored: %v", err)
	}
	got := make([]string, 0, len(links))
	for _, found := range links {
		got = append(got, found.File)
	}
	slices.Sort(got)
	want := []string{
		"enterprise/modules/b/process/src/b.ts",
		"modules/a/browser/src/ui/a.tsx",
		"packages/mail/src/templates/a-mail.tsx",
		"sdks/python/README.md",
		"sdks/python/examples/a.ipynb",
		"services/c/main.go",
	}
	if !slices.Equal(got, want) {
		t.Fatalf("LoadAppLinks() read %q, want %q", got, want)
	}
}

func TestLoadReadsHeadingAnchorsPerPage(t *testing.T) {
	root := t.TempDir()
	writeFixture(t, root, map[string]string{
		"charts/langwatch/Chart.yaml": "appVersion: 3.12.0\n",
		"docs/a.mdx":                  "---\ntitle: t\n---\nimport Shared from \"/snippets/shared.mdx\";\n\n## Input mapping\n\n<Shared />\n",
		"docs/snippets/shared.mdx":    "## From the snippet\n",
		"docs/logo/dark.svg":          "<svg/>",
		"docs/docs.json":              `{"navigation":{"groups":[{"group":"G","pages":["a"]}]}}`,
	})
	in, err := Load(root, "docs", "charts/langwatch/Chart.yaml")
	if err != nil {
		t.Fatalf("Load() errored: %v", err)
	}
	if !slices.Equal(in.PageAnchors["a"], []string{"input-mapping", "from-the-snippet"}) {
		t.Errorf("PageAnchors[a] = %q, want the page's heading and the imported snippet's", in.PageAnchors["a"])
	}
	if !slices.Contains(in.SiteAssets, "logo/dark.svg") || slices.Contains(in.SiteAssets, "a.mdx") {
		t.Errorf("SiteAssets = %q, want the published files and no page", in.SiteAssets)
	}
}

// @scenario "Every docs link in the product resolves today"
func TestEveryDocsLinkInTheProductResolves(t *testing.T) {
	const root = "../.."
	in, err := Load(root, "docs", "charts/langwatch/Chart.yaml")
	if err != nil {
		t.Fatalf("Load() errored: %v", err)
	}
	in.AppLinks, err = LoadAppLinks(root, AppLinkRoots)
	if err != nil {
		t.Fatalf("LoadAppLinks() errored: %v", err)
	}
	if len(in.AppLinks) < 100 {
		t.Fatalf("read %d docs links from the product, expected hundreds: the reader is not finding them", len(in.AppLinks))
	}
	var dead []string
	for _, finding := range docsscan.Check(in) {
		if finding.Kind == docsscan.DeadAppLink || finding.Kind == docsscan.DeadAppAnchor {
			dead = append(dead, finding.Where+": "+finding.Problem)
		}
	}
	if len(dead) > 0 {
		t.Fatalf("%d dead docs links in the product:\n%s", len(dead), strings.Join(dead, "\n"))
	}
}

// productRoots gives a fixture every folder AppLinkRoots names.
func productRoots() map[string]string {
	files := map[string]string{}
	for _, dir := range AppLinkRoots {
		if strings.HasSuffix(dir, ".json") {
			files[dir] = "{}"
			continue
		}
		files[dir+"/.keep"] = ""
	}
	for _, dir := range snippetRootsWith("docs") {
		files[dir+"/.keep"] = ""
	}
	return files
}

func TestRunFailsOnADeadProductLink(t *testing.T) {
	root := repoWithSurfaces(t, "## Tokens\n")
	writeFixture(t, root, map[string]string{
		"modules/x/browser/src/ui/x.tsx": "\nconst a = \"https://langwatch.ai/docs/a#tokens\";\nconst b = \"https://langwatch.ai/docs/gone\";\n",
	})
	code, out := run(root)
	if code != 1 || !strings.Contains(out, "dead-app-link: modules/x/browser/src/ui/x.tsx:3") {
		t.Fatalf("Run() = %d, %q; want exit 1 naming the dead link's file and line", code, out)
	}
	if strings.Contains(out, "x.tsx:2") {
		t.Errorf("Run() reported the link that resolves: %q", out)
	}
}

func TestLoadAppLinksRefusesAMissingRoot(t *testing.T) {
	root := t.TempDir()
	writeFixture(t, root, map[string]string{"modules/.keep": ""})
	if _, err := LoadAppLinks(root, []string{"modules", "renamed"}); err == nil {
		t.Fatal("LoadAppLinks() accepted a listed folder that does not exist; a rename would drop its links unseen")
	}
}

func TestLoadAppLinksReadsAConstantImportedFromAnotherFile(t *testing.T) {
	root := t.TempDir()
	writeFixture(t, root, map[string]string{
		"modules/a/model.ts":   `export const GUIDE_HREF = "https://langwatch.ai/docs/features/braids";` + "\n",
		"modules/a/ui/view.ts": "const h = `${GUIDE_HREF}#signing`;\n",
		"modules/b/x.ts":       `const DOCS = "https://langwatch.ai/docs/one";` + "\n",
		"modules/c/y.ts":       `const DOCS = "https://langwatch.ai/docs/two";` + "\n",
		"modules/d/z.ts":       "const z = `${DOCS}/three`;\n",
	})
	links, err := LoadAppLinks(root, []string{"modules"})
	if err != nil {
		t.Fatal(err)
	}
	got := []string{}
	for _, found := range links {
		got = append(got, found.File+" "+found.Target)
	}
	if !slices.Contains(got, "modules/a/ui/view.ts /features/braids#signing") {
		t.Errorf("links = %q, want the imported constant joined to its fragment", got)
	}
	for _, found := range got {
		if strings.HasPrefix(found, "modules/d/") {
			t.Errorf("read %q through DOCS, which two files set to different addresses", found)
		}
	}
}
