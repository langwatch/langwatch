package providers

import (
	"context"
	"testing"

	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Spec: specs/ai-gateway/bedrock-platform-residency.feature

func platformBedrock(region string) domain.Credential {
	extra := map[string]string{"access_key": "AKIA", "secret_key": "secret"}
	if region != "" {
		extra["region"] = region
	}
	return domain.Credential{ID: "platform-bedrock", ProviderID: domain.ProviderBedrock, Extra: extra}
}

func residencyGap(cred domain.Credential, model string, allowed ...string) error {
	return credentialGap(context.Background(), credentialTarget{
		cred:                  cred,
		provider:              bfschemas.Bedrock,
		model:                 model,
		allowedBedrockRegions: allowed,
	})
}

func requireResidencyRefusal(t *testing.T, err error) {
	t.Helper()
	require.Error(t, err)
	var e herr.E
	require.ErrorAs(t, err, &e)
	assert.Equal(t, domain.ErrProviderConfigInvalid, e.Code)
	assert.NotEmpty(t, e.Meta["message"])
}

// @scenario "A platform Bedrock credential with no region is refused"
func TestBedrockResidency_PlatformCredentialWithoutRegionIsRefused(t *testing.T) {
	requireResidencyRefusal(t, residencyGap(platformBedrock(""), "anthropic.claude-sonnet-4"))
}

// @scenario "A customer's Bedrock credential is never bound by the platform's residency"
func TestBedrockResidency_CustomerCredentialIsNotBound(t *testing.T) {
	customer := platformBedrock("")
	customer.ID = "mp_customer"
	require.NoError(t, residencyGap(customer, "us.anthropic.claude-sonnet-4", "eu-central-1"))

	customer.Extra["region"] = "us-east-1"
	require.NoError(t, residencyGap(customer, "us.anthropic.claude-sonnet-4", "eu-central-1"))
}

// @scenario "With allowed regions a platform credential in another region is refused"
func TestBedrockResidency_PlatformCredentialOutsideAllowedRegionsIsRefused(t *testing.T) {
	requireResidencyRefusal(t, residencyGap(platformBedrock("us-east-1"), "anthropic.claude-sonnet-4", "eu-central-1"))
}

// @scenario "With allowed regions only models that stay inside them are sent"
func TestBedrockResidency_ModelsRoutedOutsideAllowedRegionsAreRefused(t *testing.T) {
	cred := platformBedrock("eu-central-1")
	for _, model := range []string{
		"us.anthropic.claude-sonnet-4",
		"global.anthropic.claude-sonnet-4",
		"apac.anthropic.claude-sonnet-4",
		"bedrock/us.anthropic.claude-sonnet-4",
		"arn:aws:bedrock:us-east-1:123:application-inference-profile/abc",
	} {
		t.Run(model, func(t *testing.T) {
			requireResidencyRefusal(t, residencyGap(cred, model, "eu-central-1", "eu-west-1"))
		})
	}
}

// @scenario "With allowed regions only models that stay inside them are sent"
func TestBedrockResidency_EUModelsInsideAllowedRegionsAreSent(t *testing.T) {
	cred := platformBedrock("eu-central-1")
	for _, model := range []string{
		"eu.anthropic.claude-sonnet-4",
		"anthropic.claude-sonnet-4",
		"arn:aws:bedrock:eu-west-1:123:application-inference-profile/abc",
	} {
		t.Run(model, func(t *testing.T) {
			require.NoError(t, residencyGap(cred, model, "eu-central-1", "eu-west-1"))
		})
	}
}

// @scenario "With allowed regions only models that stay inside them are sent"
func TestBedrockResidency_DeploymentMappedModelIsChecked(t *testing.T) {
	cred := platformBedrock("eu-central-1")
	cred.DeploymentMap = map[string]string{"claude-sonnet-4": "us.anthropic.claude-sonnet-4"}
	requireResidencyRefusal(t, residencyGap(cred, "claude-sonnet-4", "eu-central-1"))
}

// @scenario "Without allowed regions a platform credential with a region is sent"
func TestBedrockResidency_NoAllowedRegionsBoundsNothingButTheRegion(t *testing.T) {
	require.NoError(t, residencyGap(platformBedrock("us-east-1"), "us.anthropic.claude-sonnet-4"))
}
