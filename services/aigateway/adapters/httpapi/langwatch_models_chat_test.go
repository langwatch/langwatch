package httpapi

// Binds the gateway scenarios of specs/ai-gateway/langwatch-models-chat-responses.feature: a
// LangWatch key's chat completion or Responses call on a LangWatch model goes to the models
// door, refused by name where the door would not answer it, and any other key keeps its route.

import (
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

const (
	lwChatBody = `{"model":"langwatch/evals-preview","messages":[{"role":"user","content":"hi"}],` +
		`"response_format":{"type":"json_schema","json_schema":{"name":"v","schema":{"type":"object"}}}}`
	lwResponsesBody = `{"model":"langwatch/evals-preview","input":"hi",` +
		`"text":{"format":{"type":"json_schema","name":"v","schema":{"type":"object"}}}}`
)

// @scenario "A LangWatch key's chat completion on a LangWatch model goes to LangWatch"
func TestChat_LangWatchKey_LangWatchModel_GoesToTheModelsDoor(t *testing.T) {
	calls := hostedRouteCall(t, "/v1/chat/completions", lwChatBody)

	require.Len(t, calls, 1)
	assert.Equal(t, domain.HostedModelsChat, calls[0].Operation)
	assert.JSONEq(t, lwChatBody, string(calls[0].Body), "the caller's body reaches the door as it came")
}

// @scenario "A LangWatch key's Responses call on a LangWatch model goes to LangWatch"
func TestResponses_LangWatchKey_LangWatchModel_GoesToTheModelsDoor(t *testing.T) {
	body := `{"model":"langwatch/judge-preview","input":"hi",` +
		`"text":{"format":{"type":"json_schema","name":"v","schema":{"type":"object"}}}}`
	bundle := langWatchKeyBundle()
	bundle.Config.HostedModels = append(bundle.Config.HostedModels,
		domain.HostedModel{ID: "langwatch/judge-preview", OwnedBy: "langwatch"})
	hosted := ok200()
	provider := &countingProvider{}
	router := lwModelsRouter(lwModelsSetup{bundle: bundle, hosted: hosted, provider: provider})

	rec := lwCall(router, http.MethodPost, "/v1/responses", body)

	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Len(t, hosted.calls, 1)
	assert.Equal(t, domain.HostedModelsResponses, hosted.calls[0].Operation)
	assert.Zero(t, provider.count(), "no provider is called")
}

// @scenario "A streamed chat completion or Responses call on a LangWatch model is refused by name"
func TestChatAndResponses_LangWatchModelStream_IsRefusedBeforeTheDoor(t *testing.T) {
	for path, body := range map[string]string{
		"/v1/chat/completions": `{"model":"langwatch/evals-preview","stream":true,"messages":[{"role":"user","content":"hi"}]}`,
		"/v1/responses":        `{"model":"langwatch/evals-preview","stream":true,"input":"hi"}`,
	} {
		hosted := ok200()
		provider := &countingProvider{}
		router := lwModelsRouter(lwModelsSetup{bundle: langWatchKeyBundle(), hosted: hosted, provider: provider})

		rec := lwCall(router, http.MethodPost, path, body)

		assert.Equal(t, string(domain.ErrOperationUnsupported), errorCode(t, rec), "%s: %s", path, rec.Body.String())
		assert.Empty(t, hosted.calls, "%s: LangWatch is not called", path)
		assert.Zero(t, provider.count(), path)
	}
}

// @scenario "A chat completion on a LangWatch model carrying an Idempotency-Key is refused before it runs"
func TestChat_LangWatchModelIdempotencyKey_IsRefusedBeforeTheDoor(t *testing.T) {
	assertIdempotencyKeyRefused(t, "/v1/chat/completions", lwChatBody)
}

// @scenario "A LangWatch key cannot reach a provider model through chat completions or Responses"
func TestChatAndResponses_LangWatchKeyProviderModel_IsRefusedAsModelNotAllowed(t *testing.T) {
	for path, body := range map[string]string{
		"/v1/chat/completions": `{"model":"gpt-5-mini","messages":[{"role":"user","content":"hi"}]}`,
		"/v1/responses":        `{"model":"gpt-5-mini","input":"hi"}`,
	} {
		hosted := ok200()
		provider := &countingProvider{}
		router := lwModelsRouter(lwModelsSetup{bundle: langWatchKeyBundle(), hosted: hosted, provider: provider})

		rec := lwCall(router, http.MethodPost, path, body)

		assert.Equal(t, string(domain.ErrModelNotAllowed), errorCode(t, rec), "%s: %s", path, rec.Body.String())
		assert.Empty(t, hosted.calls, path)
		assert.Zero(t, provider.count(), path)
	}
}

// @scenario "A virtual key's chat completion naming a langwatch model keeps its provider route"
func TestChatAndResponses_VirtualKeyLangWatchPrefix_KeepsItsProviderRoute(t *testing.T) {
	bundle := testBundle()
	bundle.Credentials = append(bundle.Credentials, domain.Credential{
		ID: "cred-langwatch", ProviderID: domain.ProviderLangWatch, APIKey: "lwl-test",
	})
	for _, c := range []struct{ path, body string }{
		{"/v1/chat/completions", `{"model":"langwatch/gpt-5-mini","messages":[{"role":"user","content":"hi"}]}`},
		{"/v1/chat/completions", `{"model":"langwatch/gpt-5-mini","stream":true,"messages":[{"role":"user","content":"hi"}]}`},
		{"/v1/responses", `{"model":"langwatch/gpt-5-mini","input":"hi"}`},
	} {
		hosted := ok200()
		provider := &countingProvider{}
		router := lwModelsRouter(lwModelsSetup{bundle: bundle, hosted: hosted, provider: provider})

		rec := lwCall(router, http.MethodPost, c.path, c.body)

		assert.Empty(t, hosted.calls, "%s %s: the LangWatch models door is not called", c.path, c.body)
		assert.NotEqual(t, string(domain.ErrModelNotAllowed), errorCode(t, rec), "%s: %s", c.path, rec.Body.String())
		assert.NotEqual(t, string(domain.ErrOperationUnsupported), errorCode(t, rec), "%s: %s", c.path, rec.Body.String())
	}
}

// @scenario "The model list shows a tiered price as its tiers"
func TestModelsList_TieredPrice_ListsItsTiers(t *testing.T) {
	below := 8000
	bundle := langWatchKeyBundle()
	bundle.Config.HostedModels = append(bundle.Config.HostedModels, domain.HostedModel{
		ID: "langwatch/judge-preview", OwnedBy: "langwatch",
		Pricing: domain.HostedModelPricing{
			InputPer1MTokensUSD: usd(0.24), OutputPer1MTokensUSD: usd(0), IsAverage: true,
			Tiers: []domain.HostedModelPriceTier{
				{BelowInputTokens: &below, InputPer1MTokensUSD: 0.24, PricingVersion: "2026-11-27.prod-1"},
				{InputPer1MTokensUSD: 1.57, ChargedFrom: "2027-01-01"},
			},
		},
	})

	listed := listModels(t, lwModelsRouter(lwModelsSetup{bundle: bundle, provider: &countingProvider{}}))

	require.Contains(t, listed, "langwatch/judge-preview")
	pricing := listed["langwatch/judge-preview"].Pricing
	assert.InDelta(t, 0.24, pricing["input_per_1m_tokens_usd"], 1e-9)
	assert.Equal(t, []any{
		map[string]any{"below_input_tokens": 8000.0, "input_per_1m_tokens_usd": 0.24, "pricing_version": "2026-11-27.prod-1"},
		map[string]any{"input_per_1m_tokens_usd": 1.57, "charged_from": "2027-01-01"},
	}, pricing["tiers"])
}
