package cmd

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/pkg/health"
	"github.com/langwatch/langwatch/services/aigateway/dispatcher"
	"github.com/langwatch/langwatch/services/nlpgo/adapters/httpapi"
)

// @scenario "The settings the NLP service gets decide the address that is called"
func TestPlaygroundProxy_AzureAddressOfTheProvider(t *testing.T) {
	var got *http.Request
	azure := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = r.Clone(context.Background())
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"id":"c1","object":"chat.completion","created":1,"model":"luna",` +
			`"choices":[{"index":0,"message":{"role":"assistant","content":"yes"},"finish_reason":"stop"}]}`))
	}))
	t.Cleanup(azure.Close)
	disp, err := dispatcher.New(context.Background(), dispatcher.Options{})
	require.NoError(t, err)
	t.Cleanup(disp.Close)
	probes := health.New("test")
	probes.MarkStarted()
	router := httpapi.NewRouter(httpapi.RouterDeps{
		Health: probes, Version: "test", PlaygroundProxy: httpapi.NewPlaygroundProxyFromShim(playgroundDispatcherShim{disp: disp}),
	})

	for _, c := range []struct{ name, base, gateway, uri, authorization, apiKey string }{
		{"a gateway", "/team/openai/", "true", "/team/openai/deployments/luna/chat/completions?api-version=2024-06-01", "Bearer az-key", ""},
		{"a gateway without /openai", "/aoai", "true", "/aoai/chat/completions?api-version=2024-06-01", "Bearer az-key", ""},
		{"a proxy", "", "", "/openai/deployments/luna/chat/completions?api-version=2024-06-01", "", "az-key"},
		{"a deployment link", "/openai/deployments/named/chat/completions?api-version=2025-01-01-preview", "", "/openai/deployments/named/chat/completions?api-version=2025-01-01-preview", "", "az-key"},
		{"a v1 address", "/openai/v1", "", "/openai/v1/chat/completions", "", "az-key"},
	} {
		t.Run(c.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodPost, "/go/proxy/v1/chat/completions",
				strings.NewReader(`{"model":"azure/luna","messages":[{"role":"user","content":"hi"}]}`))
			for name, value := range map[string]string{
				"Content-Type": "application/json", "x-litellm-model": "azure/luna", "x-litellm-api_key": "az-key",
				"x-litellm-api_base": azure.URL + c.base, "x-litellm-api_version": "2024-06-01",
				"x-litellm-use_azure_gateway": c.gateway, "x-litellm-extra_headers": `{"X-Team":"judges"}`,
			} {
				if value != "" {
					req.Header.Set(name, value)
				}
			}
			rec := httptest.NewRecorder()

			router.ServeHTTP(rec, req)

			require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
			assert.Equal(t, c.uri, got.RequestURI)
			assert.Equal(t, c.authorization, got.Header.Get("Authorization"))
			assert.Equal(t, c.apiKey, got.Header.Get("api-key"))
			assert.Equal(t, "judges", got.Header.Get("X-Team"))
		})
	}
}
