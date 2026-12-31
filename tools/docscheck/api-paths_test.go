package docscheck

import (
	"bytes"
	"encoding/json"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/langwatch/langwatch/pkg/docsscan"
)

const apiReferenceDir = "docs/api-reference/"
const apiSpecFile = apiReferenceDir + openAPIFile

// Seed the fixture with path mentions and their OpenAPI targets from the site.
// Keep file-scoped mentions on their original pages and omit the surrounding prose.
func writeAPIReferenceFixture(t *testing.T, root string) []string {
	t.Helper()
	site, err := loadAPIPaths("../..", "docs")
	if err != nil {
		t.Fatal(err)
	}
	paths := make(map[string]json.RawMessage, len(site.Paths))
	for _, path := range site.Paths {
		paths[path] = json.RawMessage(`{}`)
	}
	data, err := json.Marshal(map[string]map[string]json.RawMessage{"paths": paths})
	if err != nil {
		t.Fatal(err)
	}

	files := map[string]string{apiSpecFile: string(data)}
	var slugs []string
	for _, ref := range site.Refs {
		if _, exists := files[ref.File]; !exists {
			slug := strings.TrimPrefix(ref.File, "docs/")
			slugs = append(slugs, strings.TrimSuffix(slug, filepath.Ext(slug)))
		}
		mention := ref.Path
		if ref.Host != "" {
			mention = "https://" + ref.Host + mention
		}
		files[ref.File] += "`" + mention + "`\n"
	}
	writeFixture(t, root, files)
	return slugs
}

// @scenario "The default check reports handwritten API path drift in text and JSON"
func TestAPIPathsDefaultCLI(t *testing.T) {
	root := repoWithSurfaces(t, "body\n")
	const page = apiReferenceDir + "nested/overview.md"
	writeFixture(t, root, map[string]string{page: "# Overview\n\nPOST /api/v1/trace/{id}/share\n"})
	code, out := run(root)
	if code != 1 || !strings.Contains(out, "unknown-api-path: "+page+":3") || !strings.Contains(out, apiSpecFile) {
		t.Fatalf("Run() = %d, %q; want exit 1 with the path finding", code, out)
	}

	findings := docscheckJSON(t, root)
	if !slices.ContainsFunc(findings, func(finding docsscan.Finding) bool {
		return finding.Kind == docsscan.UnknownAPIPath && finding.Where == page+":3" &&
			strings.Contains(finding.Problem, "/api/v1/trace/{id}/share")
	}) {
		t.Errorf("JSON findings lack the invalid API path: %+v", findings)
	}
}

// @scenario "The API path check can run by itself"
func TestAPIPathsFocusedCLI(t *testing.T) {
	root := t.TempDir()
	writeAPIReferenceFixture(t, root)
	writeFixture(t, root, map[string]string{
		apiReferenceDir + "nested/overview.md":   "# Sharing\nPOST /api/trace/{traceId}/share\n",
		apiReferenceDir + "nested/generated.mdx": "---\nopenapi: 'GET /api/unknown'\n---\nSee /api/also-unknown.",
	})
	var stdout, stderr bytes.Buffer
	if code := Run([]string{"-root", root, "-api-paths"}, &stdout, &stderr); code != 0 ||
		stderr.Len() != 0 || !strings.Contains(stdout.String(), "API path references checked") {
		t.Fatalf("Run(-api-paths) = %d, stdout %q, stderr %q; want a clean check", code, stdout.String(), stderr.String())
	}
	if findings := docscheckJSON(t, root, "-api-paths"); len(findings) != 0 {
		t.Errorf("Run(-api-paths -json) reported findings: %+v", findings)
	}
}

// @scenario "The focused check reports an unknown path outside the API reference"
func TestAPIPathsOutsideReferenceCLI(t *testing.T) {
	root := t.TempDir()
	const page = "docs/ai-governance/api.mdx"
	writeFixture(t, root, map[string]string{
		apiSpecFile:                       `{"paths":{"/api/v1/traces/search":{}}}`,
		page:                              "# Governance\n\nAuth is the same as `/api/v1/trace/*`.\n",
		"docs/ai-governance/generated.md": "---\nopenapi: 'GET /api/unknown'\n---\nSee /api/also-unknown.\n",
	})
	var stdout, stderr bytes.Buffer
	if code := Run([]string{"-root", root, "-api-paths"}, &stdout, &stderr); code != 1 ||
		!strings.Contains(stderr.String(), "unknown-api-path: "+page+":3") ||
		!strings.Contains(stderr.String(), "/api/v1/trace/* is missing from "+apiSpecFile) {
		t.Fatalf("Run(-api-paths) = %d, stdout %q, stderr %q; want exit 1 with the unknown path at %s:3", code, stdout.String(), stderr.String(), page)
	}

	var locations []string
	for _, finding := range docscheckJSON(t, root, "-api-paths") {
		if finding.Kind == docsscan.UnknownAPIPath {
			locations = append(locations, finding.Where)
		}
	}
	if !slices.Equal(locations, []string{page + ":3"}) {
		t.Errorf("unknown paths reported at %q, want only %s:3", locations, page)
	}
}

func docscheckJSON(t *testing.T, root string, flags ...string) []docsscan.Finding {
	t.Helper()
	var stdout, stderr bytes.Buffer
	args := append([]string{"-root", root, "-json"}, flags...)
	if code := Run(args, &stdout, &stderr); code != 0 {
		t.Fatalf("Run(%v) = %d, stderr %q; want exit 0", flags, code, stderr.String())
	}
	var findings []docsscan.Finding
	if err := json.Unmarshal(stdout.Bytes(), &findings); err != nil {
		t.Fatalf("parse JSON findings: %v", err)
	}
	return findings
}

// @scenario "An unreadable directory or unusable OpenAPI document fails the check"
func TestAPIPathsInvalidInputs(t *testing.T) {
	cases := []struct {
		name  string
		files map[string]string
		want  string
	}{
		{"missing directory", nil, "open docs:"},
		{"missing OpenAPI", map[string]string{apiReferenceDir + "overview.mdx": "Examples"}, "read " + apiSpecFile},
		{"invalid JSON", map[string]string{apiSpecFile: "{"}, "parse " + apiSpecFile},
		{"invalid paths", map[string]string{apiSpecFile: `{"paths":[]}`}, "parse " + apiSpecFile},
		{"invalid path item", map[string]string{apiSpecFile: `{"paths":{"/api/example":null}}`}, "invalid path item"},
		{"missing paths", map[string]string{apiSpecFile: `{"openapi":"3.1.0"}`}, "has no paths"},
		{"empty paths", map[string]string{apiSpecFile: `{"paths":{}}`}, "has no paths"},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			root := t.TempDir()
			writeFixture(t, root, test.files)
			var stdout, stderr bytes.Buffer
			code := Run([]string{"-root", root, "-api-paths", "-json"}, &stdout, &stderr)
			if code != 2 || !strings.Contains(stderr.String(), test.want) || stdout.Len() != 0 {
				t.Errorf("Run() = %d, stdout %q, stderr %q; want exit 2 naming %q", code, stdout.String(), stderr.String(), test.want)
			}
		})
	}
}
