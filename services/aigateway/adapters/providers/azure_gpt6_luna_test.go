package providers

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Spec: specs/ai-gateway/azure-endpoint-from-api-base.feature
//
// gpt-6-luna on an Azure OpenAI resource, through the real dispatch against a
// local server standing in for the resource. The answers are the shapes the
// Azure v1 API returns for chat completions and Responses.

const azureLunaChatAnswer = `{"id":"chatcmpl-az","object":"chat.completion","created":1766300000,` +
	`"model":"gpt-6-luna","choices":[{"index":0,"message":{"role":"assistant","content":"yes"},` +
	`"finish_reason":"stop"}],"usage":{"prompt_tokens":12,"completion_tokens":1,"total_tokens":13}}`

const azureLunaResponsesAnswer = `{"id":"resp_az","object":"response","created_at":1766300000,` +
	`"status":"completed","model":"gpt-6-luna","output":[{"type":"message","id":"msg_az",` +
	`"status":"completed","role":"assistant","content":[{"type":"output_text","text":"yes","annotations":[]}]}],` +
	`"usage":{"input_tokens":12,"output_tokens":1,"total_tokens":13}}`

type azureLunaCall struct {
	path, query, apiKey, auth string
	body                      []byte
}

type azureLunaResource struct {
	srv   *httptest.Server
	mu    sync.Mutex
	calls []azureLunaCall
}

func newAzureLunaResource(t *testing.T) *azureLunaResource {
	t.Helper()
	res := &azureLunaResource{}
	res.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		res.mu.Lock()
		res.calls = append(res.calls, azureLunaCall{
			path: r.URL.Path, query: r.URL.RawQuery, apiKey: r.Header.Get("api-key"),
			auth: r.Header.Get("Authorization"), body: body,
		})
		res.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		if strings.HasSuffix(r.URL.Path, "/responses") {
			_, _ = w.Write([]byte(azureLunaResponsesAnswer))
			return
		}
		_, _ = w.Write([]byte(azureLunaChatAnswer))
	}))
	t.Cleanup(res.srv.Close)
	return res
}

func (res *azureLunaResource) only(t *testing.T) azureLunaCall {
	t.Helper()
	res.mu.Lock()
	defer res.mu.Unlock()
	require.Len(t, res.calls, 1, "the call must reach the Azure resource exactly once")
	return res.calls[0]
}

func azureLunaCred(endpoint string, deployments map[string]string) domain.Credential {
	return domain.Credential{
		ID:            "mp-azure-eu",
		ProviderID:    domain.ProviderAzure,
		APIKey:        "az-eu-key",
		Extra:         map[string]string{"endpoint": endpoint, "api_version": "2025-04-01-preview"},
		DeploymentMap: deployments,
	}
}

func azureLunaRequest(kind domain.RequestType, body string) *domain.Request {
	return &domain.Request{
		Type:     kind,
		Model:    "azure/gpt-6-luna",
		Resolved: &domain.ResolvedModel{ModelID: "gpt-6-luna", ProviderID: domain.ProviderAzure},
		Body:     []byte(body),
	}
}

// @scenario "A gpt-6-luna chat completion on an Azure credential reaches the resource's v1 chat route"
func TestDispatch_Azure_Gpt6Luna_Chat(t *testing.T) {
	res := newAzureLunaResource(t)
	router := azureRouter(t)
	body := `{"model":"gpt-6-luna","messages":[{"role":"user","content":"Is the sky blue?"}],"max_completion_tokens":16}`

	resp, err := router.Dispatch(context.Background(),
		azureLunaRequest(domain.RequestTypeChat, body),
		azureLunaCred(res.srv.URL+"/openai/v1/", map[string]string{"gpt-6-luna": "luna-eu-datazone"}))

	require.NoError(t, err)
	assert.Equal(t, http.StatusOK, resp.StatusCode)
	call := res.only(t)
	assert.Equal(t, "/openai/v1/chat/completions", call.path, "an endpoint that names the v1 route must not double it")
	assert.Equal(t, "az-eu-key", call.apiKey)
	assert.Empty(t, call.auth)
	assert.Equal(t, "luna-eu-datazone", gjson.GetBytes(call.body, "model").String())
	assert.Equal(t, int64(16), gjson.GetBytes(call.body, "max_completion_tokens").Int(),
		"gpt-6 takes max_completion_tokens, and it must reach Azure as sent")
	assert.Equal(t, 12, resp.Usage.PromptTokens)
	assert.Equal(t, 1, resp.Usage.CompletionTokens)
}

// @scenario "A gpt-6-luna Responses call on an Azure credential reaches the resource's v1 Responses route"
func TestDispatch_Azure_Gpt6Luna_Responses(t *testing.T) {
	res := newAzureLunaResource(t)
	router := azureRouter(t)
	body := `{"model":"gpt-6-luna","input":"Is the sky blue?","reasoning":{"effort":"high"},"max_output_tokens":1100}`

	resp, err := router.Dispatch(context.Background(),
		azureLunaRequest(domain.RequestTypeResponses, body),
		azureLunaCred(res.srv.URL, map[string]string{"gpt-6-luna": "luna-eu-datazone"}))

	require.NoError(t, err)
	assert.Equal(t, http.StatusOK, resp.StatusCode)
	call := res.only(t)
	assert.Equal(t, "/openai/v1/responses", call.path)
	assert.Equal(t, "az-eu-key", call.apiKey)
	assert.Equal(t, "luna-eu-datazone", gjson.GetBytes(call.body, "model").String())
	assert.Equal(t, "high", gjson.GetBytes(call.body, "reasoning.effort").String())
	assert.Equal(t, "yes", gjson.GetBytes(resp.Body, "output.0.content.0.text").String())
	assert.Equal(t, 12, resp.Usage.PromptTokens)
	assert.Equal(t, 1, resp.Usage.CompletionTokens)
}

func TestAzureResourceEndpoint(t *testing.T) {
	const root = "https://lw-eu.openai.azure.com"
	for _, raw := range []string{root, root + "/", root + "/openai", root + "/openai/", root + "/openai/v1", root + "/openai/v1/", " " + root + " "} {
		assert.Equal(t, root, azureResourceEndpoint(raw), raw)
	}
	for _, host := range []string{"https://lw-eu.cognitiveservices.azure.com", "https://lw-eu.services.ai.azure.com"} {
		assert.Equal(t, host, azureResourceEndpoint(host+"/openai/v1/"), host)
	}
	assert.Equal(t, "https://apim.example.net/team-a", azureResourceEndpoint("https://apim.example.net/team-a/"),
		"a gateway endpoint keeps its own path")
	assert.Equal(t, "https://apim.example.net/openai", azureResourceEndpoint("https://apim.example.net/openai/"),
		"a proxy whose own prefix is /openai keeps it")
	assert.Equal(t, "https://apim.example.net/team-a", azureResourceEndpoint("https://apim.example.net/team-a/openai/v1/"))
	for _, base := range []string{root, "https://apim.example.net/team-a"} {
		assert.Equal(t, base, azureResourceEndpoint(base+"/openai/deployments/luna/"), "a full deployment address is cut back to its root")
	}
}
