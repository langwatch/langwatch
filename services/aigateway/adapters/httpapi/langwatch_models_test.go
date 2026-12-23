package httpapi

// Binds specs/ai-gateway/langwatch-models-catalogue.feature, the route-level
// scenarios of systemone-langwatch-models.feature and the provider-model refusal of
// langwatch-models-api-key-door.feature: a LangWatch key lists and calls
// LangWatch's own models through the hosted lane, and nothing else.

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/pkg/health"
	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/adapters/modelresolver"
	"github.com/langwatch/langwatch/services/aigateway/app"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

func usd(v float64) *float64 { return &v }

// langWatchKeyBundle is what a LangWatch key resolves to. It still carries an
// OpenAI slot, so a refusal of a provider model is the policy and not a
// missing credential.
func langWatchKeyBundle() *domain.Bundle {
	below := 8000
	b := testBundle()
	b.LangWatchModelsOnly = true
	b.Config.HostedModels = []domain.HostedModel{
		{ID: "langwatch/instant-preview", Aliases: []string{"langwatch/instant-evals"}, OwnedBy: "langwatch",
			Pricing: domain.HostedModelPricing{InputPer1MTokensUSD: usd(0.0546), OutputPer1MTokensUSD: usd(0)}},
		{ID: "langwatch/evals-preview", OwnedBy: "langwatch",
			Pricing: domain.HostedModelPricing{InputPer1MTokensUSD: usd(0.37), OutputPer1MTokensUSD: usd(0),
				IsAverage: true, PricingVersion: "2026-11-27.prod-1"}},
		{ID: "langwatch/judge-preview", OwnedBy: "langwatch",
			Pricing: domain.HostedModelPricing{
				InputPer1MTokensUSD: usd(0.24), OutputPer1MTokensUSD: usd(0), IsAverage: true,
				Tiers: []domain.HostedModelPriceTier{
					{BelowInputTokens: &below, InputPer1MTokensUSD: 0.24, PricingVersion: "2026-11-27.prod-1"},
					{InputPer1MTokensUSD: 1.57, ChargedFrom: "2027-01-01"},
				},
			}},
		{ID: "langwatch/pii-redaction-1", OwnedBy: "langwatch",
			Pricing: domain.HostedModelPricing{Per1MCharactersUSD: usd(0.5)}},
	}
	return b
}

// countingProvider stands in for every model provider and counts what reached it.
type countingProvider struct {
	mu        sync.Mutex
	hits      int
	providers []domain.ProviderID
}

func (c *countingProvider) mock() *mockProvider {
	return &mockProvider{
		dispatchFn: func(_ context.Context, _ *domain.Request, cred domain.Credential) (*domain.Response, error) {
			c.mu.Lock()
			defer c.mu.Unlock()
			c.hits++
			c.providers = append(c.providers, cred.ProviderID)
			return successResponse(), nil
		},
		listFn: func(context.Context, []domain.Credential) ([]domain.Model, []domain.ModelDiscoveryGap, error) {
			return []domain.Model{{ID: "gpt-5-mini", ProviderID: domain.ProviderOpenAI}}, nil, nil
		},
	}
}

// dispatchedTo is the provider of each credential a call was dispatched on, in order.
func (c *countingProvider) dispatchedTo() []domain.ProviderID {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]domain.ProviderID(nil), c.providers...)
}

func (c *countingProvider) count() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.hits
}

// hostedOutage is a control plane whose LangWatch models door does not answer.
type hostedOutage struct{ calls int }

func (h *hostedOutage) CallHostedService(ctx context.Context, _ domain.HostedServiceRequest) (domain.HostedServiceResponse, error) {
	h.calls++
	return domain.HostedServiceResponse{}, herr.New(ctx, domain.ErrHostedServiceUnavailable, nil)
}

type lwModelsSetup struct {
	bundle   *domain.Bundle
	hosted   app.HostedServices
	provider *countingProvider
	spend    *spendLedger
}

func lwModelsRouter(setup lwModelsSetup) http.Handler {
	opts := []app.Option{
		app.WithAuth(&mockAuth{resolveFn: func(context.Context, string) (*domain.Bundle, error) {
			return setup.bundle, nil
		}}),
		app.WithModels(modelresolver.New()),
		app.WithLogger(zap.NewNop()),
	}
	if setup.provider != nil {
		opts = append(opts, app.WithProviders(setup.provider.mock()))
	}
	if setup.hosted != nil {
		opts = append(opts, app.WithHostedServices(setup.hosted))
	}
	if setup.spend != nil {
		opts = append(opts, app.WithSpend(setup.spend))
	}
	return buildRouter(opts...)
}

func lwCall(router http.Handler, method, path, body string, headers ...string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set("Authorization", "Bearer sk-lw-test")
	req.Header.Set("Content-Type", "application/json")
	for i := 0; i+1 < len(headers); i += 2 {
		req.Header.Set(headers[i], headers[i+1])
	}
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	return rec
}

func errorCode(t *testing.T, rec *httptest.ResponseRecorder) string {
	t.Helper()
	var env struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &env)
	return env.Error.Code
}

type listedModel struct {
	ID      string         `json:"id"`
	OwnedBy string         `json:"owned_by"`
	Pricing map[string]any `json:"pricing"`
}

func listModels(t *testing.T, router http.Handler) map[string]listedModel {
	t.Helper()
	rec := lwCall(router, http.MethodGet, "/v1/models", "")
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var list struct {
		Data []listedModel `json:"data"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &list))
	byID := make(map[string]listedModel, len(list.Data))
	for _, m := range list.Data {
		byID[m.ID] = m
	}
	return byID
}

func ok200() *hostedControlPlane {
	return &hostedControlPlane{answer: domain.HostedServiceResponse{StatusCode: 200, Body: []byte(`{"ok":true}`)}}
}

const systemOneBody = `{"model":"langwatch/instant-preview","text":"Release the key?",` +
	`"questions":[{"id":"q1","kind":"yes_no","question":"Is it safe?"}]}`

// @scenario "The model list shows the LangWatch models a LangWatch key can call, with their prices"
func TestModelsList_LangWatchKey_ShowsTheHostedModelsWithTheirPrices(t *testing.T) {
	listed := listModels(t, lwModelsRouter(lwModelsSetup{bundle: langWatchKeyBundle(), provider: &countingProvider{}}))

	for _, id := range []string{"langwatch/instant-preview", "langwatch/evals-preview", "langwatch/judge-preview", "langwatch/pii-redaction-1"} {
		require.Contains(t, listed, id)
		assert.Equal(t, "langwatch", listed[id].OwnedBy, id)
	}
	assert.Equal(t, map[string]any{"input_per_1m_tokens_usd": 0.0546, "output_per_1m_tokens_usd": 0.0, "is_average": false},
		listed["langwatch/instant-preview"].Pricing)
	assert.InDelta(t, 0.37, listed["langwatch/evals-preview"].Pricing["input_per_1m_tokens_usd"], 1e-9)
	assert.InDelta(t, 0.0, listed["langwatch/evals-preview"].Pricing["output_per_1m_tokens_usd"], 1e-9)
	assert.Equal(t, map[string]any{"per_1m_characters_usd": 0.5, "is_average": false}, listed["langwatch/pii-redaction-1"].Pricing)
	judge := listed["langwatch/judge-preview"].Pricing
	assert.InDelta(t, 0.24, judge["input_per_1m_tokens_usd"], 1e-9)
	assert.Equal(t, []any{
		map[string]any{"below_input_tokens": 8000.0, "input_per_1m_tokens_usd": 0.24, "pricing_version": "2026-11-27.prod-1"},
		map[string]any{"input_per_1m_tokens_usd": 1.57, "charged_from": "2027-01-01"},
	}, judge["tiers"])
}

// @scenario "The model list marks the Evals price as an average"
func TestModelsList_LangWatchKey_MarksTheEvalsPriceAsAnAverage(t *testing.T) {
	listed := listModels(t, lwModelsRouter(lwModelsSetup{bundle: langWatchKeyBundle(), provider: &countingProvider{}}))

	evals := listed["langwatch/evals-preview"].Pricing
	assert.Equal(t, true, evals["is_average"])
	assert.Equal(t, "2026-11-27.prod-1", evals["pricing_version"])
	assert.Equal(t, false, listed["langwatch/instant-preview"].Pricing["is_average"])
}

// @scenario "The model list shows the old Instant id as an alias"
func TestModelsList_LangWatchKey_ShowsTheOldInstantIDAsAnAlias(t *testing.T) {
	listed := listModels(t, lwModelsRouter(lwModelsSetup{bundle: langWatchKeyBundle(), provider: &countingProvider{}}))

	require.Contains(t, listed, "langwatch/instant-evals")
	require.Contains(t, listed, "langwatch/instant-preview")
	assert.NotEmpty(t, listed["langwatch/instant-evals"].Pricing)
	assert.Equal(t, listed["langwatch/instant-preview"].Pricing, listed["langwatch/instant-evals"].Pricing)
}

// @scenario "Every LangWatch model in the list can be called with the same key"
func TestModelsList_EveryListedModelIsCallableWithTheSameKey(t *testing.T) {
	hosted := ok200()
	router := lwModelsRouter(lwModelsSetup{bundle: langWatchKeyBundle(), hosted: hosted, provider: &countingProvider{}})
	listed := listModels(t, router)
	require.GreaterOrEqual(t, len(listed), 3, "a LangWatch key lists the hosted models")

	for id := range listed {
		path, body := "/v1/systemone", strings.Replace(systemOneBody, "langwatch/instant-preview", id, 1)
		if strings.HasPrefix(id, "langwatch/pii-") {
			path, body = "/v1/pii/redact", `{"text":"Call Ada on 555-0100"}`
		}
		rec := lwCall(router, http.MethodPost, path, body)
		assert.Equal(t, http.StatusOK, rec.Code, "%s on %s: %s", id, path, rec.Body.String())
		assert.NotEqual(t, string(domain.ErrModelNotAllowed), errorCode(t, rec), id)
	}
}

// @scenario "The model list hides LangWatch models from a virtual key"
func TestModelsList_VirtualKey_HidesTheHostedModels(t *testing.T) {
	hostedList := listModels(t, lwModelsRouter(lwModelsSetup{bundle: langWatchKeyBundle(), provider: &countingProvider{}}))
	require.Contains(t, hostedList, "langwatch/instant-preview", "the hosted list a LangWatch key sees")

	listed := listModels(t, lwModelsRouter(lwModelsSetup{bundle: testBundle(), provider: &countingProvider{}}))
	for id := range hostedList {
		if strings.HasPrefix(id, "langwatch/") {
			assert.NotContains(t, listed, id)
		}
	}
}

// @scenario "A messages call naming a LangWatch model is refused by name"
func TestMessages_LangWatchModel_IsRefusedAsOperationUnsupported(t *testing.T) {
	provider := &countingProvider{}
	router := lwModelsRouter(lwModelsSetup{bundle: langWatchKeyBundle(), provider: provider})

	rec := lwCall(router, http.MethodPost, "/v1/messages",
		`{"model":"langwatch/evals-preview","max_tokens":10,"messages":[{"role":"user","content":"hi"}]}`)

	assert.Equal(t, string(domain.ErrOperationUnsupported), errorCode(t, rec), rec.Body.String())
	assert.Contains(t, rec.Body.String(), "/v1/chat/completions", "the refusal names the routes that answer it")
	assert.Zero(t, provider.count(), "no provider receives the call")
}

// supports: "A LangWatch key's chat completion on a LangWatch model goes to LangWatch"
func TestChat_LangWatchModel_GzipBody_GoesToTheModelsDoor(t *testing.T) {
	provider := &countingProvider{}
	hosted := ok200()
	router := lwModelsRouter(lwModelsSetup{bundle: langWatchKeyBundle(), hosted: hosted, provider: provider})
	var compressed bytes.Buffer
	zw := gzip.NewWriter(&compressed)
	// Long and repetitive, so gzip compresses it instead of storing it verbatim.
	content := strings.Repeat("hello ", 200)
	_, err := zw.Write([]byte(`{"model":"langwatch/evals-preview","messages":[{"role":"user","content":"` + content + `"}]}`))
	require.NoError(t, err)
	require.NoError(t, zw.Close())

	rec := lwCall(router, http.MethodPost, "/v1/chat/completions", compressed.String(),
		"Content-Encoding", "gzip")

	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Len(t, hosted.calls, 1, "the door gets the decoded body")
	assert.Contains(t, string(hosted.calls[0].Body), `"langwatch/evals-preview"`)
	assert.Zero(t, provider.count(), "no provider receives the call")
}

// supports: "A LangWatch key's chat completion on a LangWatch model goes to LangWatch"
func TestChat_LangWatchKey_BrokenGzipBody_IsAnsweredAsABadBody(t *testing.T) {
	provider := &countingProvider{}
	router := lwModelsRouter(lwModelsSetup{bundle: langWatchKeyBundle(), provider: provider})

	rec := lwCall(router, http.MethodPost, "/v1/chat/completions", "not gzip at all",
		"Content-Encoding", "gzip")

	assert.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	assert.Equal(t, string(domain.ErrBadRequest), errorCode(t, rec), rec.Body.String())
	assert.Zero(t, provider.count(), "no provider receives the call")
}

// @scenario "A decisions call naming a LangWatch model is answered by LangWatch"
func TestDecisions_LangWatchModel_IsAnsweredByTheModelsDoor(t *testing.T) {
	hosted := ok200()
	provider := &countingProvider{}
	router := lwModelsRouter(lwModelsSetup{bundle: langWatchKeyBundle(), hosted: hosted, provider: provider})

	rec := lwCall(router, http.MethodPost, "/v1/decisions", lwDecisionsBody)

	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Len(t, hosted.calls, 1, "the LangWatch models door answers")
	assert.Equal(t, domain.HostedModelsDecisions, hosted.calls[0].Operation)
	assert.Zero(t, provider.count(), "OpenAI is not called")
}

// supports: "A messages call naming a LangWatch model is refused by name"
func TestOperationUnsupported_IsAGatewayErrorCodeAnswered400(t *testing.T) {
	registerErrorStatusesOnce()
	rec := httptest.NewRecorder()
	ctx := context.Background()

	writeError(zap.NewNop(), rec, ctx, herr.New(ctx, domain.ErrOperationUnsupported, herr.M{"message": "x"}))

	assert.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	assert.Equal(t, string(domain.ErrOperationUnsupported), errorCode(t, rec))
}

// @scenario "The gateway names the failure when the LangWatch models door is down"
func TestSystemOne_DoorDown_IsRefusedAsHostedServiceUnavailable(t *testing.T) {
	outage := &hostedOutage{}
	spend := &spendLedger{}
	router := lwModelsRouter(lwModelsSetup{bundle: langWatchKeyBundle(), hosted: outage, spend: spend})

	rec := lwCall(router, http.MethodPost, "/v1/systemone", systemOneBody)

	assert.Equal(t, http.StatusServiceUnavailable, rec.Code, rec.Body.String())
	assert.Equal(t, string(domain.ErrHostedServiceUnavailable), errorCode(t, rec))
	assert.Equal(t, 1, outage.calls, "the call reached for the door")
	assert.Zero(t, spend.admitted, "the gateway records no spend of its own")
}

// @scenario "A LangWatch key cannot call a provider model"
func TestChat_LangWatchKey_ProviderModel_IsRefusedAsModelNotAllowed(t *testing.T) {
	provider := &countingProvider{}
	router := lwModelsRouter(lwModelsSetup{bundle: langWatchKeyBundle(), provider: provider})

	rec := lwCall(router, http.MethodPost, "/v1/chat/completions",
		`{"model":"openai/gpt-5-mini","messages":[{"role":"user","content":"hi"}]}`)

	assert.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	assert.Equal(t, string(domain.ErrModelNotAllowed), errorCode(t, rec))
	assert.Zero(t, provider.count())
}

// @scenario "An unknown LangWatch model is refused by name"
func TestSystemOne_UnknownLangWatchModel_IsRefusedAsModelNotAllowed(t *testing.T) {
	hosted := ok200()
	router := lwModelsRouter(lwModelsSetup{bundle: langWatchKeyBundle(), hosted: hosted})

	rec := lwCall(router, http.MethodPost, "/v1/systemone",
		strings.Replace(systemOneBody, "langwatch/instant-preview", "langwatch/nope", 1))

	assert.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	assert.Equal(t, string(domain.ErrModelNotAllowed), errorCode(t, rec))
	assert.Empty(t, hosted.calls)
}

// @scenario "A System One call asking to stream is refused by name"
func TestSystemOne_Stream_IsRefusedAsOperationUnsupported(t *testing.T) {
	hosted := ok200()
	router := lwModelsRouter(lwModelsSetup{bundle: langWatchKeyBundle(), hosted: hosted})

	rec := lwCall(router, http.MethodPost, "/v1/systemone", strings.Replace(systemOneBody, `{"model"`, `{"stream":true,"model"`, 1))

	assert.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	assert.Equal(t, string(domain.ErrOperationUnsupported), errorCode(t, rec))
	assert.Empty(t, hosted.calls)
}

// assertIdempotencyKeyRefused checks a LangWatch models call carrying an
// Idempotency-Key is refused by name and never reaches the door.
func assertIdempotencyKeyRefused(t *testing.T, path, body string) {
	t.Helper()
	hosted := ok200()
	router := lwModelsRouter(lwModelsSetup{bundle: langWatchKeyBundle(), hosted: hosted})

	rec := lwCall(router, http.MethodPost, path, body, "Idempotency-Key", "order-4711")

	assert.Equal(t, http.StatusBadRequest, rec.Code, "%s: %s", path, rec.Body.String())
	assert.Equal(t, string(domain.ErrOperationUnsupported), errorCode(t, rec), path)
	assert.Contains(t, rec.Body.String(), "Idempotency-Key", "the refusal names the header")
	assert.Empty(t, hosted.calls, "%s: the door is not asked, so nothing is charged", path)
}

// @scenario "A System One call carrying an Idempotency-Key is refused before it runs"
func TestSystemOne_IdempotencyKey_IsRefusedBeforeTheDoor(t *testing.T) {
	assertIdempotencyKeyRefused(t, "/v1/systemone", systemOneBody)
}

// @scenario "A PII call carrying an Idempotency-Key is refused before it runs"
func TestPII_IdempotencyKey_IsRefusedBeforeTheDoor(t *testing.T) {
	assertIdempotencyKeyRefused(t, "/v1/pii/detect", `{"text":"Call Ada on 555-0100"}`)
	assertIdempotencyKeyRefused(t, "/v1/pii/redact", `{"text":"Call Ada on 555-0100"}`)
}

// @scenario "A decisions call on a LangWatch model carrying an Idempotency-Key is refused before it runs"
func TestDecisions_IdempotencyKey_IsRefusedBeforeTheDoor(t *testing.T) {
	assertIdempotencyKeyRefused(t, "/v1/decisions", lwDecisionsBody)
}

// supports: "A PII call carrying an Idempotency-Key is refused before it runs"
func TestPII_IdempotencyKeyAfterAnEmptyOne_IsStillRefused(t *testing.T) {
	hosted := ok200()
	router := lwModelsRouter(lwModelsSetup{bundle: langWatchKeyBundle(), hosted: hosted})
	req := httptest.NewRequest(http.MethodPost, "/v1/pii/detect", strings.NewReader(`{"text":"Call Ada on 555-0100"}`))
	req.Header.Set("Authorization", "Bearer sk-lw-test")
	req.Header.Set("Content-Type", "application/json")
	req.Header.Add("Idempotency-Key", "")
	req.Header.Add("Idempotency-Key", "order-4711")
	rec := httptest.NewRecorder()

	router.ServeHTTP(rec, req)

	assert.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	assert.Equal(t, string(domain.ErrOperationUnsupported), errorCode(t, rec))
	assert.Empty(t, hosted.calls, "the door is not asked, so nothing is charged")
}

// @scenario "A virtual key's System One call on a provider model keeps working with an Idempotency-Key"
func TestSystemOne_VirtualKeyWithIdempotencyKey_IsStillRelayed(t *testing.T) {
	vendor := newSystemOneVendor(t, http.StatusOK, systemOneAnswer)
	gw := newSystemOneGateway(t, systemOneSetup{creds: []domain.Credential{typeSafeCred(vendor.server.URL)}})
	req := httptest.NewRequest(http.MethodPost, "/v1/systemone", strings.NewReader(systemOneRequest))
	req.Header.Set("Authorization", "Bearer vk-lw-test")
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Idempotency-Key", "order-4711")
	rec := httptest.NewRecorder()

	gw.router.ServeHTTP(rec, req)

	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	_, _, _, hits := vendor.snapshot()
	assert.Equal(t, 1, hits, "the TypeSafe provider answers")
}

// @scenario "A virtual key cannot call System One on a LangWatch model"
// @scenario "A virtual key without LangWatch models switched on is refused as today"
func TestSystemOne_VirtualKey_IsRefusedAsModelNotAllowed(t *testing.T) {
	hosted := ok200()
	router := lwModelsRouter(lwModelsSetup{bundle: testBundle(), hosted: hosted})

	rec := lwCall(router, http.MethodPost, "/v1/systemone", systemOneBody)

	assert.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	assert.Equal(t, string(domain.ErrModelNotAllowed), errorCode(t, rec))
	assert.Empty(t, hosted.calls)
}

// @scenario "A LangWatch key cannot reach a provider model through System One"
func TestSystemOne_LangWatchKeyNamingAProviderModel_IsRefused(t *testing.T) {
	hosted := ok200()
	provider := &countingProvider{}
	router := lwModelsRouter(lwModelsSetup{bundle: langWatchKeyBundle(), hosted: hosted, provider: provider})

	rec := lwCall(router, http.MethodPost, "/v1/systemone",
		strings.Replace(systemOneBody, "langwatch/instant-preview", "typesafe/jev-1.14.0", 1))

	assert.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	assert.Equal(t, string(domain.ErrModelNotAllowed), errorCode(t, rec))
	assert.Empty(t, hosted.calls, "the door is not asked")
	assert.Zero(t, provider.count(), "no provider is called")
}

// @scenario "A virtual key's System One call on a provider model goes to its provider, not to LangWatch"
func TestSystemOne_VirtualKeyNamingAProviderModel_IsRelayed(t *testing.T) {
	vendor := newSystemOneVendor(t, http.StatusOK, systemOneAnswer)
	gw := newSystemOneGateway(t, systemOneSetup{creds: []domain.Credential{typeSafeCred(vendor.server.URL)}})

	rec := postSystemOne(t, gw, "/v1/systemone", systemOneRequest)

	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	_, _, _, hits := vendor.snapshot()
	assert.Equal(t, 1, hits, "the TypeSafe provider answers; this gateway has no LangWatch door at all")
}

// hostedRouteCall posts one LangWatch models route with a LangWatch key and
// returns what the hosted lane was asked.
func hostedRouteCall(t *testing.T, path, body string) []domain.HostedServiceRequest {
	t.Helper()
	hosted := ok200()
	rec := lwCall(lwModelsRouter(lwModelsSetup{bundle: langWatchKeyBundle(), hosted: hosted}), http.MethodPost, path, body)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Len(t, hosted.calls, 1)
	assert.Equal(t, "proj-test", hosted.calls[0].ProjectID)
	assert.JSONEq(t, body, string(hosted.calls[0].Body))
	return hosted.calls
}

// supports: "A System One call on Instant returns a verdict per question"
func TestSystemOne_PostsTheSystemOneOperation(t *testing.T) {
	calls := hostedRouteCall(t, "/v1/systemone", systemOneBody)
	assert.Equal(t, domain.HostedServiceOperation("systemone"), calls[0].Operation)
}

// supports: "Detect returns each piece of personal data with its type and place"
func TestPIIDetect_PostsThePIIDetectOperation(t *testing.T) {
	calls := hostedRouteCall(t, "/v1/pii/detect", `{"text":"Call Ada on 555-0100"}`)
	assert.Equal(t, domain.HostedServiceOperation("pii-detect"), calls[0].Operation)
}

// Supporting: redact posts its own operation; lane A binds the scenario.
func TestPIIRedact_PostsThePIIRedactOperation(t *testing.T) {
	calls := hostedRouteCall(t, "/v1/pii/redact", `{"text":"Call Ada on 555-0100"}`)
	assert.Equal(t, domain.HostedServiceOperation("pii-redact"), calls[0].Operation)
}

// The call must reach the hosted lane, or an untouched recorder proves nothing.
//
// supports: "A System One call is charged once as an Instant Evals judgement"
func TestSystemOne_WritesNoDispatchSpendRow(t *testing.T) {
	hosted := ok200()
	spend := &spendLedger{}
	router := lwModelsRouter(lwModelsSetup{bundle: langWatchKeyBundle(), hosted: hosted, spend: spend})

	rec := lwCall(router, http.MethodPost, "/v1/systemone", systemOneBody)

	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Len(t, hosted.calls, 1, "the call went through the hosted lane")
	spend.mu.Lock()
	defer spend.mu.Unlock()
	assert.Zero(t, spend.admitted)
	assert.Empty(t, spend.confirms)
	assert.Empty(t, spend.fails)
}

// Supporting: the door's x-langwatch-route header reaches the caller.
func TestSystemOne_RelaysTheRouteHeader(t *testing.T) {
	hosted := &hostedControlPlane{answer: domain.HostedServiceResponse{StatusCode: 200, Body: []byte(`{}`), Route: "llm"}}
	router := lwModelsRouter(lwModelsSetup{bundle: langWatchKeyBundle(), hosted: hosted})

	rec := lwCall(router, http.MethodPost, "/v1/systemone",
		strings.Replace(systemOneBody, "langwatch/instant-preview", "langwatch/evals-preview", 1))

	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	assert.Equal(t, "llm", rec.Header().Get("x-langwatch-route"))
}

// @scenario "A LangWatch models key reaches only the LangWatch model routes"
func TestLangWatchKey_ReachesOnlyTheLangWatchModelRoutes(t *testing.T) {
	hosted := ok200()
	provider := &countingProvider{}
	agentReached := false
	reg := health.New("test")
	reg.MarkStarted()
	router := NewRouter(RouterDeps{
		App: app.New(
			app.WithAuth(&mockAuth{resolveFn: func(context.Context, string) (*domain.Bundle, error) {
				return langWatchKeyBundle(), nil
			}}),
			app.WithModels(modelresolver.New()),
			app.WithProviders(provider.mock()),
			app.WithHostedServices(hosted),
			app.WithLogger(zap.NewNop()),
		),
		Logger: zap.NewNop(),
		Health: reg,
		A2A: http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			agentReached = true
			w.WriteHeader(http.StatusOK)
		}),
	})

	refused := []struct{ method, path, body string }{
		{http.MethodGet, "/v1/usage", ""},
		{http.MethodPut, "/v1/budget", `{"cap_usd":1}`},
		{http.MethodPost, "/a2a/billing", `{"jsonrpc":"2.0"}`},
		{http.MethodPost, "/v1/embeddings", `{"model":"openai/text-embedding-3-small","input":"hi"}`},
		{http.MethodPost, "/v1/instant-evals/classify", `{"text":"hi"}`},
		{http.MethodPost, "/v1beta/models/gemini-2.5-flash:generateContent", `{"contents":[]}`},
	}
	for _, tc := range refused {
		rec := lwCall(router, tc.method, tc.path, tc.body)
		assert.Equal(t, string(domain.ErrModelNotAllowed), errorCode(t, rec), "%s %s: %d %s", tc.method, tc.path, rec.Code, rec.Body.String())
	}
	assert.False(t, agentReached, "no agent is reached")
	assert.Empty(t, hosted.calls, "no refused route reaches the control plane")
	assert.Zero(t, provider.count())

	answered := []struct{ method, path, body string }{
		{http.MethodGet, "/v1/models", ""},
		{http.MethodPost, "/v1/systemone", systemOneBody},
		{http.MethodPost, "/v1/decisions", lwDecisionsBody},
		{http.MethodPost, "/v1/pii/detect", `{"text":"Call Ada"}`},
		{http.MethodPost, "/v1/pii/redact", `{"text":"Call Ada"}`},
	}
	for _, tc := range answered {
		rec := lwCall(router, tc.method, tc.path, tc.body)
		assert.Equal(t, http.StatusOK, rec.Code, "%s %s: %s", tc.method, tc.path, rec.Body.String())
	}
}
