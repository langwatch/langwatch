package httpapi

// Google's Live Interactions socket through the full router.
//
// Binds specs/ai-gateway/realtime-sessions.feature.

import (
	"context"
	"net/http"
	"testing"

	"github.com/coder/websocket"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/services/aigateway/app"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

const interactionsRoute = "/v1beta/interactions/live"

// @scenario "A duplex socket is relayed to Google with the provider key"
func TestInteractionsSocketIsRelayedToGoogle(t *testing.T) {
	t.Parallel()
	world := &brokerWorld{config: domain.BundleConfig{ModelAliases: map[string]domain.ModelAlias{
		"duplex": {ProviderID: domain.ProviderGemini, Model: "gemini-live-duplex-1"},
	}}}
	g := newSocketGateway(t, world, nil)

	header := http.Header{}
	header.Set("X-Goog-Api-Key", socketVirtualKey)
	header.Set("Api-Revision", "2026-12-01")
	client, _, err := g.dial(interactionsRoute, header)
	require.NoError(t, err)
	create := `{"event_type":"interaction.create","model":"duplex","store":false,"generation_config":{"speech_config":{"voice":"Puck"}}}`
	require.NoError(t, client.Write(context.Background(), websocket.MessageText, []byte(create)))

	opening := g.vendor.frame()
	assert.Equal(t, "gemini-live-duplex-1", gjson.Get(opening, "model").String(), "the resolved model is written back")
	assert.Equal(t, "Puck", gjson.Get(opening, "generation_config.speech_config.voice").String())
	assert.False(t, gjson.Get(opening, "session").Exists(), "nothing is added to Google's event")
	audio := `{ "event_type":"input.audio.append", "data":"QUJD" }`
	require.NoError(t, client.Write(context.Background(), websocket.MessageText, []byte(audio)))
	assert.Equal(t, audio, g.vendor.frame(), "every frame after the first is relayed untouched")

	g.vendor.mu.Lock()
	assert.Equal(t, interactionsRoute, g.vendor.urls[0])
	assert.Equal(t, "sk-provider-gemini", g.vendor.headers[0].Get("X-Goog-Api-Key"))
	assert.Equal(t, "2026-12-01", g.vendor.headers[0].Get("Api-Revision"))
	assert.Empty(t, g.vendor.headers[0].Get("Authorization"))
	assert.NotContains(t, g.vendor.requests[0], socketVirtualKey)
	g.vendor.mu.Unlock()
	booked := g.reservation()
	assert.Equal(t, domain.RealtimeVendorGemini, booked.Vendor)
	assert.Equal(t, domain.RealtimeKindLive, booked.Kind)
	assert.Equal(t, "gemini-live-duplex-1", booked.Model)
	assert.Equal(t, "cred-gemini", booked.ModelProviderID)
}

func TestInteractionsSocketSendsTheModelItBooked(t *testing.T) {
	t.Parallel()
	g := newSocketGateway(t, &brokerWorld{}, nil)
	client, _, err := g.dial(interactionsRoute, bearer(socketVirtualKey))
	require.NoError(t, err)
	create := `{"event_type":"interaction.create","model":" gemini/gemini-live-duplex-1 "}`
	require.NoError(t, client.Write(context.Background(), websocket.MessageText, []byte(create)))
	assert.Equal(t, "gemini-live-duplex-1", gjson.Get(g.vendor.frame(), "model").String())
	assert.Equal(t, "gemini-live-duplex-1", g.reservation().Model)
}

// @scenario "A duplex client resumes an interaction on a new connection"
func TestInteractionsSocketResumesAnInteraction(t *testing.T) {
	t.Parallel()
	g := newSocketGateway(t, &brokerWorld{}, nil)

	client, _, err := g.dial(interactionsRoute+"?model=gemini/gemini-live-duplex-1", bearer(socketVirtualKey))
	require.NoError(t, err)
	connect := `{ "event_type":"interaction.connect", "id":"int_1" }`
	require.NoError(t, client.Write(context.Background(), websocket.MessageText, []byte(connect)))

	assert.Equal(t, connect, g.vendor.frame(), "Google's connect event names no model and none is added")
	g.vendor.mu.Lock()
	assert.Equal(t, interactionsRoute, g.vendor.urls[0], "the model stays with the gateway")
	g.vendor.mu.Unlock()
	assert.Equal(t, "gemini-live-duplex-1", g.reservation().Model)
}

// @scenario "A Google Cloud key does not serve the duplex socket"
func TestInteractionsSocketRefusesAGoogleCloudKey(t *testing.T) {
	t.Parallel()
	g := newSocketGateway(t, &brokerWorld{}, nil, app.WithAuth(&mockAuth{
		resolveFn: func(context.Context, string) (*domain.Bundle, error) {
			bundle := testBundle()
			bundle.Credentials = []domain.Credential{{ID: "cred-cloud", ProviderID: domain.ProviderGemini, APIKey: "cloud-key",
				Extra: map[string]string{"project_id": "acme", "region": "europe-west4"}}}
			return bundle, nil
		},
	}))
	client, _, err := g.dial(interactionsRoute, bearer(socketVirtualKey))
	require.NoError(t, err)
	create := `{"event_type":"interaction.create","model":"gemini-live-duplex-1"}`
	require.NoError(t, client.Write(context.Background(), websocket.MessageText, []byte(create)))

	frame, err := readSocket(t, client)
	require.NoError(t, err)
	assert.Equal(t, "model_provider_not_bound", gjson.Get(frame, "error.code").String(), frame)
	_, err = readSocket(t, client)
	assert.Equal(t, websocket.StatusPolicyViolation, websocket.CloseStatus(err))
	assert.Zero(t, g.vendor.dialed())
}

// @scenario "A duplex first frame the gateway cannot book is refused"
func TestInteractionsSocketRefusesAFirstFrameItCannotBook(t *testing.T) {
	t.Parallel()
	world := &brokerWorld{config: domain.BundleConfig{AllowedModels: []string{"gemini-live-duplex-1", "gemini-live-duplex-2", "gemini-live-1"}}}
	g := newSocketGateway(t, world, nil)

	for name, tc := range map[string]struct{ frame, code string }{
		"not an opening event":        {`{"event_type":"input.audio.append","data":"QUJD"}`, "bad_request"},
		"create without a model":      {`{"event_type":"interaction.create"}`, "bad_request"},
		"connect without a model":     {`{"event_type":"interaction.connect","id":"int_1"}`, "bad_request"},
		"model outside the allowlist": {`{"event_type":"interaction.create","model":"gemini-live-duplex-9"}`, "model_not_allowed"},
		"duplex model with no price":  {`{"event_type":"interaction.create","model":"gemini-live-duplex-2"}`, "bad_request"},
		"model billed by token":       {`{"event_type":"interaction.create","model":"gemini-live-1"}`, "bad_request"},
	} {
		client, _, err := g.dial(interactionsRoute, bearer(socketVirtualKey))
		require.NoError(t, err, name)
		require.NoError(t, client.Write(context.Background(), websocket.MessageText, []byte(tc.frame)), name)

		frame, err := readSocket(t, client)
		require.NoError(t, err, name)
		assert.Equal(t, "error", gjson.Get(frame, "event_type").String(), name)
		assert.Equal(t, tc.code, gjson.Get(frame, "error.code").String(), name+": "+frame)
		_, err = readSocket(t, client)
		assert.Equal(t, websocket.StatusPolicyViolation, websocket.CloseStatus(err), name)
	}
	assert.Zero(t, g.vendor.dialed())
	g.world.mu.Lock()
	defer g.world.mu.Unlock()
	assert.Empty(t, g.world.reserved, "nothing is booked")
}
