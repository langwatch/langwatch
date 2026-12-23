package controlplane

import (
	"regexp"
	"sort"
	"strings"
	"testing"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// The install forwards LangWatch's own models by their full name (ADR-271
// decision 7); the names it knows must be the catalogue's, PII Redaction aside.
// Spec: specs/self-hosting/connected-services/managed-models-provider.feature
//
// @scenario "The install knows LangWatch's own models by the catalogue's names"
func TestLangWatchOwnModelsMatchTheCatalogue(t *testing.T) {
	src := readControlPlaneSource(t,
		"modules", "model-provider", "contract", "src", "catalog", "decision-models.ts")

	ids := regexp.MustCompile(`export const LANGWATCH_[A-Z_]+_MODEL_ID\s*=\s*"langwatch/([a-z0-9.-]+)"`).
		FindAllStringSubmatch(src, -1)
	if len(ids) == 0 {
		t.Fatal("decision-models.ts names no LANGWATCH_*_MODEL_ID; the catalogue moved")
	}
	var want []string
	for _, m := range ids {
		if strings.HasPrefix(m[1], "pii-") {
			continue
		}
		want = append(want, m[1])
	}
	got := append([]string{}, domain.LangWatchOwnModels...)
	sort.Strings(want)
	sort.Strings(got)
	if strings.Join(got, ",") != strings.Join(want, ",") {
		t.Errorf("gateway's own models = %v, catalogue's = %v", got, want)
	}
	if domain.IsLangWatchOwnModel("pii-redaction-1") {
		t.Error("PII Redaction must not be forwarded through the licence")
	}
}
