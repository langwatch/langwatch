package providers

import (
	"context"
	"net/http"
	"testing"

	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// A provider row saved enabled with no credentials reaches the gateway as a
// slot whose API key is empty. Bifrost's key selection drops a key with no
// value and answers "no keys found that support model", the sentence it also
// uses for a key that lists other models, so the customer was told to check
// their models and deployments when the provider had no key at all.
//
// Spec: specs/ai-gateway/error-transparency.feature

func requireConfigProblem(t *testing.T, err error, want domain.ConfigProblem) herr.E {
	t.Helper()
	require.Error(t, err)
	var e herr.E
	require.ErrorAs(t, err, &e)
	assert.Equal(t, domain.ErrProviderConfigInvalid, e.Code)
	assert.Equal(t, string(want), e.Meta["problem"])
	return e
}

// @scenario "A provider saved without its API key is refused before dispatch and says so"
func TestDispatch_ProviderWithNoAPIKeyNamesTheMissingKey(t *testing.T) {
	// Any request reaching this server is the failure: nothing may be sent
	// for a provider that holds no key.
	upstream := newRecordedUpstream(t, http.StatusOK, responsesAnswer)
	router, err := NewBifrostRouter(context.Background(), BifrostOptions{
		Logger:           zap.NewNop(),
		OpenAIBackendURL: upstream.server.URL,
	})
	require.NoError(t, err)
	t.Cleanup(router.Close)

	keyless := domain.Credential{ID: "cred-1", ProviderID: domain.ProviderOpenAI}

	lanes := map[string]*domain.Request{
		"responses": openAIResponsesRequest(`{"model":"gpt-5.6-terra","input":"hi"}`),
		"chat": {
			Type:     domain.RequestTypeChat,
			Model:    "openai/gpt-5.6-terra",
			Body:     []byte(`{"model":"gpt-5.6-terra","messages":[{"role":"user","content":"hi"}]}`),
			Resolved: &domain.ResolvedModel{ProviderID: domain.ProviderOpenAI, ModelID: "gpt-5.6-terra"},
		},
	}
	for name, req := range lanes {
		t.Run(name, func(t *testing.T) {
			_, syncErr := router.Dispatch(context.Background(), req, keyless)
			e := requireConfigProblem(t, syncErr, domain.ConfigProblemAPIKeyMissing)
			assert.Equal(t, "openai", e.Meta["provider"])
			assert.Equal(t, "gpt-5.6-terra", e.Meta["model"])
			message, _ := e.Meta["message"].(string)
			assert.Contains(t, message, "no API key saved")
			assert.NotContains(t, message, "deployments",
				"a provider with no key must not be told to check its deployments")

			_, streamErr := router.DispatchStream(context.Background(), req, keyless)
			requireConfigProblem(t, streamErr, domain.ConfigProblemAPIKeyMissing)
		})
	}

	_, _, _, hits := upstream.snapshot()
	assert.Zero(t, hits, "no request leaves the gateway for a provider with no key")
}

// @scenario "Each provider setup gap gets its own instruction"
func TestCredentialProblem_NamesWhatTheSlotIsMissing(t *testing.T) {
	cases := []struct {
		name string
		cred domain.Credential
		want domain.ConfigProblem
	}{
		{
			name: "an anthropic provider with no key",
			cred: domain.Credential{ID: "c", ProviderID: domain.ProviderAnthropic},
			want: domain.ConfigProblemAPIKeyMissing,
		},
		{
			name: "a key that is only whitespace",
			cred: domain.Credential{ID: "c", ProviderID: domain.ProviderOpenAI, APIKey: "  "},
			want: domain.ConfigProblemAPIKeyMissing,
		},
		{
			name: "an azure provider with no endpoint",
			cred: domain.Credential{ID: "c", ProviderID: domain.ProviderAzure, APIKey: "k"},
			want: domain.ConfigProblemEndpointMissing,
		},
		{
			name: "an azure provider with an endpoint and no key",
			cred: domain.Credential{
				ID: "c", ProviderID: domain.ProviderAzure,
				Extra: map[string]string{"endpoint": "https://gateway.acme.test/openai/deployments/judge"},
			},
			want: domain.ConfigProblemAPIKeyMissing,
		},
		{
			name: "a custom provider with no base URL",
			cred: domain.Credential{ID: "c", ProviderID: domain.ProviderCustom, APIKey: "k"},
			want: domain.ConfigProblemEndpointMissing,
		},
		{
			name: "an openai provider with a key",
			cred: domain.Credential{ID: "c", ProviderID: domain.ProviderOpenAI, APIKey: "sk-test"},
			want: "",
		},
		{
			name: "an unauthenticated self-hosted endpoint",
			cred: domain.Credential{
				ID: "c", ProviderID: domain.ProviderCustom,
				Extra: map[string]string{"base_url": "http://llm.internal:8000/v1"},
			},
			want: "",
		},
		{
			name: "an openai provider with a base URL and no key",
			cred: domain.Credential{
				ID: "c", ProviderID: domain.ProviderOpenAI,
				Extra: map[string]string{"base_url": "http://llm.internal:8000/v1"},
			},
			want: "",
		},
		{
			name: "an unauthenticated anthropic-compatible endpoint",
			cred: domain.Credential{
				ID: "c", ProviderID: domain.ProviderAnthropic,
				Extra: map[string]string{"base_url": "http://llm.internal:8000"},
			},
			want: "",
		},
		{
			name: "bedrock with no access key pair",
			cred: domain.Credential{ID: "c", ProviderID: domain.ProviderBedrock},
			want: domain.ConfigProblemAPIKeyMissing,
		},
		{
			name: "bedrock with an access key and no secret",
			cred: domain.Credential{
				ID: "c", ProviderID: domain.ProviderBedrock,
				Extra: map[string]string{"access_key": "AKIAEXAMPLE", "secret_key": "  "},
			},
			want: domain.ConfigProblemAPIKeyMissing,
		},
		{
			name: "bedrock with only a region and a private endpoint",
			cred: domain.Credential{
				ID: "c", ProviderID: domain.ProviderBedrock,
				Extra: map[string]string{
					"aws_region_name":              "eu-central-1",
					"aws_bedrock_runtime_endpoint": "https://vpce-1.bedrock-runtime.eu-central-1.vpce.amazonaws.com",
				},
			},
			want: domain.ConfigProblemAPIKeyMissing,
		},
		{
			name: "bedrock with its own key pair under the control plane's names",
			cred: domain.Credential{
				ID: "c", ProviderID: domain.ProviderBedrock,
				Extra: map[string]string{"access_key": "AKIAEXAMPLE", "secret_key": "secret"},
			},
			want: "",
		},
		{
			name: "bedrock with its own key pair under the litellm names",
			cred: domain.Credential{
				ID: "c", ProviderID: domain.ProviderBedrock,
				Extra: map[string]string{"aws_access_key_id": "AKIAEXAMPLE", "aws_secret_access_key": "secret"},
			},
			want: "",
		},
		{
			name: "vertex, which authenticates with a service account",
			cred: domain.Credential{ID: "c", ProviderID: domain.ProviderVertex},
			want: "",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			assert.Equal(t, tc.want, credentialProblem(tc.cred, mapProvider(tc.cred), false))
		})
	}
}

// @scenario "A Bedrock provider with no access key pair is refused before it signs as the server"
func TestDispatch_BedrockWithNoKeyPairNeverSignsAsTheServer(t *testing.T) {
	upstream := newRecordedUpstream(t, http.StatusOK, `{}`)
	router, err := NewBifrostRouter(context.Background(), BifrostOptions{
		Logger:               zap.NewNop(),
		AllowedEndpointHosts: []string{"127.0.0.1"},
	})
	require.NoError(t, err)
	t.Cleanup(router.Close)

	// Both lanes: a private runtime endpoint takes the SDK lane, none stays on bifrost.
	creds := map[string]domain.Credential{
		"public runtime": {ID: "mp-bedrock", ProviderID: domain.ProviderBedrock,
			Extra: map[string]string{"region": "us-east-1"}},
		"private runtime endpoint": {ID: "mp-bedrock", ProviderID: domain.ProviderBedrock,
			Extra: map[string]string{"region": "us-east-1", "bedrock_runtime_endpoint": upstream.server.URL}},
	}
	for name, cred := range creds {
		t.Run(name, func(t *testing.T) {
			_, syncErr := router.Dispatch(context.Background(), bedrockChat(), cred)
			e := requireConfigProblem(t, syncErr, domain.ConfigProblemAPIKeyMissing)
			assert.Equal(t, "bedrock", e.Meta["provider"])

			_, streamErr := router.DispatchStream(context.Background(), bedrockChat(), cred)
			requireConfigProblem(t, streamErr, domain.ConfigProblemAPIKeyMissing)
		})
	}

	_, _, _, hits := upstream.snapshot()
	assert.Zero(t, hits, "no request leaves the gateway for a Bedrock provider with no key pair")
}

// @scenario "A single-organization install may let a keyless Bedrock provider sign as the server"
func TestCredentialProblem_BedrockAmbientCredentialsNeedTheOptIn(t *testing.T) {
	keyless := domain.Credential{ID: "c", ProviderID: domain.ProviderBedrock,
		Extra: map[string]string{"region": "eu-central-1"}}

	assert.Equal(t, domain.ConfigProblemAPIKeyMissing, credentialProblem(keyless, bfschemas.Bedrock, false))
	assert.Equal(t, domain.ConfigProblem(""), credentialProblem(keyless, bfschemas.Bedrock, true))
}

// A managed Bedrock row reaches the gateway with the customer role's minted session.
// @scenario "A managed Bedrock row keeps serving with its minted session"
func TestCredentialProblem_ManagedBedrockSessionIsAKeyPair(t *testing.T) {
	minted := domain.Credential{ID: "mp-managed", ProviderID: domain.ProviderBedrock,
		Extra: map[string]string{
			"access_key": "ASIA-customer-role", "secret_key": "customer-role-secret",
			"session_token": "customer-role-session", "region": "us-east-1",
			"bedrock_runtime_endpoint": "http://vpce-1.vpce-svc-1.us-east-1.vpce.amazonaws.com",
		}}

	assert.Equal(t, domain.ConfigProblem(""), credentialProblem(minted, bfschemas.Bedrock, false))
}

// What bifrost reports on its own keeps a problem too, so the three messages
// that share provider_config_invalid stop sharing one sentence.
// @scenario "Each provider setup gap gets its own instruction"
func TestClassifyBifrostError_ConfigProblemsAreToldApart(t *testing.T) {
	cases := []struct {
		name        string
		berr        *bfschemas.BifrostError
		want        domain.ConfigProblem
		wantMessage string
	}{
		{
			name: "no deployment map",
			berr: &bfschemas.BifrostError{
				Error: &bfschemas.ErrorField{Message: "deployments not set"},
				ExtraFields: bfschemas.BifrostErrorExtraFields{
					RoutingInfo: bfschemas.RoutingInfo{Provider: bfschemas.Azure, Model: "gpt-5.6-terra"},
				},
			},
			want:        domain.ConfigProblemDeploymentMissing,
			wantMessage: `no deployment mapped for "gpt-5.6-terra"`,
		},
		{
			name: "no endpoint",
			berr: &bfschemas.BifrostError{
				Error:       &bfschemas.ErrorField{Message: "endpoint not set"},
				ExtraFields: bfschemas.BifrostErrorExtraFields{RoutingInfo: bfschemas.RoutingInfo{Provider: bfschemas.Azure}},
			},
			want:        domain.ConfigProblemEndpointMissing,
			wantMessage: "no endpoint URL saved",
		},
		{
			name: "an operation the provider does not implement",
			berr: &bfschemas.BifrostError{
				Error: &bfschemas.ErrorField{
					Message: "chat_completion is not supported by elevenlabs provider",
					Code:    bfPtr("unsupported_operation"),
				},
			},
			want:        domain.ConfigProblemOperationUnsupported,
			wantMessage: "does not support this kind of request",
		},
		{
			name: "a key that serves other models",
			berr: &bfschemas.BifrostError{
				Error: &bfschemas.ErrorField{Message: "no keys found that support model: gpt-5.6-terra"},
				ExtraFields: bfschemas.BifrostErrorExtraFields{
					RoutingInfo: bfschemas.RoutingInfo{Provider: bfschemas.OpenAI, Model: "gpt-5.6-terra"},
				},
			},
			want:        domain.ConfigProblemModelNotServed,
			wantMessage: `not configured to serve "gpt-5.6-terra"`,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			e := requireConfigProblem(t, classifyBifrostError(context.Background(), tc.berr), tc.want)
			message, _ := e.Meta["message"].(string)
			assert.Contains(t, message, tc.wantMessage)
		})
	}
}

// Every other code answers without a problem: the field means something only
// beside provider_config_invalid.
func TestClassifyBifrostError_OtherCodesCarryNoProblem(t *testing.T) {
	err := classifyBifrostError(context.Background(), &bfschemas.BifrostError{
		Error: &bfschemas.ErrorField{Message: "failed to retrieve aws credentials"},
	})
	var e herr.E
	require.ErrorAs(t, err, &e)
	assert.Equal(t, domain.ErrProviderCredentialInvalid, e.Code)
	assert.NotContains(t, e.Meta, "problem")
}

// An Azure credential needs its own key, as a Bedrock one needs its key pair.
// @scenario "An Azure provider with no API key is refused"
func TestDispatch_AzureWithNoKeyIsRefused(t *testing.T) {
	upstream := newRecordedUpstream(t, http.StatusOK, `{}`)
	router, err := NewBifrostRouter(context.Background(), BifrostOptions{
		Logger:               zap.NewNop(),
		AllowedEndpointHosts: []string{"127.0.0.1"},
	})
	require.NoError(t, err)
	t.Cleanup(router.Close)

	for name, key := range map[string]string{"absent": "", "blank": "   "} {
		t.Run(name, func(t *testing.T) {
			cred := azureCredNoDeploymentMap(upstream.server.URL)
			cred.APIKey = key

			_, syncErr := router.Dispatch(context.Background(), azureChatRequest(false), cred)
			e := requireConfigProblem(t, syncErr, domain.ConfigProblemAPIKeyMissing)
			assert.Equal(t, "azure", e.Meta["provider"])

			_, streamErr := router.DispatchStream(context.Background(), azureChatRequest(true), cred)
			requireConfigProblem(t, streamErr, domain.ConfigProblemAPIKeyMissing)

			for audio, req := range map[string]*domain.Request{
				"speech":        speechRequest(`{"model":"gpt-4o-mini-tts","input":"hi","stream_format":"sse"}`),
				"transcription": transcriptionRequest(wavFile(1)),
			} {
				t.Run(audio, func(t *testing.T) {
					_, audioErr := router.DispatchStream(context.Background(), req, cred)
					requireConfigProblem(t, audioErr, domain.ConfigProblemAPIKeyMissing)
				})
			}
		})
	}

	_, _, _, hits := upstream.snapshot()
	assert.Zero(t, hits, "no request leaves the gateway for an Azure provider with no key")
}
