package httpapi

// Binds the LangWatch models rule of specs/ai-gateway/decisions-endpoint.feature
// at the gateway: a LangWatch key's decisions call reaches the models door as
// operation "decisions" with its body whole; what the gateway refuses itself
// never reaches the door nor OpenAI.

import (
	"bytes"
	"compress/gzip"
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/app"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

const lwDecisionsBody = `{"model":"langwatch/instant-preview","input":"Release the key to the deploy agent?",` +
	`"questions":[{"type":"predicate","name":"requester_backs_it","instructions":"Does the requester back it?"},` +
	`{"type":"choice","name":"release","instructions":"Decide.","choices":[` +
	`{"value":"allow","description":"release it"},{"value":"deny","description":"keep it"}]}]}`

// @scenario "A decisions call on Instant answers each question on the Decisions wire"
func TestDecisions_LangWatchKey_ReachesTheDoorWithItsBody(t *testing.T) {
	hosted := &hostedControlPlane{answer: domain.HostedServiceResponse{
		StatusCode: http.StatusOK, Body: []byte(`{"answers":[]}`), Route: "decision",
	}}
	provider := &countingProvider{}
	router := lwModelsRouter(lwModelsSetup{bundle: langWatchKeyBundle(), hosted: hosted, provider: provider})

	rec := lwCall(router, http.MethodPost, "/v1/decisions", lwDecisionsBody)

	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Len(t, hosted.calls, 1)
	assert.Equal(t, domain.HostedServiceOperation("decisions"), hosted.calls[0].Operation)
	assert.Equal(t, "proj-test", hosted.calls[0].ProjectID)
	assert.JSONEq(t, lwDecisionsBody, string(hosted.calls[0].Body), "the reach check read the body and put it back")
	assert.Equal(t, "decision", rec.Header().Get("x-langwatch-route"))
	assert.Zero(t, provider.count())
}

// supports: "A decisions call on Instant answers each question on the Decisions wire"
func TestDecisions_LangWatchKey_GzipBodyReachesTheDoorDecoded(t *testing.T) {
	hosted := ok200()
	router := lwModelsRouter(lwModelsSetup{bundle: langWatchKeyBundle(), hosted: hosted})
	var compressed bytes.Buffer
	zw := gzip.NewWriter(&compressed)
	_, err := zw.Write([]byte(lwDecisionsBody))
	require.NoError(t, err)
	require.NoError(t, zw.Close())

	rec := lwCall(router, http.MethodPost, "/v1/decisions", compressed.String(), "Content-Encoding", "gzip")

	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Len(t, hosted.calls, 1)
	assert.JSONEq(t, lwDecisionsBody, string(hosted.calls[0].Body))
}

// supports: "A decisions call on a LangWatch model is charged once, under that model"
func TestDecisions_LangWatchKey_WritesNoDispatchSpendRow(t *testing.T) {
	hosted := ok200()
	spend := &spendLedger{}
	router := lwModelsRouter(lwModelsSetup{bundle: langWatchKeyBundle(), hosted: hosted, spend: spend})

	rec := lwCall(router, http.MethodPost, "/v1/decisions",
		strings.Replace(lwDecisionsBody, "langwatch/instant-preview", "langwatch/evals-preview", 1))

	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Len(t, hosted.calls, 1, "the call went through the hosted lane")
	spend.mu.Lock()
	defer spend.mu.Unlock()
	assert.Zero(t, spend.admitted)
	assert.Empty(t, spend.confirms)
	assert.Empty(t, spend.fails)
}

// @scenario "A virtual key cannot call a LangWatch model on the Decisions route"
func TestDecisions_VirtualKeyNamingALangWatchModel_IsRefused(t *testing.T) {
	hosted := ok200()
	vendor := newDecisionsVendor(t, http.StatusOK, decisionsAnswer)
	gw := newDecisionsGateway(t, decisionsSetup{
		vendor: vendor,
		creds:  []domain.Credential{openAICred(nil)},
		extra:  []app.Option{app.WithHostedServices(hosted)},
	})

	rec := gw.post(t, lwDecisionsBody)

	assert.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	assert.Equal(t, string(domain.ErrModelNotAllowed), errorCode(t, rec))
	assert.Empty(t, hosted.calls, "LangWatch is not called")
	_, _, _, hits := vendor.snapshot()
	assert.Zero(t, hits, "OpenAI is not called")
}

// supports: "A decisions call is relayed and metered"
func TestDecisions_VirtualKeyProviderModel_IsStillRelayedToOpenAI(t *testing.T) {
	hosted := ok200()
	vendor := newDecisionsVendor(t, http.StatusOK, decisionsAnswer)
	gw := newDecisionsGateway(t, decisionsSetup{
		vendor: vendor,
		creds:  []domain.Credential{openAICred(nil)},
		extra:  []app.Option{app.WithHostedServices(hosted)},
	})

	rec := gw.post(t, decisionsRequest)

	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	assert.Empty(t, hosted.calls)
	_, _, _, hits := vendor.snapshot()
	assert.Equal(t, 1, hits)
}

// @scenario "An end-user id on a LangWatch model is refused, not dropped"
func TestDecisions_LangWatchKey_EndUserHeader_IsRefused(t *testing.T) {
	for _, header := range []string{"X-LangWatch-End-User-Id", "X-Litellm-End-User-Id"} {
		t.Run(header, func(t *testing.T) {
			hosted := ok200()
			router := lwModelsRouter(lwModelsSetup{bundle: langWatchKeyBundle(), hosted: hosted})

			rec := lwCall(router, http.MethodPost, "/v1/decisions", lwDecisionsBody, header, "member-42")

			assert.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
			assert.Equal(t, string(domain.ErrUnsupportedParameter), errorCode(t, rec))
			assert.Contains(t, rec.Body.String(), header, "the message names the header to drop")
			assert.Empty(t, hosted.calls, "nothing is charged")
		})
	}
}

// @scenario "A decisions call on a LangWatch model asking to stream is refused"
func TestDecisions_LangWatchKey_Stream_IsRefused(t *testing.T) {
	hosted := ok200()
	router := lwModelsRouter(lwModelsSetup{bundle: langWatchKeyBundle(), hosted: hosted})

	rec := lwCall(router, http.MethodPost, "/v1/decisions",
		strings.Replace(lwDecisionsBody, `{"model"`, `{"stream":true,"model"`, 1))

	assert.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	assert.Equal(t, string(domain.ErrOperationUnsupported), errorCode(t, rec))
	assert.Empty(t, hosted.calls)
}

// supports: "A LangWatch model that answers no Decisions questions is refused"
func TestDecisions_LangWatchKey_ModelTheKeyCannotCall_IsRefused(t *testing.T) {
	hosted := ok200()
	router := lwModelsRouter(lwModelsSetup{bundle: langWatchKeyBundle(), hosted: hosted})

	rec := lwCall(router, http.MethodPost, "/v1/decisions",
		strings.Replace(lwDecisionsBody, "langwatch/instant-preview", "langwatch/not-on-this-key", 1))

	assert.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	assert.Equal(t, string(domain.ErrModelNotAllowed), errorCode(t, rec))
	assert.Empty(t, hosted.calls)
}

// @scenario "The release flag off keeps the Decisions route closed to LangWatch models"
func TestDecisions_ReleaseFlagOff_KeyIsRefusedBeforeAnyModel(t *testing.T) {
	hosted := ok200()
	provider := &countingProvider{}
	router := buildRouter(
		app.WithAuth(&mockAuth{resolveFn: func(ctx context.Context, _ string) (*domain.Bundle, error) {
			// The control plane answers invalid_api_key for a LangWatch key while the flag is off.
			return nil, herr.New(ctx, domain.ErrInvalidAPIKey, nil)
		}}),
		app.WithProviders(provider.mock()),
		app.WithHostedServices(hosted),
	)

	rec := lwCall(router, http.MethodPost, "/v1/decisions", lwDecisionsBody)

	assert.Equal(t, http.StatusUnauthorized, rec.Code, rec.Body.String())
	assert.Equal(t, string(domain.ErrInvalidAPIKey), errorCode(t, rec))
	assert.Empty(t, hosted.calls)
	assert.Zero(t, provider.count())
}
