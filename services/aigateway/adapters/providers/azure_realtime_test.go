package providers

// The vendor hop of a Realtime session on an Azure OpenAI resource.
//
// Binds specs/ai-gateway/realtime-sessions.feature.

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// azureCall is one request the fake Azure resource received.
type azureCall struct{ path, query, apiKey, auth, contentType, body string }

// fakeAzure is an Azure OpenAI resource that mints secrets and creates calls.
type fakeAzure struct {
	server *httptest.Server
	calls  []azureCall
	secret string
	// refuse answers a path with this status instead.
	refuse map[string]int
}

func newFakeAzure(t *testing.T) *fakeAzure {
	t.Helper()
	azure := &fakeAzure{secret: `{"value":"ek_azure","expires_at":1786873895,"session":{"id":"sess_1"}}`, refuse: map[string]int{}}
	azure.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		azure.calls = append(azure.calls, azureCall{
			path: r.URL.Path, query: r.URL.RawQuery, apiKey: r.Header.Get("api-key"), auth: r.Header.Get("Authorization"),
			contentType: r.Header.Get("Content-Type"), body: string(body),
		})
		if status := azure.refuse[r.URL.Path]; status != 0 {
			w.Header().Set("Retry-After", "7")
			w.WriteHeader(status)
			_, _ = w.Write([]byte(`{"error":{"code":"DeploymentNotFound","message":"The API deployment for this resource does not exist."}}`))
			return
		}
		if r.URL.Path == "/openai/v1/realtime/calls" {
			w.Header().Set("Location", "/openai/v1/realtime/calls/rtc_az")
			w.WriteHeader(http.StatusCreated)
			_, _ = w.Write([]byte("v=0 answer"))
			return
		}
		_, _ = w.Write([]byte(azure.secret))
	}))
	t.Cleanup(azure.server.Close)
	return azure
}

func (f *fakeAzure) credential() domain.Credential {
	return domain.Credential{
		ID: "azure_1", ProviderID: domain.ProviderAzure, APIKey: "azure-key",
		Extra:         map[string]string{"endpoint": f.server.URL + "/"},
		DeploymentMap: map[string]string{"gpt-realtime": "voice-prod", "gpt-4o-transcribe": "listen-prod"},
	}
}

const azureSessionBody = `{"session":{"type":"realtime","model":"gpt-realtime","audio":{"input":{"transcription":{"model":"gpt-4o-transcribe"}},"output":{"voice":"marin"}}}}`
const azureWireBody = `{"session":{"type":"realtime","model":"voice-prod","audio":{"input":{"transcription":{"model":"listen-prod"}},"output":{"voice":"marin"}}}}`

// @scenario "An Azure client secret is minted on the customer's resource"
func TestAzureMintNamesTheDeploymentsAndSendsTheApiKey(t *testing.T) {
	t.Parallel()
	azure := newFakeAzure(t)
	req := callBrokerRequest()
	req.Body = []byte(azureSessionBody)
	req.RealtimeSession.Broker, req.RealtimeSession.SDP = "", nil

	resp, err := realtimeRouter(azure.server).dispatchRealtimeSession(context.Background(), req, azure.credential())
	require.NoError(t, err)

	require.Len(t, azure.calls, 1)
	call := azure.calls[0]
	assert.Equal(t, "/openai/v1/realtime/client_secrets", call.path)
	assert.Empty(t, call.query, "the v1 routes take no api-version")
	assert.Equal(t, "azure-key", call.apiKey)
	assert.Empty(t, call.auth)
	assert.JSONEq(t, azureWireBody, call.body)
	assert.Contains(t, string(resp.Body), "ek_azure")
	assert.Equal(t, int64(1786873895), resp.RealtimeCredentialExpiresAt.Unix())
}

// @scenario "An Azure WebRTC call is created with an ephemeral secret"
func TestAzureCallBrokerDeclaresTheSessionThenPostsTheOffer(t *testing.T) {
	t.Parallel()
	azure := newFakeAzure(t)
	req := callBrokerRequest()
	req.Body = []byte(azureSessionBody)

	resp, err := realtimeRouter(azure.server).dispatchRealtimeSession(context.Background(), req, azure.credential())
	require.NoError(t, err)

	require.Len(t, azure.calls, 2)
	assert.Equal(t, "/openai/v1/realtime/client_secrets", azure.calls[0].path)
	assert.JSONEq(t, azureWireBody, azure.calls[0].body)
	offer := azure.calls[1]
	assert.Equal(t, "/openai/v1/realtime/calls", offer.path)
	assert.Equal(t, "Bearer ek_azure", offer.auth)
	assert.Empty(t, offer.apiKey)
	assert.Equal(t, "application/sdp", offer.contentType)
	assert.Equal(t, string(req.RealtimeSession.SDP), offer.body)

	assert.Equal(t, http.StatusCreated, resp.StatusCode)
	assert.Equal(t, "v=0 answer", string(resp.Body))
	assert.Equal(t, "rtc_az", resp.RealtimeConversationID)
	assert.NotContains(t, string(resp.Body)+resp.Headers["Location"], "ek_azure", "the secret never reaches the client")
}

// @scenario "An unknown Azure deployment answers Azure's own 404"
func TestAzureCallBrokerForwardsARefusalAtEitherStep(t *testing.T) {
	t.Parallel()
	for path, wantCalls := range map[string]int{"/openai/v1/realtime/client_secrets": 1, "/openai/v1/realtime/calls": 2} {
		azure := newFakeAzure(t)
		azure.refuse[path] = http.StatusNotFound

		resp, err := realtimeRouter(azure.server).dispatchRealtimeSession(context.Background(), callBrokerRequest(), azure.credential())
		require.NoError(t, err, path)
		assert.Equal(t, http.StatusNotFound, resp.StatusCode, path)
		assert.Contains(t, string(resp.Body), "DeploymentNotFound", path)
		assert.Len(t, azure.calls, wantCalls, path)
	}
}

func TestAzureCallBrokerRefusesASetupWithNoSecret(t *testing.T) {
	t.Parallel()
	azure := newFakeAzure(t)
	azure.secret = `{"session":{"id":"sess_1"}}`

	_, err := realtimeRouter(azure.server).dispatchRealtimeSession(context.Background(), callBrokerRequest(), azure.credential())
	require.Error(t, err)
	assert.True(t, herr.IsCode(err, domain.ErrProviderError))
	assert.Len(t, azure.calls, 1, "no offer is posted")
}

// @scenario "A relayed socket does not dial an endpoint the gateway's policy refuses"
func TestCheckVoiceCredentialAppliesTheEndpointPolicy(t *testing.T) {
	t.Parallel()
	router, err := NewBifrostRouter(context.Background(), BifrostOptions{
		Logger: zap.NewNop(), InitialPoolSize: 10, RequireHTTPSCustomerEndpoints: true,
		lookup: func(context.Context, string) ([]netip.Addr, error) {
			return []netip.Addr{netip.MustParseAddr("8.8.8.8")}, nil
		},
	})
	require.NoError(t, err)
	for endpoint, allowed := range map[string]bool{
		"https://acme.openai.azure.com": true, "http://acme.openai.azure.com": false,
	} {
		err := router.CheckVoiceCredential(context.Background(), domain.Credential{ProviderID: domain.ProviderAzure,
			APIKey: "azure-key", Extra: map[string]string{"endpoint": endpoint}})
		if allowed {
			require.NoError(t, err, endpoint)
			continue
		}
		require.Error(t, err, endpoint)
		assert.True(t, herr.IsCode(err, domain.ErrBadRequest), endpoint)
	}
}

func TestAzureVoiceEndpointsAreOnTheResource(t *testing.T) {
	t.Parallel()
	for _, endpoint := range []string{"https://acme.openai.azure.com", "https://acme.openai.azure.com/openai/v1/"} {
		cred := domain.Credential{ProviderID: domain.ProviderAzure, Extra: map[string]string{"endpoint": endpoint}}
		assert.Equal(t, "https://acme.openai.azure.com/openai/v1/realtime", VoiceRelayEndpoint(cred, "/v1/realtime"))
		assert.Equal(t, "https://acme.openai.azure.com/openai/v1/realtime/calls/rtc_1/hangup",
			OpenAIVoiceEndpoint(cred, "/v1/realtime/calls/rtc_1/hangup"))
	}
}

// @scenario "An Azure Live socket is dialed on the customer's resource"
func TestAzureLiveEndpointFollowsTheProvidersAddress(t *testing.T) {
	t.Parallel()
	for endpoint, want := range map[string]string{
		"https://acme.openai.azure.com":                               "https://acme.openai.azure.com/openai/v1/live/sessions",
		"https://acme.cognitiveservices.azure.com/":                   "https://acme.cognitiveservices.azure.com/openai/v1/live/sessions",
		"https://acme.openai.azure.com/openai/deployments/live-prod/": "https://acme.openai.azure.com/openai/v1/live/sessions",
		"https://apim.example.com/llm":                                "https://apim.example.com/llm/openai/v1/live/sessions",
	} {
		cred := domain.Credential{ProviderID: domain.ProviderAzure, Extra: map[string]string{"endpoint": endpoint}}
		assert.Equal(t, want, VoiceRelayEndpoint(cred, "/v1/live/sessions"), endpoint)
	}
}
