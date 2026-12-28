package httpapi

// Binds the gateway's own answer to a models door refusal for want of prepaid
// credits: specs/ai-gateway/credits-required.feature and credits-exhausted.feature
// (ADR-252 decision 4).

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// doorAnswer is the models door answering every call with one canned answer.
type doorAnswer struct{ answer domain.HostedServiceResponse }

func (d doorAnswer) CallHostedService(context.Context, domain.HostedServiceRequest) (domain.HostedServiceResponse, error) {
	return d.answer, nil
}

func doorCreditsRefusal(code string) domain.HostedServiceResponse {
	body := `{"error":{"type":"` + code + `","code":"` + code + `","message":"buy credits on Plan & billing. Nothing was charged"}}`
	return domain.HostedServiceResponse{StatusCode: http.StatusPaymentRequired, Body: []byte(body)}
}

type gatewayRefusal struct {
	Error struct {
		Code    string   `json:"code"`
		Message string   `json:"message"`
		Tips    []string `json:"tips"`
		DocsURL string   `json:"docs_url"`
	} `json:"error"`
}

const creditsSystemOneBody = `{"model":"langwatch/instant-preview","text":"hi","questions":[{"id":"q1","kind":"yes_no","question":"Polite?"}]}`

// @scenario "The gateway answers credits_required as its own refusal with the way to buy"
// @scenario "The gateway answers credits_exhausted as its own refusal with the way to top up"
func TestLangWatchModels_CreditsRefusal_IsTheGatewaysOwn402WithTheWayToBuy(t *testing.T) {
	cases := []struct {
		scenario string
		code     string
		tip      string
	}{
		{"credits_required", "credits_required", "Buy prepaid credits on Plan & billing"},
		{"credits_exhausted", "credits_exhausted", "Buy more prepaid credits on Plan & billing"},
	}
	for _, tc := range cases {
		t.Run(tc.scenario, func(t *testing.T) {
			router := lwModelsRouter(lwModelsSetup{
				bundle: langWatchKeyBundle(),
				hosted: doorAnswer{answer: doorCreditsRefusal(tc.code)},
			})

			rec := lwCall(router, http.MethodPost, "/v1/systemone", creditsSystemOneBody)

			require.Equal(t, http.StatusPaymentRequired, rec.Code, rec.Body.String())
			assert.Equal(t, tc.code, rec.Header().Get(herr.HandledErrorHeader))
			var refusal gatewayRefusal
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &refusal))
			assert.Equal(t, tc.code, refusal.Error.Code)
			assert.Contains(t, refusal.Error.Message, "Nothing was charged", "the door's own words are kept")
			assert.Contains(t, refusal.Error.Tips, tc.tip)
			assert.NotEmpty(t, refusal.Error.DocsURL)
		})
	}
}

// @scenario "The gateway answers credits_required as its own refusal with the way to buy"
func TestWriteError_CreditsRefusals_AreTheCustomersToFix(t *testing.T) {
	for _, code := range []herr.Code{domain.ErrCreditsRequired, domain.ErrCreditsExhausted} {
		assert.Equal(t, FaultCustomer, faultForCode(code), "code %s", code)
	}
}

func TestLangWatchModels_OtherDoor402_IsRelayedAsItCame(t *testing.T) {
	const budget = `{"error":{"type":"budget_exceeded","code":"budget_exceeded","message":"free allowance used"}}`
	router := lwModelsRouter(lwModelsSetup{
		bundle: langWatchKeyBundle(),
		hosted: doorAnswer{answer: domain.HostedServiceResponse{StatusCode: http.StatusPaymentRequired, Body: []byte(budget)}},
	})

	rec := lwCall(router, http.MethodPost, "/v1/systemone", creditsSystemOneBody)

	assert.Equal(t, http.StatusPaymentRequired, rec.Code)
	assert.JSONEq(t, budget, rec.Body.String())
}
