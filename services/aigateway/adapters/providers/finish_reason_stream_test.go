package providers

import (
	"context"
	"testing"
	"time"

	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/stretchr/testify/assert"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// @scenario "A streamed chat on a provider that sends no [DONE] counts the usage that follows finish_reason"
func TestFinishReasonLaneTakesOnlyWhatBifrostSendsToBedrockMantle(t *testing.T) {
	ctx := bfschemas.NewBifrostContext(context.Background(), time.Time{})
	bedrock := domain.Credential{ProviderID: domain.ProviderBedrock}
	mapped := domain.Credential{ProviderID: domain.ProviderBedrock, DeploymentMap: map[string]string{"gpt-4o": "anthropic.claude-3-5-sonnet-20240620-v1:0"}}
	for _, tc := range []struct {
		name  string
		cred  domain.Credential
		req   bfschemas.BifrostChatRequest
		taken bool
	}{
		{"Gemma 4 on Bedrock", bedrock, bfschemas.BifrostChatRequest{Provider: bfschemas.Bedrock, Model: "google.gemma-4-31b-it"}, true},
		{"Cerebras", domain.Credential{ProviderID: domain.ProviderCerebras}, bfschemas.BifrostChatRequest{Provider: bfschemas.Cerebras, Model: "llama-4-scout-17b-16e-instruct"}, true},
		{"Claude on Bedrock", bedrock, bfschemas.BifrostChatRequest{Provider: bfschemas.Bedrock, Model: "anthropic.claude-3-5-sonnet-20240620-v1:0"}, false},
		{"an OpenAI name mapped to Claude on Bedrock", mapped, bfschemas.BifrostChatRequest{Provider: bfschemas.Bedrock, Model: "gpt-4o"}, false},
		{"Gemma 3 on Bedrock", bedrock, bfschemas.BifrostChatRequest{Provider: bfschemas.Bedrock, Model: "google.gemma-3-27b-it"}, false},
		{"OpenAI", domain.Credential{ProviderID: domain.ProviderOpenAI}, bfschemas.BifrostChatRequest{Provider: bfschemas.OpenAI, Model: "gpt-5-mini"}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			assert.Equal(t, tc.taken, usesFinishReasonStreamLane(ctx, tc.cred, &tc.req))
		})
	}
}
