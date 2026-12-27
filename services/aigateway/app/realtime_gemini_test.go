package app

import (
	"testing"

	"github.com/stretchr/testify/assert"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

func TestGeminiAPICredentialsLeaveOutGoogleCloudKeys(t *testing.T) {
	t.Parallel()
	cloud := domain.Credential{ID: "cloud", ProviderID: domain.ProviderGemini,
		Extra: map[string]string{"project_id": "acme", "region": "europe-west4"}}
	studio := domain.Credential{ID: "studio", ProviderID: domain.ProviderGemini}

	assert.Equal(t, []domain.Credential{studio}, geminiAPICredentials([]domain.Credential{cloud, studio}))
	assert.Empty(t, geminiAPICredentials([]domain.Credential{cloud}))
}
