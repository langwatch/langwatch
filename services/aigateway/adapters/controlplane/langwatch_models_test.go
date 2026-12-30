package controlplane

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// A restricted LangWatch key without models:call is refused at resolve-key
// with a 403 permission_denied; the caller must read that code, not revoked.
//
// supports: "A restricted key without models:call is refused"
func TestResolveKey_PermissionDenied_IsPassedThrough(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusForbidden)
		_, _ = w.Write([]byte(`{"error":{"type":"permission_denied","code":"permission_denied","message":"models:call"}}`))
	}))
	defer srv.Close()
	cp := NewClient(ClientOptions{BaseURL: srv.URL, Sign: func(_ *http.Request, _ []byte) {}, HTTPClient: srv.Client()})

	_, err := cp.ResolveKey(context.Background(), domain.PresentedKey{Token: "sk-lw-restricted"})

	require.Error(t, err)
	assert.ErrorIs(t, err, domain.ErrPermissionDenied)
}

// A team, organization or multi-project LangWatch key is refused at
// resolve-key with a 403 project_required; the caller must read that code.
//
// supports: "A key that reaches more than one project is refused by name"
func TestResolveKey_ProjectRequired_IsPassedThrough(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusForbidden)
		_, _ = w.Write([]byte(`{"error":{"type":"project_required","code":"project_required","message":"one project"}}`))
	}))
	defer srv.Close()
	cp := NewClient(ClientOptions{BaseURL: srv.URL, Sign: func(_ *http.Request, _ []byte) {}, HTTPClient: srv.Client()})

	_, err := cp.ResolveKey(context.Background(), domain.PresentedKey{Token: "sk-lw-team"})

	require.Error(t, err)
	require.ErrorIs(t, err, domain.ErrProjectRequired)
	require.NotErrorIs(t, err, domain.ErrKeyRevoked)
}

// A valid LangWatch key whose organization lacks LangWatch models is refused
// at resolve-key with a 403 langwatch_models_not_enabled; the caller must
// read that code, never invalid_api_key or a revoked key.
//
// supports: "With the release flag off a valid LangWatch key is told models are not enabled"
func TestResolveKey_LangwatchModelsNotEnabled_IsPassedThrough(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusForbidden)
		_, _ = w.Write([]byte(`{"error":{"type":"langwatch_models_not_enabled","code":"langwatch_models_not_enabled","message":"not on"}}`))
	}))
	defer srv.Close()
	cp := NewClient(ClientOptions{BaseURL: srv.URL, Sign: func(_ *http.Request, _ []byte) {}, HTTPClient: srv.Client()})

	_, err := cp.ResolveKey(context.Background(), domain.PresentedKey{Token: "sk-lw-valid"})

	require.Error(t, err)
	require.ErrorIs(t, err, domain.ErrLangwatchModelsNotEnabled)
	require.NotErrorIs(t, err, domain.ErrInvalidAPIKey)
	require.NotErrorIs(t, err, domain.ErrKeyRevoked)
}

// Supporting: a LangWatch models operation rides the signed channel to the
// models door, a sibling of the connect door, with the caller's payload as it
// came.
func TestCallHostedService_ModelsOperation_PostsToTheModelsDoor(t *testing.T) {
	var path string
	var envelope map[string]json.RawMessage
	cp, signed := hostedClient(t, func(w http.ResponseWriter, r *http.Request) {
		path = r.URL.Path
		raw, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(raw, &envelope)
		_, _ = w.Write([]byte(`{"verdicts":[]}`))
	})

	_, err := cp.CallHostedService(context.Background(), domain.HostedServiceRequest{
		Operation:      domain.HostedModelsSystemOne,
		VirtualKeyID:   "vk_managed",
		OrganizationID: "org_acme",
		ProjectID:      "proj_a",
		Body:           []byte(`{"model":"langwatch/instant-preview"}`),
	})

	require.NoError(t, err)
	assert.True(t, *signed)
	assert.Equal(t, "/api/internal/gateway/models/systemone", path)
	assert.NotContains(t, envelope, "idempotency_key")
	assert.JSONEq(t, `{"model":"langwatch/instant-preview"}`, string(envelope["payload"]))
}

// Supporting: the langwatch_models_only claim marks a bundle resolved from a
// LangWatch key; a key without the claim is not one.
func TestExtractClaims_LangWatchModelsOnly(t *testing.T) {
	base := func() map[string]any {
		return map[string]any{"vk_id": "lwm_proj_a", "project_id": "proj_a", "org_id": "org_acme"}
	}
	marked := base()
	marked["langwatch_models_only"] = true

	assert.True(t, claimsToBundle(extractClaims(marked)).LangWatchModelsOnly, "the claim marks the bundle")
	assert.False(t, claimsToBundle(extractClaims(base())).LangWatchModelsOnly, "an absent claim is an ordinary key")
}

// Supporting: hosted_models in the config payload decode with their aliases,
// owner and pricing, an explicit 0 price kept rather than dropped.
func TestConfigWire_HostedModelsDecodeWithTheirPricing(t *testing.T) {
	const payload = `{"hosted_models":[` +
		`{"id":"langwatch/instant-preview","aliases":["langwatch/instant-evals"],"owned_by":"langwatch",` +
		`"pricing":{"input_per_1m_tokens_usd":0.0546,"output_per_1m_tokens_usd":0}},` +
		`{"id":"langwatch/pii-redaction-1","aliases":[],"owned_by":"langwatch","pricing":{"per_1m_characters_usd":0.5}}]}`
	var wire configWire
	require.NoError(t, json.Unmarshal([]byte(payload), &wire))

	got := wire.toDomain().HostedModels

	require.Len(t, got, 2)
	assert.Equal(t, "langwatch/instant-preview", got[0].ID)
	assert.Equal(t, []string{"langwatch/instant-evals"}, got[0].Aliases)
	assert.Equal(t, "langwatch", got[0].OwnedBy)
	require.NotNil(t, got[0].Pricing.InputPer1MTokensUSD)
	require.NotNil(t, got[0].Pricing.OutputPer1MTokensUSD, "an explicit 0 output price is kept")
	assert.InDelta(t, 0.0546, *got[0].Pricing.InputPer1MTokensUSD, 1e-9)
	assert.Zero(t, *got[0].Pricing.OutputPer1MTokensUSD)
	assert.Nil(t, got[0].Pricing.Per1MCharactersUSD)
	require.NotNil(t, got[1].Pricing.Per1MCharactersUSD)
	assert.InDelta(t, 0.5, *got[1].Pricing.Per1MCharactersUSD, 1e-9)
}

// Supporting: the door names the path that answered in x-langwatch-route, and
// the gateway carries it back (ruling 11).
func TestCallHostedService_ModelsOperation_CarriesTheRouteHeaderBack(t *testing.T) {
	cp, _ := hostedClient(t, func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("x-langwatch-route", "decision")
		_, _ = w.Write([]byte(`{"verdicts":[]}`))
	})

	answer, err := cp.CallHostedService(context.Background(), domain.HostedServiceRequest{
		Operation: domain.HostedModelsSystemOne,
		Body:      []byte(`{"model":"langwatch/instant-preview"}`),
	})

	require.NoError(t, err)
	assert.Equal(t, "decision", answer.Route)
}

// A models door 503 that names a charge is a refusal the caller must read,
// usage included, not an outage; a 503 that names none stays an outage.
//
// supports: "A System One call the judge could not answer still names what it was charged"
func TestCallHostedService_ChargedModels503_IsRelayedWithItsUsage(t *testing.T) {
	charged := `{"error":{"type":"classifier_failed","code":"classifier_failed","message":"x"},"usage":{"input_tokens":900,"output_tokens":0,"cost_usd":0.0009}}`
	cp, _ := hostedClient(t, func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
		_, _ = w.Write([]byte(charged))
	})

	answer, err := cp.CallHostedService(context.Background(), domain.HostedServiceRequest{
		Operation: domain.HostedModelsSystemOne,
		Body:      []byte(`{"model":"langwatch/evals-preview"}`),
	})

	require.NoError(t, err)
	assert.Equal(t, http.StatusServiceUnavailable, answer.StatusCode)
	assert.JSONEq(t, charged, string(answer.Body))
}

// @scenario "The gateway keeps the reason LangWatch gives when it refuses a System One call"
func TestCallHostedService_Uncharged503_RelaysTheDoorsReason(t *testing.T) {
	refused := `{"error":{"type":"hosted_service_unavailable","code":"hosted_service_unavailable","message":"LangWatch models are not served here"}}`
	cp, _ := hostedClient(t, func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
		_, _ = w.Write([]byte(refused))
	})

	answer, err := cp.CallHostedService(context.Background(), domain.HostedServiceRequest{
		Operation: domain.HostedModelsSystemOne,
		Body:      []byte(`{"model":"langwatch/evals-preview"}`),
	})

	require.NoError(t, err)
	assert.Equal(t, http.StatusServiceUnavailable, answer.StatusCode)
	assert.JSONEq(t, refused, string(answer.Body))
}

// supports: "The gateway names the failure when the LangWatch models door is down"
func TestCallHostedService_Unreadable503_IsAnOutage(t *testing.T) {
	cp, _ := hostedClient(t, func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
		_, _ = w.Write([]byte(`<html>upstream unavailable</html>`))
	})

	_, err := cp.CallHostedService(context.Background(), domain.HostedServiceRequest{
		Operation: domain.HostedModelsSystemOne,
		Body:      []byte(`{"model":"langwatch/evals-preview"}`),
	})

	require.ErrorIs(t, err, domain.ErrHostedServiceUnavailable)
}

// @scenario "A LangWatch models call longer than the usual control-plane limit is still answered"
func TestCallHostedService_ModelsCall_OutlivesThePooledClientTimeout(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		time.Sleep(200 * time.Millisecond)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"verdicts":[]}`))
	}))
	defer srv.Close()
	short := &http.Client{Timeout: 50 * time.Millisecond, Transport: srv.Client().Transport}
	cp := NewClient(ClientOptions{BaseURL: srv.URL, Sign: func(_ *http.Request, _ []byte) {}, HTTPClient: short})

	answer, err := cp.CallHostedService(context.Background(), domain.HostedServiceRequest{
		Operation: domain.HostedModelsSystemOne,
		Body:      []byte(`{"model":"langwatch/evals-preview"}`),
	})

	require.NoError(t, err, "a models call is not cut at the pooled client's limit")
	assert.Equal(t, http.StatusOK, answer.StatusCode)
	assert.JSONEq(t, `{"verdicts":[]}`, string(answer.Body))
}

// @scenario "The gateway names the failure when the LangWatch models door is down"
func TestCallHostedService_ModelsCallUnanswered_TellsTheCallerToCheckUsage(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	srv.Close()
	cp := NewClient(ClientOptions{BaseURL: srv.URL, Sign: func(_ *http.Request, _ []byte) {}})

	_, err := cp.CallHostedService(context.Background(), domain.HostedServiceRequest{
		Operation: domain.HostedModelsPIIRedact,
		Body:      []byte(`{"text":"Ada"}`),
	})

	require.ErrorIs(t, err, domain.ErrHostedServiceUnavailable)
	var refused herr.E
	require.ErrorAs(t, err, &refused)
	assert.Contains(t, refused.Meta["message"], "may already have been charged, or may be in the next few minutes")
}

// supports: "The gateway names the failure when the LangWatch models door is down"
func TestCallHostedService_ModelsAnswerCutOff_IsNotRelayed(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Length", "100")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"verdicts":[`))
	}))
	defer srv.Close()
	cp := NewClient(ClientOptions{BaseURL: srv.URL, Sign: func(_ *http.Request, _ []byte) {}, HTTPClient: srv.Client()})

	_, err := cp.CallHostedService(context.Background(), domain.HostedServiceRequest{
		Operation: domain.HostedModelsSystemOne,
		Body:      []byte(`{"model":"langwatch/evals-preview"}`),
	})

	require.ErrorIs(t, err, domain.ErrHostedServiceUnavailable, "part of an answer is never relayed as the result")
	var refused herr.E
	require.ErrorAs(t, err, &refused)
	assert.Contains(t, refused.Meta["message"], "may already have been charged, or may be in the next few minutes")
}
