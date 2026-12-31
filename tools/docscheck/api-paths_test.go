package docscheck

import (
	"bytes"
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"github.com/langwatch/langwatch/pkg/docsscan"
)

const apiReferenceDir = "docs/api-reference/"
const apiSpecFile = apiReferenceDir + openAPIFile

func writeAPIReferenceFixture(t *testing.T, root string) {
	t.Helper()
	aliases := []string{
		"/api/api-keys", "/api/api-keys/{id}", "/api/graphs", "/api/grants", "/api/monitors",
		"/api/slack-connections", "/api/trigger/slack", "/api/triggers", "/api/triggers/{id}",
		"/api/triggers/{id}/disable", "/api/triggers/{id}/enable", "/api/triggers/{id}/fires",
		"/api/triggers/{id}/test-fire",
	}
	paths := map[string]json.RawMessage{"/api/trace/{id}/share": json.RawMessage(`{}`)}
	for _, alias := range aliases {
		paths["/api/v1"+strings.TrimPrefix(alias, "/api")] = json.RawMessage(`{}`)
	}
	data, err := json.Marshal(map[string]any{"paths": paths})
	if err != nil {
		t.Fatal(err)
	}
	writeFixture(t, root, map[string]string{
		apiSpecFile:                      string(data),
		apiReferenceDir + "overview.mdx": "/api/thread/{id}\n/api/scim/v2\n/api/gateway/v1/openapi.json\n" + strings.Join(aliases, "\n"),
	})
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

	var stdout, stderr bytes.Buffer
	if code := Run([]string{"-root", root, "-json"}, &stdout, &stderr); code != 0 {
		t.Fatalf("Run(-json) = %d, %q; want exit 0", code, stderr.String())
	}
	var findings []docsscan.Finding
	if err := json.Unmarshal(stdout.Bytes(), &findings); err != nil {
		t.Fatalf("parse JSON findings: %v", err)
	}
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
	if code := Run([]string{"-root", root, "-api-paths", "-json"}, &stdout, &stderr); code != 0 || stdout.String() != "[]\n" {
		t.Fatalf("Run(-api-paths -json) = %d, stdout %q, stderr %q; want no findings", code, stdout.String(), stderr.String())
	}
}

// @scenario "An unreadable directory or unusable OpenAPI document fails the check"
func TestAPIPathsInvalidInputs(t *testing.T) {
	cases := []struct {
		name  string
		files map[string]string
		want  string
	}{
		{"missing directory", nil, "open docs/api-reference"},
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
