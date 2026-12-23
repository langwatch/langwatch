package app

import (
	"testing"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Spec: specs/self-hosting/connected-services/managed-models-provider.feature
// Which calls an install sends to LangWatch with its licence (ADR-271 d7).

func forwardBundle(slot bool) *domain.Bundle {
	b := &domain.Bundle{}
	if slot {
		b.Credentials = []domain.Credential{{ID: "connect-langwatch", ProviderID: domain.ProviderLangWatch}}
	}
	return b
}

// @scenario "The install's System One call for a LangWatch model is forwarded to LangWatch"
func TestForwardsLangWatchModel(t *testing.T) {
	apiKey := forwardBundle(true)
	apiKey.LangWatchModelsOnly = true
	licence := forwardBundle(true)
	licence.ConnectServices = []string{domain.ConnectServiceManagedModels}

	cases := []struct {
		name   string
		bundle *domain.Bundle
		model  string
		want   bool
	}{
		{"own model with the slot", forwardBundle(true), "langwatch/instant-preview", true},
		{"judge with the slot", forwardBundle(true), "langwatch/judge-preview", true},
		{"own model without the slot", forwardBundle(false), "langwatch/instant-preview", false},
		{"a provider's model under the prefix", forwardBundle(true), "langwatch/gpt-5-mini", false},
		{"PII Redaction", forwardBundle(true), "langwatch/pii-redaction-1", false},
		{"bare own model name", forwardBundle(true), "instant-preview", false},
		{"a LangWatch API key", apiKey, "langwatch/instant-preview", false},
		{"a licence key on Cloud", licence, "langwatch/instant-preview", false},
	}
	for _, c := range cases {
		if got := ForwardsLangWatchModel(c.bundle, c.model); got != c.want {
			t.Errorf("%s: ForwardsLangWatchModel = %v, want %v", c.name, got, c.want)
		}
	}
}
