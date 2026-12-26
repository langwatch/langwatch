package providers

import (
	"context"
	"testing"
	"time"

	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Bifrost leaves the provider empty when a model name carries no prefix, so
// each builder has to state the one the virtual key resolved to.
//
// @scenario "A model name with no provider prefix goes to the virtual key's provider"
func TestUnprefixedModelKeepsTheVirtualKeysProvider(t *testing.T) {
	const model = "some-model"
	const chatBody = `{"model":"some-model","messages":[{"role":"user","content":"hi"}]}`
	builders := map[string]func(context.Context, bfschemas.ModelProvider) (bfschemas.ModelProvider, string, error){
		"chat": func(ctx context.Context, provider bfschemas.ModelProvider) (bfschemas.ModelProvider, string, error) {
			req, _, err := buildChatRequest(ctx, &domain.Request{Type: domain.RequestTypeChat, Body: []byte(chatBody)}, provider, model)
			if err != nil {
				return "", "", err
			}
			return req.Provider, req.Model, nil
		},
		"messages": func(ctx context.Context, provider bfschemas.ModelProvider) (bfschemas.ModelProvider, string, error) {
			req, err := buildMessagesResponsesRequest(bfschemas.NewBifrostContext(ctx, time.Time{}),
				&domain.Request{Type: domain.RequestTypeMessages, Body: []byte(chatBody)}, provider, model)
			if err != nil {
				return "", "", err
			}
			return req.Provider, req.Model, nil
		},
		"responses": func(ctx context.Context, provider bfschemas.ModelProvider) (bfschemas.ModelProvider, string, error) {
			req, err := buildResponsesRequest(bfschemas.NewBifrostContext(ctx, time.Time{}), translatedResponses{
				req:      &domain.Request{Type: domain.RequestTypeResponses, Body: []byte(`{"model":"some-model","input":"hi"}`)},
				provider: provider, model: model,
			})
			if err != nil {
				return "", "", err
			}
			return req.Provider, req.Model, nil
		},
		"embeddings": func(_ context.Context, provider bfschemas.ModelProvider) (bfschemas.ModelProvider, string, error) {
			req, err := buildEmbeddingRequest(&domain.Request{Type: domain.RequestTypeEmbeddings, Body: []byte(`{"model":"some-model","input":"hi"}`)}, provider, model)
			if err != nil {
				return "", "", err
			}
			return req.Provider, req.Model, nil
		},
	}
	for route, build := range builders {
		for _, id := range []domain.ProviderID{
			domain.ProviderOpenAI, domain.ProviderAnthropic, domain.ProviderAzure, domain.ProviderBedrock, domain.ProviderVertex,
			domain.ProviderGemini, domain.ProviderMistral, domain.ProviderDeepSeek, domain.ProviderCustom,
		} {
			t.Run(route+" to "+string(id), func(t *testing.T) {
				want := mapProvider(domain.Credential{ProviderID: id})
				provider, gotModel, err := build(context.Background(), want)
				require.NoError(t, err)
				assert.Equal(t, want, provider)
				assert.Equal(t, model, gotModel)
			})
		}
	}
}
