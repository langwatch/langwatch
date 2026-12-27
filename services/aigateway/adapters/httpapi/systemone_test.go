package httpapi

// Binds specs/ai-gateway/systemone-endpoint.feature: POST /v1/systemone
// through the real provider dispatch, against a local server standing in for
// TypeSafe, so the path, the key swap, the model rewrite and the metering are
// the ones production runs.

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/pkg/health"
	"github.com/langwatch/langwatch/services/aigateway/adapters/modelresolver"
	"github.com/langwatch/langwatch/services/aigateway/adapters/providers"
	"github.com/langwatch/langwatch/services/aigateway/app"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

const systemOneRequest = `{"model":"typesafe/jev-1.14.0","state":"door: social; email: someone@example.com",` +
	`"questions":{"sign_up_identity":{"type":"category","instructions":"Decide.",` +
	`"options":{"allow":"a real person","refuse":"bulk abuse"}}}}`

const systemOneAnswer = `{"model":"jev-1.14.0","answers":{"sign_up_identity":{"probabilities":` +
	`{"allow":0.91,"refuse":0.09}}},"usage":{"input_tokens":321,"output_tokens":0}}`

// systemOneVendor stands in for TypeSafe and records what reached it.
type systemOneVendor struct {
	mu     sync.Mutex
	path   string
	auth   string
	body   string
	hits   int
	server *httptest.Server
}

func newSystemOneVendor(t *testing.T, status int, answer string) *systemOneVendor {
	t.Helper()
	v := &systemOneVendor{}
	v.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		v.mu.Lock()
		v.path, v.auth, v.body = r.URL.Path, r.Header.Get("Authorization"), string(body)
		v.hits++
		v.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, _ = w.Write([]byte(answer))
	}))
	t.Cleanup(v.server.Close)
	return v
}

func (v *systemOneVendor) snapshot() (path, auth, body string, hits int) {
	v.mu.Lock()
	defer v.mu.Unlock()
	return v.path, v.auth, v.body, v.hits
}

type systemOneSetup struct {
	blockLocal bool
	creds      []domain.Credential
	budget     app.Option
	limiter    app.Option
	allow      []string
	aliases    map[string]domain.ModelAlias
}

func newSystemOneGateway(t *testing.T, setup systemOneSetup) *decisionsGateway {
	t.Helper()
	bf, err := providers.NewBifrostRouter(context.Background(), providers.BifrostOptions{
		Logger: zap.NewNop(), BlockLocalHTTPCalls: setup.blockLocal,
	})
	require.NoError(t, err)
	t.Cleanup(bf.Close)

	gw := &decisionsGateway{spend: &spendLedger{}, spans: &spanLog{}}
	opts := []app.Option{
		app.WithAuth(&mockAuth{resolveFn: func(context.Context, string) (*domain.Bundle, error) {
			b := testBundle()
			b.Credentials = setup.creds
			b.Config.AllowedModels = setup.allow
			b.Config.ModelAliases = setup.aliases
			return b, nil
		}}),
		app.WithProviders(bf),
		app.WithModels(modelresolver.New()),
		app.WithSpend(gw.spend),
		app.WithTraces(gw.spans),
		app.WithLogger(zap.NewNop()),
	}
	for _, opt := range []app.Option{setup.budget, setup.limiter} {
		if opt != nil {
			opts = append(opts, opt)
		}
	}
	gw.router = buildRouter(opts...)
	return gw
}

func postSystemOne(t *testing.T, gw *decisionsGateway, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
	req.Header.Set("Authorization", "Bearer vk-lw-test")
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	gw.router.ServeHTTP(rec, req)
	return rec
}

func typeSafeCred(baseURL string) domain.Credential {
	return domain.Credential{
		ID: "cred-typesafe", ProviderID: domain.ProviderTypeSafe, APIKey: "ts-real-provider-key",
		Extra: map[string]string{"base_url": baseURL},
	}
}

// @scenario "A System One call is relayed and metered"
func TestSystemOne_RelayedAndMetered(t *testing.T) {
	vendor := newSystemOneVendor(t, http.StatusOK, systemOneAnswer)
	gw := newSystemOneGateway(t, systemOneSetup{creds: []domain.Credential{typeSafeCred(vendor.server.URL)}})

	rec := postSystemOne(t, gw, "/v1/systemone", systemOneRequest)

	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	assert.JSONEq(t, systemOneAnswer, rec.Body.String(), "the answer reaches the caller as the provider wrote it")

	path, auth, body, hits := vendor.snapshot()
	assert.Equal(t, 1, hits)
	assert.Equal(t, "/v1/systemone", path)
	assert.Equal(t, "Bearer ts-real-provider-key", auth, "the provider key replaces the virtual key")
	assert.Equal(t, "jev-1.14.0", gjson.Get(body, "model").String(), "the bare model goes upstream")
	assert.Equal(t, "door: social; email: someone@example.com", gjson.Get(body, "state").String())
	assert.True(t, gjson.Get(body, "questions.sign_up_identity").Exists(), "the questions go upstream unchanged")

	confirms, fails := gw.spend.settled(t)
	require.Len(t, confirms, 1, "fails: %+v", fails)
	assert.Equal(t, 321, confirms[0].Usage.PromptTokens)
	assert.Equal(t, 0, confirms[0].Usage.CompletionTokens)
	assert.Equal(t, "jev-1.14.0", confirms[0].Model)
	assert.Equal(t, string(domain.RequestTypeSystemOne), confirms[0].Attribution.RequestType)
}

// @scenario "A key's alias names the pinned Jev version"
func TestSystemOne_AliasNamesThePinnedVersion(t *testing.T) {
	vendor := newSystemOneVendor(t, http.StatusOK, systemOneAnswer)
	gw := newSystemOneGateway(t, systemOneSetup{
		creds:   []domain.Credential{typeSafeCred(vendor.server.URL)},
		allow:   []string{"typesafe/jev-1.14.0"},
		aliases: map[string]domain.ModelAlias{"sign-up-screening": {ProviderID: domain.ProviderTypeSafe, Model: "jev-1.14.0"}},
	})

	rec := postSystemOne(t, gw, "/v1/systemone", strings.Replace(systemOneRequest, "typesafe/jev-1.14.0", "sign-up-screening", 1))

	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	_, _, body, hits := vendor.snapshot()
	assert.Equal(t, 1, hits)
	assert.Equal(t, "jev-1.14.0", gjson.Get(body, "model").String(), "the alias's pinned version goes upstream")
}

// @scenario "The provider's base URL decides where a System One call goes"
func TestSystemOne_ProviderBaseURLDecidesTheEndpoint(t *testing.T) {
	for name, suffix := range map[string]string{"bare host": "", "with /v1": "/v1", "with /v1/": "/v1/"} {
		t.Run(name, func(t *testing.T) {
			vendor := newSystemOneVendor(t, http.StatusOK, systemOneAnswer)
			gw := newSystemOneGateway(t, systemOneSetup{creds: []domain.Credential{typeSafeCred(vendor.server.URL + suffix)}})

			rec := postSystemOne(t, gw, "/v1/systemone", systemOneRequest)

			require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
			path, _, _, hits := vendor.snapshot()
			assert.Equal(t, 1, hits)
			assert.Equal(t, "/v1/systemone", path)
		})
	}
}

// @scenario "An exhausted budget blocks a System One call before the provider"
func TestSystemOne_BudgetBlockStopsBeforeTheProvider(t *testing.T) {
	vendor := newSystemOneVendor(t, http.StatusOK, systemOneAnswer)
	block := &mockBudget{precheckFn: func(context.Context, *domain.Bundle) (domain.BudgetDecision, error) {
		return domain.BudgetDecision{Verdict: domain.BudgetBlock}, nil
	}}
	gw := newSystemOneGateway(t, systemOneSetup{
		creds: []domain.Credential{typeSafeCred(vendor.server.URL)}, budget: app.WithBudget(block),
	})

	rec := postSystemOne(t, gw, "/v1/systemone", systemOneRequest)

	assert.Equal(t, http.StatusPaymentRequired, rec.Code)
	assert.Equal(t, "budget_exceeded", gjson.Get(rec.Body.String(), "error.type").String(), rec.Body.String())
	_, _, _, hits := vendor.snapshot()
	assert.Equal(t, 0, hits, "a blocked call must not reach the provider")
}

// @scenario "A key past its rate limit is refused before the provider"
func TestSystemOne_RateLimitStopsBeforeTheProvider(t *testing.T) {
	vendor := newSystemOneVendor(t, http.StatusOK, systemOneAnswer)
	limiter := &mockRateLimiter{allowFn: func(context.Context, string, domain.RateLimits) error {
		return errors.New("rpm exceeded")
	}}
	gw := newSystemOneGateway(t, systemOneSetup{
		creds: []domain.Credential{typeSafeCred(vendor.server.URL)}, limiter: app.WithRateLimiter(limiter),
	})

	rec := postSystemOne(t, gw, "/v1/systemone", systemOneRequest)

	assert.Equal(t, http.StatusTooManyRequests, rec.Code, rec.Body.String())
	_, _, _, hits := vendor.snapshot()
	assert.Equal(t, 0, hits, "a capped call must not reach the provider")
}

// @scenario "A provider error on a System One call keeps its status"
func TestSystemOne_ProviderErrorKeepsItsStatus(t *testing.T) {
	vendor := newSystemOneVendor(t, http.StatusUnauthorized, `{"error":"invalid api key"}`)
	gw := newSystemOneGateway(t, systemOneSetup{creds: []domain.Credential{typeSafeCred(vendor.server.URL)}})

	rec := postSystemOne(t, gw, "/v1/systemone", systemOneRequest)

	assert.Equal(t, http.StatusUnauthorized, rec.Code, rec.Body.String())
	confirms, _ := gw.spend.settled(t)
	assert.Empty(t, confirms, "a refused call is not confirmed spend")
}

// @scenario "A System One call on a key without a TypeSafe or Azure provider is refused"
func TestSystemOne_KeyWithoutTypeSafeIsRefused(t *testing.T) {
	vendor := newSystemOneVendor(t, http.StatusOK, systemOneAnswer)
	gw := newSystemOneGateway(t, systemOneSetup{creds: []domain.Credential{openAICred(map[string]string{"base_url": vendor.server.URL})}})

	rec := postSystemOne(t, gw, "/v1/systemone", strings.Replace(systemOneRequest, "typesafe/jev-1.14.0", "jev-1.14.0", 1))

	assert.GreaterOrEqual(t, rec.Code, 400, rec.Body.String())
	assert.Less(t, rec.Code, 500, rec.Body.String())
	assert.Equal(t, string(domain.ErrProviderNotBound), gjson.Get(rec.Body.String(), "error.type").String(), rec.Body.String())
	assert.Contains(t, gjson.Get(rec.Body.String(), "error.message").String(), `"typesafe"`)
	assert.Contains(t, gjson.Get(rec.Body.String(), "error.message").String(), `"azure"`)
	_, _, _, hits := vendor.snapshot()
	assert.Equal(t, 0, hits)
}

// @scenario "A TypeSafe credential serves no other route"
func TestSystemOne_TypeSafeCredentialServesNoOtherRoute(t *testing.T) {
	vendor := newSystemOneVendor(t, http.StatusOK, systemOneAnswer)
	gw := newSystemOneGateway(t, systemOneSetup{creds: []domain.Credential{typeSafeCred(vendor.server.URL)}})

	rec := postSystemOne(t, gw, "/v1/chat/completions",
		`{"model":"typesafe/jev-1.14.0","messages":[{"role":"user","content":"hi"}]}`)

	assert.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	assert.Equal(t, string(domain.ErrProviderNotBound), gjson.Get(rec.Body.String(), "error.type").String(), rec.Body.String())
	assert.Contains(t, gjson.Get(rec.Body.String(), "error.message").String(), "POST /v1/systemone")
	_, _, _, hits := vendor.snapshot()
	assert.Equal(t, 0, hits)
}

// @scenario "A System One call naming a model no alias resolves is refused before the provider"
func TestSystemOne_UnresolvedModelIsRefused(t *testing.T) {
	for _, model := range []string{"sign-up-screenin", "jev-1.14.0"} {
		t.Run(model, func(t *testing.T) {
			vendor := newSystemOneVendor(t, http.StatusOK, systemOneAnswer)
			gw := newSystemOneGateway(t, systemOneSetup{
				creds: []domain.Credential{typeSafeCred(vendor.server.URL)},
				aliases: map[string]domain.ModelAlias{
					"sign-up-screening": {ProviderID: domain.ProviderTypeSafe, Model: "jev-1.14.0"},
				},
			})

			rec := postSystemOne(t, gw, "/v1/systemone", strings.Replace(systemOneRequest, "typesafe/jev-1.14.0", model, 1))

			assert.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
			assert.Equal(t, string(domain.ErrModelNotRecognized), gjson.Get(rec.Body.String(), "error.type").String(), rec.Body.String())
			_, _, _, hits := vendor.snapshot()
			assert.Equal(t, 0, hits)
		})
	}
}

// @scenario "An alias whose target carries no provider prefix is relayed"
func TestSystemOne_AliasToABareTargetIsRelayed(t *testing.T) {
	vendor := newSystemOneVendor(t, http.StatusOK, systemOneAnswer)
	gw := newSystemOneGateway(t, systemOneSetup{
		creds:   []domain.Credential{typeSafeCred(vendor.server.URL)},
		aliases: map[string]domain.ModelAlias{"sign-up-screening": {Model: "jev-1.14.0"}},
	})

	rec := postSystemOne(t, gw, "/v1/systemone", strings.Replace(systemOneRequest, "typesafe/jev-1.14.0", "sign-up-screening", 1))

	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	_, _, body, hits := vendor.snapshot()
	assert.Equal(t, 1, hits)
	assert.Equal(t, "jev-1.14.0", gjson.Get(body, "model").String())
}

// @scenario "A bare model the TypeSafe provider declares is relayed"
func TestSystemOne_DeclaredBareModelIsRelayed(t *testing.T) {
	vendor := newSystemOneVendor(t, http.StatusOK, systemOneAnswer)
	cred := typeSafeCred(vendor.server.URL)
	cred.Models = []string{"jev-1.14.0"}
	gw := newSystemOneGateway(t, systemOneSetup{creds: []domain.Credential{cred}})

	rec := postSystemOne(t, gw, "/v1/systemone", strings.Replace(systemOneRequest, "typesafe/jev-1.14.0", "jev-1.14.0", 1))

	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	_, _, body, _ := vendor.snapshot()
	assert.Equal(t, "jev-1.14.0", gjson.Get(body, "model").String())
}

// @scenario "A System One call naming a model the key does not allow is refused"
func TestSystemOne_ModelOutsideTheAllowlistIsRefused(t *testing.T) {
	vendor := newSystemOneVendor(t, http.StatusOK, systemOneAnswer)
	gw := newSystemOneGateway(t, systemOneSetup{
		creds: []domain.Credential{typeSafeCred(vendor.server.URL)}, allow: []string{"typesafe/jev-1.14.0"},
	})

	rec := postSystemOne(t, gw, "/v1/systemone", strings.Replace(systemOneRequest, "jev-1.14.0", "jev-latest", 1))

	assert.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	assert.Equal(t, string(domain.ErrModelNotAllowed), gjson.Get(rec.Body.String(), "error.type").String())
	_, _, _, hits := vendor.snapshot()
	assert.Equal(t, 0, hits)
}

// @scenario "A System One call with no model is refused"
func TestSystemOne_MissingModelIsRefused(t *testing.T) {
	vendor := newSystemOneVendor(t, http.StatusOK, systemOneAnswer)
	gw := newSystemOneGateway(t, systemOneSetup{creds: []domain.Credential{typeSafeCred(vendor.server.URL)}})

	rec := postSystemOne(t, gw, "/v1/systemone", `{"state":"x","questions":{}}`)

	assert.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	assert.Equal(t, string(domain.ErrMissingModel), gjson.Get(rec.Body.String(), "error.type").String())
	assert.Contains(t, rec.Body.String(), "POST /v1/systemone")
	_, _, _, hits := vendor.snapshot()
	assert.Equal(t, 0, hits)
}

// @scenario "A chat call on a key holding TypeSafe and another provider goes to the other provider"
func TestSystemOne_ChatOnAMixedKeySkipsTypeSafe(t *testing.T) {
	typeSafe := newSystemOneVendor(t, http.StatusOK, systemOneAnswer)
	openAI := newSystemOneVendor(t, http.StatusOK,
		`{"id":"c1","object":"chat.completion","model":"gpt-5-mini","choices":[{"index":0,"message":{"role":"assistant","content":"hi"},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":1,"total_tokens":4}}`)
	gw := newSystemOneGateway(t, systemOneSetup{creds: []domain.Credential{
		typeSafeCred(typeSafe.server.URL),
		openAICred(map[string]string{"base_url": openAI.server.URL}),
	}})

	rec := postSystemOne(t, gw, "/v1/chat/completions",
		`{"model":"some-model-no-prefix","messages":[{"role":"user","content":"hi"}]}`)

	_, _, _, typeSafeHits := typeSafe.snapshot()
	assert.Equal(t, 0, typeSafeHits, "TypeSafe never joins a translated route's chain: %s", rec.Body.String())
	_, _, _, openAIHits := openAI.snapshot()
	assert.Equal(t, 1, openAIHits, rec.Body.String())
}

// @scenario "A System One call never follows a redirect"
func TestSystemOne_RedirectIsNotFollowed(t *testing.T) {
	elsewhere := newSystemOneVendor(t, http.StatusOK, systemOneAnswer)
	redirecting := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, elsewhere.server.URL+"/v1/systemone", http.StatusTemporaryRedirect)
	}))
	t.Cleanup(redirecting.Close)
	gw := newSystemOneGateway(t, systemOneSetup{creds: []domain.Credential{typeSafeCred(redirecting.URL)}})

	rec := postSystemOne(t, gw, "/v1/systemone", systemOneRequest)

	assert.GreaterOrEqual(t, rec.Code, 400, rec.Body.String())
	_, _, _, hits := elsewhere.snapshot()
	assert.Equal(t, 0, hits, "the provider key must never reach the redirect's target")
}

// @scenario "A TypeSafe endpoint the egress policy refuses is never called"
func TestSystemOne_RefusedEndpointIsNeverCalled(t *testing.T) {
	vendor := newSystemOneVendor(t, http.StatusOK, systemOneAnswer)
	gw := newSystemOneGateway(t, systemOneSetup{
		blockLocal: true, creds: []domain.Credential{typeSafeCred(vendor.server.URL)},
	})

	rec := postSystemOne(t, gw, "/v1/systemone", systemOneRequest)

	assert.GreaterOrEqual(t, rec.Code, 400, rec.Body.String())
	_, _, _, hits := vendor.snapshot()
	assert.Equal(t, 0, hits)
}

// @scenario "A rate-limited TypeSafe answer keeps its status and Retry-After"
func TestSystemOne_RateLimitedAnswerKeepsRetryAfter(t *testing.T) {
	limited := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Retry-After", "7")
		w.WriteHeader(http.StatusTooManyRequests)
		_, _ = w.Write([]byte(`{"error":"slow down"}`))
	}))
	t.Cleanup(limited.Close)
	gw := newSystemOneGateway(t, systemOneSetup{creds: []domain.Credential{typeSafeCred(limited.URL)}})

	rec := postSystemOne(t, gw, "/v1/systemone", systemOneRequest)

	assert.Equal(t, http.StatusTooManyRequests, rec.Code, rec.Body.String())
	assert.Equal(t, "7", rec.Header().Get("Retry-After"))
}

// @scenario "A rate-limited TypeSafe answer keeps its status and Retry-After"
// A heartbeat would commit 200 before a slow refusal arrives, so this route
// never heartbeats: the caller always reads the provider's own status.
func TestSystemOne_SlowRefusalKeepsItsStatusPastTheHeartbeat(t *testing.T) {
	slow := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		time.Sleep(60 * time.Millisecond)
		w.Header().Set("Retry-After", "3")
		w.WriteHeader(http.StatusTooManyRequests)
		_, _ = w.Write([]byte(`{"error":"slow down"}`))
	}))
	t.Cleanup(slow.Close)
	bf, err := providers.NewBifrostRouter(context.Background(), providers.BifrostOptions{Logger: zap.NewNop()})
	require.NoError(t, err)
	t.Cleanup(bf.Close)
	reg := health.New("test")
	reg.MarkStarted()
	router := NewRouter(RouterDeps{
		App: app.New(
			app.WithAuth(&mockAuth{resolveFn: func(context.Context, string) (*domain.Bundle, error) {
				b := testBundle()
				b.Credentials = []domain.Credential{typeSafeCred(slow.URL)}
				return b, nil
			}}),
			app.WithProviders(bf),
			app.WithModels(modelresolver.New()),
			app.WithLogger(zap.NewNop()),
		),
		Logger:            zap.NewNop(),
		Health:            reg,
		HeartbeatInterval: 5 * time.Millisecond,
	})

	req := httptest.NewRequest(http.MethodPost, "/v1/systemone", strings.NewReader(systemOneRequest))
	req.Header.Set("Authorization", "Bearer vk-lw-test")
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)

	assert.Equal(t, http.StatusTooManyRequests, rec.Code, rec.Body.String())
	assert.Equal(t, "3", rec.Header().Get("Retry-After"))
	assert.Empty(t, rec.Header().Get("X-LangWatch-Heartbeat-Active"))
}

// @scenario "A provider error on a System One call keeps its status"
// An answer past the read limit is refused rather than relayed cut short as
// a 200 with broken JSON and no usage.
func TestSystemOne_OversizedAnswerIsAnErrorNotACutSuccess(t *testing.T) {
	huge := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"pad":"` + strings.Repeat("x", 4<<20) + `","usage":{"input_tokens":1}}`))
	}))
	t.Cleanup(huge.Close)
	gw := newSystemOneGateway(t, systemOneSetup{creds: []domain.Credential{typeSafeCred(huge.URL)}})

	rec := postSystemOne(t, gw, "/v1/systemone", systemOneRequest)

	assert.NotEqual(t, http.StatusOK, rec.Code)
	assert.Less(t, rec.Body.Len(), 4096, "the cut answer is never relayed")
	confirms, _ := gw.spend.settled(t)
	assert.Empty(t, confirms, "no usage is recorded from a cut answer")
}

// @scenario "A rate-limited TypeSafe answer keeps its status and Retry-After"
// An oversized refusal still reaches the caller with its status and
// Retry-After; only the body it could not hold is replaced.
func TestSystemOne_OversizedRefusalKeepsItsStatus(t *testing.T) {
	huge := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Retry-After", "9")
		w.WriteHeader(http.StatusTooManyRequests)
		_, _ = w.Write([]byte(strings.Repeat("x", 4<<20+10)))
	}))
	t.Cleanup(huge.Close)
	gw := newSystemOneGateway(t, systemOneSetup{creds: []domain.Credential{typeSafeCred(huge.URL)}})

	rec := postSystemOne(t, gw, "/v1/systemone", systemOneRequest)

	assert.Equal(t, http.StatusTooManyRequests, rec.Code)
	assert.Equal(t, "9", rec.Header().Get("Retry-After"))
	confirms, _ := gw.spend.settled(t)
	assert.Empty(t, confirms)
}
