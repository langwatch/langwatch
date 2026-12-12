package chartsigningkey

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/langwatch/langwatch/tools/charts3region"
)

// TestRealChartScopesTheSigningKey renders the real chart, skipping without helm or built
// dependencies; the chart workflow runs cmd/chartsigningkey with both.
func TestRealChartScopesTheSigningKey(t *testing.T) {
	if _, err := exec.LookPath("helm"); err != nil {
		t.Skip("helm is not installed")
	}
	chart, err := filepath.Abs("../../charts/langwatch")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(chart, "charts")); err != nil {
		t.Skip("chart dependencies are not built (helm dependency build charts/langwatch)")
	}
	manifest, err := charts3region.HelmRender(chart)()
	if err != nil {
		t.Fatal(err)
	}
	if err := Check(manifest); err != nil {
		t.Fatal(err)
	}
}

// document renders one Deployment from source whose single container is the one that template
// signs with (the app's or the workers'), or "c" for any other template.
func document(source string, envs ...string) string {
	name := map[string]string{App: Release + "-app", Workers: Release + "-workers"}[source]
	if name == "" {
		name = "c"
	}
	return documentWith(source, name, envs...)
}

func documentWith(source, name string, envs ...string) string {
	var b strings.Builder
	b.WriteString("---\n# Source: langwatch/" + source + "\nkind: Deployment\nspec:\n  template:\n    spec:\n")
	b.WriteString("      containers:\n        - name: " + name + "\n          env:\n")
	for _, env := range envs {
		b.WriteString("            - name: " + env + "\n              valueFrom: { secretKeyRef: { name: s, key: " + env + " } }\n")
	}
	return b.String()
}

// @scenario "Only the app and the workers hold the signing key"
func TestCheck(t *testing.T) {
	scoped := document(App, SigningKey, VerifyKey) + document(Workers, SigningKey, VerifyKey) + document(NLP, VerifyKey)
	cases := []struct {
		name     string
		manifest string
		refusal  string
	}{
		{"app and workers sign, the NLP service verifies", scoped, ""},
		{"a migrate job holding the signing key is refused", scoped + document("templates/app/migrate-pre-roll-job.yaml", SigningKey), "migrate-pre-roll-job.yaml c holds"},
		{"the NLP service holding the signing key is refused", document(App, SigningKey) + document(Workers, SigningKey) + document(NLP, SigningKey, VerifyKey), "langwatch_nlp/deployment.yaml c holds"},
		{"a sidecar in the app's template holding the signing key is refused", scoped + documentWith(App, "log-shipper", SigningKey), "app/deployment.yaml log-shipper holds"},
		{"the workers sidecar in the app's pod signs without a workers Deployment", document(App, SigningKey) + documentWith(App, Release+"-workers", SigningKey) + document(NLP, VerifyKey), ""},
		{"workers without the signing key are refused", document(App, SigningKey) + document(Workers) + document(NLP, VerifyKey), Release + "-workers carries no"},
		{"an NLP service without the verify key is refused", document(App, SigningKey) + document(Workers, SigningKey) + document(NLP), NLP + " carries no"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := Check(tc.manifest)
			if tc.refusal == "" {
				if err != nil {
					t.Fatalf("want accepted, got %v", err)
				}
				return
			}
			if err == nil || !strings.Contains(err.Error(), tc.refusal) {
				t.Fatalf("want refusal containing %q, got %v", tc.refusal, err)
			}
		})
	}
}
