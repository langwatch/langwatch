package httpapi

// Binds specs/ai-gateway/gemini-decisions-endpoint.feature: POST
// /v1beta/decisions through the real Bifrost dispatch, against a local server
// standing in for Google, so the path, the key swap, the base URL and the
// metering are the ones production runs. No call leaves the machine.

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/services/aigateway/app"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

const geminiDecisionsRequest = `{"model":"gemini-decision-2","input":"Release the key to the deploy agent?",` +
	`"questions":{"requester_backs_it":{"type":"noul","instructions":"Does the requester back it?"},` +
	`"release":{"type":"choice","instructions":"Decide.","criteria":{"allow":"release it","deny":"keep it"}}}}`

const geminiDecisionsAnswer = `{"answers":{"requester_backs_it":{"type":"noul","noul":0.8,"confidence":0.8},` +
	`"release":{"type":"choice","choice":"allow","probabilities":{"allow":0.9,"deny":0.1},"confidence":0.9}},` +
	`"usage":{"total_input_tokens":1234,"total_tokens":1234}}`

// geminiCred points the Gemini provider at the stand-in. Google's own base
// URL ends in /v1beta, and the route joins its path to it.
func geminiCred(vendor *decisionsVendor) domain.Credential {
	return domain.Credential{
		ID: "cred-gemini", ProviderID: domain.ProviderGemini, APIKey: "goog-real-provider-key",
		Extra: map[string]string{"base_url": vendor.server.URL + "/v1beta"},
	}
}

func (g *decisionsGateway) postGemini(t *testing.T, body string, headers ...string) *httptest.ResponseRecorder {
	t.Helper()
	return g.postTo(t, "/v1beta/decisions", body, headers...)
}

// @scenario "A Gemini decisions call is relayed and metered"
func TestGeminiDecisions_RelayedAndMetered(t *testing.T) {
	vendor := newDecisionsVendor(t, http.StatusOK, geminiDecisionsAnswer)
	gw := newDecisionsGateway(t, decisionsSetup{vendor: vendor, creds: []domain.Credential{geminiCred(vendor)}})

	rec := gw.postGemini(t, geminiDecisionsRequest)

	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	assert.JSONEq(t, geminiDecisionsAnswer, rec.Body.String(), "the answer reaches the caller as Google wrote it")

	path, auth, body, hits := vendor.snapshot()
	assert.Equal(t, 1, hits)
	assert.Equal(t, "/v1beta/decisions", path)
	assert.Equal(t, "goog-real-provider-key", vendor.googKey(), "the Gemini key replaces the virtual key")
	assert.NotContains(t, auth, "vk-lw-test")
	assert.Equal(t, "gemini-decision-2", gjson.Get(body, "model").String(), "the resolved model goes upstream")
	assert.Equal(t, "noul", gjson.Get(body, "questions.requester_backs_it.type").String(), "the questions go upstream unchanged")

	confirms, fails := gw.spend.settled(t)
	require.Len(t, confirms, 1, "fails: %+v", fails)
	assert.Equal(t, 1234, confirms[0].Usage.PromptTokens)
	assert.Equal(t, 0, confirms[0].Usage.CompletionTokens)
	assert.Equal(t, "gemini-decision-2", confirms[0].Model)
}

// @scenario "The caller may present the virtual key either way the Gemini surface accepts"
func TestGeminiDecisions_BothCredentialSpellingsAreAccepted(t *testing.T) {
	cases := map[string][]string{
		"an x-goog-api-key header": {"Authorization", "", "x-goog-api-key", "vk-lw-test"},
		"a Bearer token":           {"Authorization", "Bearer vk-lw-test"},
	}
	for name, headers := range cases {
		t.Run(name, func(t *testing.T) {
			vendor := newDecisionsVendor(t, http.StatusOK, geminiDecisionsAnswer)
			gw := newDecisionsGateway(t, decisionsSetup{vendor: vendor, creds: []domain.Credential{geminiCred(vendor)}})

			rec := gw.postGemini(t, geminiDecisionsRequest, headers...)

			require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
			_, auth, _, hits := vendor.snapshot()
			assert.Equal(t, 1, hits)
			assert.Equal(t, "goog-real-provider-key", vendor.googKey())
			assert.NotContains(t, auth, "vk-lw-test")
		})
	}
}

// @scenario "A Gemini decisions call is priced from input tokens only"
func TestGeminiDecisions_PricedFromInputTokensOnly(t *testing.T) {
	vendor := newDecisionsVendor(t, http.StatusOK, geminiDecisionsAnswer)
	gw := newDecisionsGateway(t, decisionsSetup{vendor: vendor, creds: []domain.Credential{geminiCred(vendor)}})

	rec := gw.postGemini(t, geminiDecisionsRequest)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

	confirms, _ := gw.spend.settled(t)
	require.Len(t, confirms, 1)
	assert.Equal(t, "gemini-decision-2", confirms[0].Model)
	assert.Equal(t, 1234, confirms[0].Usage.PromptTokens)
	assert.Equal(t, 0, confirms[0].Usage.CompletionTokens, "Google bills no output on a decision")
	assert.Equal(t, 1234, confirms[0].Usage.TotalTokens)
	assert.Equal(t, 0, confirms[0].Usage.CacheReadTokens)
}

// @scenario "An exhausted budget blocks a Gemini decisions call before the provider"
func TestGeminiDecisions_BudgetBlockStopsBeforeTheProvider(t *testing.T) {
	vendor := newDecisionsVendor(t, http.StatusOK, geminiDecisionsAnswer)
	block := &mockBudget{precheckFn: func(context.Context, *domain.Bundle) (domain.BudgetDecision, error) {
		return domain.BudgetDecision{Verdict: domain.BudgetBlock}, nil
	}}
	gw := newDecisionsGateway(t, decisionsSetup{
		vendor: vendor, creds: []domain.Credential{geminiCred(vendor)}, budget: app.WithBudget(block),
	})

	rec := gw.postGemini(t, geminiDecisionsRequest)

	assert.Equal(t, http.StatusPaymentRequired, rec.Code)
	assert.Equal(t, "budget_exceeded", gjson.Get(rec.Body.String(), "error.type").String(), rec.Body.String())
	_, _, _, hits := vendor.snapshot()
	assert.Equal(t, 0, hits, "a blocked call must not reach the provider")
}

// @scenario "A provider error on a Gemini decisions call keeps its status"
func TestGeminiDecisions_ProviderErrorKeepsItsStatus(t *testing.T) {
	const providerError = `{"error":{"code":400,"message":"models/gemini-2.5-flash does not support createDecision","status":"INVALID_ARGUMENT"}}`
	vendor := newDecisionsVendor(t, http.StatusBadRequest, providerError)
	gw := newDecisionsGateway(t, decisionsSetup{vendor: vendor, creds: []domain.Credential{geminiCred(vendor)}})

	rec := gw.postGemini(t, strings.Replace(geminiDecisionsRequest, "gemini-decision-2", "gemini-2.5-flash", 1))

	assert.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	assert.Contains(t, rec.Body.String(), "does not support createDecision")
	confirms, _ := gw.spend.settled(t)
	assert.Empty(t, confirms, "a refused call is not charged")
}

// @scenario "A Gemini decisions call on a key without a Gemini provider is refused"
func TestGeminiDecisions_NonGeminiKeyIsRefused(t *testing.T) {
	cases := map[string]domain.Credential{
		"anthropic": {ID: "cred-anthropic", ProviderID: domain.ProviderAnthropic, APIKey: "sk-ant"},
		"openai":    {ID: "cred-openai", ProviderID: domain.ProviderOpenAI, APIKey: "sk-real-provider-key"},
		"vertex":    {ID: "cred-vertex", ProviderID: domain.ProviderVertex, Extra: map[string]string{"project_id": "p1", "region": "us-central1"}},
	}
	for name, cred := range cases {
		t.Run(name, func(t *testing.T) {
			vendor := newDecisionsVendor(t, http.StatusOK, geminiDecisionsAnswer)
			if cred.Extra == nil {
				cred.Extra = map[string]string{}
			}
			cred.Extra["base_url"] = vendor.server.URL
			gw := newDecisionsGateway(t, decisionsSetup{vendor: vendor, creds: []domain.Credential{cred}})

			rec := gw.postGemini(t, geminiDecisionsRequest)

			assert.GreaterOrEqual(t, rec.Code, 400, rec.Body.String())
			assert.Less(t, rec.Code, 500, rec.Body.String())
			assert.Equal(t, string(domain.ErrProviderNotBound), gjson.Get(rec.Body.String(), "error.type").String(), rec.Body.String())
			assert.Contains(t, gjson.Get(rec.Body.String(), "error.message").String(), `"gemini"`)
			_, _, _, hits := vendor.snapshot()
			assert.Equal(t, 0, hits)
		})
	}
}

// @scenario "A Gemini decisions call naming a model the key does not allow is refused"
func TestGeminiDecisions_ModelOutsideTheAllowlistIsRefused(t *testing.T) {
	vendor := newDecisionsVendor(t, http.StatusOK, geminiDecisionsAnswer)
	gw := newDecisionsGateway(t, decisionsSetup{
		vendor: vendor, creds: []domain.Credential{geminiCred(vendor)}, allow: []string{"gemini/gemini-decision-1"},
	})

	rec := gw.postGemini(t, strings.Replace(geminiDecisionsRequest, "gemini-decision-2", "gemini/gemini-decision-2", 1))

	assert.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	assert.Equal(t, string(domain.ErrModelNotAllowed), gjson.Get(rec.Body.String(), "error.type").String())
	_, _, _, hits := vendor.snapshot()
	assert.Equal(t, 0, hits)
}

// @scenario "A Gemini decisions call with no model is refused"
func TestGeminiDecisions_MissingModelIsRefused(t *testing.T) {
	vendor := newDecisionsVendor(t, http.StatusOK, geminiDecisionsAnswer)
	gw := newDecisionsGateway(t, decisionsSetup{vendor: vendor, creds: []domain.Credential{geminiCred(vendor)}})

	rec := gw.postGemini(t, `{"input":"x","questions":{}}`)

	assert.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	assert.Equal(t, string(domain.ErrMissingModel), gjson.Get(rec.Body.String(), "error.type").String())
	message := gjson.Get(rec.Body.String(), "error.message").String()
	assert.Contains(t, message, "POST /v1beta/decisions")
	assert.Contains(t, message, `"model" field`)
	_, _, _, hits := vendor.snapshot()
	assert.Equal(t, 0, hits)
}

// @scenario "A Gemini decisions span carries usage and cost but no input or answers"
// The span's content rule is pkg/customertracebridge's, by request type; this
// binds the gateway half: the call closes as a decisions span through the Gemini
// credential, with its usage.
func TestGeminiDecisions_SpanIsADecisionsSpanWithUsage(t *testing.T) {
	vendor := newDecisionsVendor(t, http.StatusOK, geminiDecisionsAnswer)
	gw := newDecisionsGateway(t, decisionsSetup{vendor: vendor, creds: []domain.Credential{geminiCred(vendor)}})

	rec := gw.postGemini(t, geminiDecisionsRequest)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

	span := gw.spans.only(t)
	assert.Equal(t, domain.RequestTypeDecisions, span.RequestType)
	assert.Equal(t, "cred-gemini", span.ModelProviderID)
	assert.Equal(t, "gemini-decision-2", span.Model)
	assert.Equal(t, 1234, span.Usage.PromptTokens)
	assert.Equal(t, 0, span.Usage.CompletionTokens)
}

// @scenario "A LangWatch API key cannot reach the Gemini decisions route"
func TestGeminiDecisions_LangWatchKeyIsRefused(t *testing.T) {
	provider := &countingProvider{}
	hosted := &hostedOutage{}
	router := lwModelsRouter(lwModelsSetup{bundle: langWatchKeyBundle(), hosted: hosted, provider: provider})

	req := httptest.NewRequest(http.MethodPost, "/v1beta/decisions", strings.NewReader(geminiDecisionsRequest))
	req.Header.Set("Authorization", "Bearer sk-lw-test")
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)

	assert.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	assert.Equal(t, string(domain.ErrModelNotAllowed), gjson.Get(rec.Body.String(), "error.type").String(), rec.Body.String())
	assert.Equal(t, 0, hosted.calls, "LangWatch is not called")
	assert.Equal(t, 0, provider.count(), "Google is not called")
}
