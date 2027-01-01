package providers

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Spec: specs/ai-gateway/azure-own-addresses.feature

// @scenario "A judge call behind an API Management gateway reaches the deployment route"
func TestAzureOwnAddress_GatewayDeploymentRoute(t *testing.T) {
	for _, suffix := range []string{"/team/openai/", "/team/openai"} {
		address := newOwnAddress(t, "/deployments/")
		cred := ownAddressCred(address.srv.URL+suffix, map[string]string{"use_azure_gateway": "true"})

		resp := dispatchOwnChat(t, azureRouter(t), cred)

		assert.Equal(t, http.StatusOK, resp.StatusCode)
		assert.Equal(t, 12, resp.Usage.PromptTokens)
		calls := address.taken()
		require.Len(t, calls, 1)
		assert.Equal(t, "/team/openai/deployments/luna%20judge/chat/completions?api-version=2024-06-01", calls[0].uri)
		assert.Equal(t, []string{"Bearer az-own-key"}, calls[0].header.Values("Authorization"))
		assert.Empty(t, calls[0].header.Get("api-key"))
		assert.Equal(t, "luna judge", gjson.GetBytes(calls[0].body, "model").String())
	}
}

// @scenario "A gateway address without /openai is called as saved"
func TestAzureOwnAddress_GatewayWithoutOpenAIPath(t *testing.T) {
	address := newOwnAddress(t, "/llm/")
	cred := ownAddressCred(address.srv.URL+"/llm/luna", map[string]string{"use_azure_gateway": "true"})

	resp := dispatchOwnChat(t, azureRouter(t), cred)

	assert.Equal(t, http.StatusOK, resp.StatusCode)
	calls := address.taken()
	require.Len(t, calls, 1)
	assert.Equal(t, "/llm/luna/chat/completions?api-version=2024-06-01", calls[0].uri)
	assert.Equal(t, "Bearer az-own-key", calls[0].header.Get("Authorization"))
}

// @scenario "A full deployment address is used as written"
func TestAzureOwnAddress_FullDeploymentAddress(t *testing.T) {
	address := newOwnAddress(t, "/deployments/named/")
	cred := ownAddressCred(address.srv.URL+"/openai/deployments/named/", nil)

	resp := dispatchOwnChat(t, azureRouter(t), cred)

	assert.Equal(t, http.StatusOK, resp.StatusCode)
	calls := address.taken()
	require.Len(t, calls, 1)
	assert.Equal(t, "/openai/deployments/named/chat/completions?api-version=2024-06-01", calls[0].uri)
	assert.Equal(t, []string{"az-own-key"}, calls[0].header.Values("api-key"))
	assert.Empty(t, calls[0].header.Get("Authorization"))
}

// @scenario "A full link copied from Azure is called at the address it names"
func TestAzureOwnAddress_FullLink(t *testing.T) {
	address := newOwnAddress(t, "/deployments/named/")
	link := address.srv.URL + "/openai/deployments/named/chat/completions?api-version=2025-01-01-preview&tenant=example"

	resp := dispatchOwnChat(t, azureRouter(t), ownAddressCred(link, nil))

	assert.Equal(t, http.StatusOK, resp.StatusCode)
	calls := address.taken()
	require.Len(t, calls, 1)
	assert.Equal(t, "/openai/deployments/named/chat/completions?api-version=2025-01-01-preview&tenant=example", calls[0].uri)
}

// @scenario "A full link without a version gets the saved one, or the default"
func TestAzureOwnAddress_FullLinkWithoutAVersion(t *testing.T) {
	address := newOwnAddress(t, "/deployments/named/")
	cred := ownAddressCred(address.srv.URL+"/openai/deployments/named/chat/completions", nil)
	router := azureRouter(t)

	for _, version := range []string{"2024-06-01", azureDefaultAPIVersion} {
		assert.Equal(t, http.StatusOK, dispatchOwnChat(t, router, cred).StatusCode)
		calls := address.taken()
		require.Len(t, calls, 1)
		assert.Equal(t, "/openai/deployments/named/chat/completions?api-version="+version, calls[0].uri)
		delete(cred.Extra, "api_version")
	}
}

// @scenario "An address ending in /openai/v1 is called there once"
func TestAzureOwnAddress_V1Address(t *testing.T) {
	address := newOwnAddress(t, "/openai/v1/")
	router := azureRouter(t)
	for _, suffix := range []string{"/openai/v1", "/openai/v1/"} {
		for _, gateway := range []string{"", "true"} {
			cred := ownAddressCred(address.srv.URL+suffix, map[string]string{"use_azure_gateway": gateway})
			assert.Equal(t, http.StatusOK, dispatchOwnChat(t, router, cred).StatusCode)
			assert.Equal(t, []string{"/openai/v1/chat/completions"}, address.paths(), suffix)
		}
	}
}

// @scenario "A chat completion with tools stays one on the deployment"
func TestAzureOwnAddress_ToolCalls(t *testing.T) {
	const answer = `{"id":"c1","object":"chat.completion","created":1,"model":"gpt-6-luna","choices":[{"index":0,` +
		`"message":{"role":"assistant","content":null,"tool_calls":[{"id":"t1","type":"function",` +
		`"function":{"name":"verdict","arguments":"{\"passed\":true}"}}]},"finish_reason":"tool_calls"}],` +
		`"usage":{"prompt_tokens":12,"completion_tokens":4,"total_tokens":16}}`
	const body = `{"model":"gpt-6-luna","messages":[{"role":"user","content":"Is the sky blue?"}],"reasoning_effort":"none",` +
		`"tools":[{"type":"function","function":{"name":"verdict","parameters":{"type":"object","properties":{"passed":{"type":"boolean"}}}}}],` +
		`"tool_choice":{"type":"function","function":{"name":"verdict"}}}`
	var calls []ownAddressCall
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sent, _ := io.ReadAll(r.Body)
		calls = append(calls, ownAddressCall{path: r.URL.Path, body: sent})
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(answer))
	}))
	t.Cleanup(srv.Close)

	for _, endpoint := range []string{srv.URL, srv.URL + "/openai/deployments/luna%20judge", srv.URL + "/openai/deployments/luna%20judge/chat/completions"} {
		calls = nil
		resp, err := azureRouter(t).Dispatch(context.Background(), azureLunaRequest(domain.RequestTypeChat, body), ownAddressCred(endpoint, nil))
		require.NoError(t, err)
		require.Len(t, calls, 1, endpoint)
		assert.Equal(t, "/openai/deployments/luna judge/chat/completions", calls[0].path)
		assert.Equal(t, "verdict", gjson.GetBytes(calls[0].body, "tools.0.function.name").String())
		assert.Equal(t, "verdict", gjson.GetBytes(calls[0].body, "tool_choice.function.name").String())
		assert.Equal(t, "none", gjson.GetBytes(calls[0].body, "reasoning_effort").String())
		assert.JSONEq(t, `{"passed":true}`, gjson.GetBytes(resp.Body, "choices.0.message.tool_calls.0.function.arguments").String())
	}
}

// @scenario "A resource saved with a deployment behind its host"
func TestAzureOwnAddress_ResourceWithADeploymentPath(t *testing.T) {
	const named = "https://acme.openai.azure.com/openai/deployments/named"
	for _, saved := range []string{
		named, named + "/", named + "?api-version=2024-06-01", named + "/chat/completions?api-version=2024-06-01", named + "/chat/completions/",
	} {
		assert.Equal(t, "https://acme.openai.azure.com", azureResourceEndpoint(saved), saved)
		for _, gateway := range []string{"", "true"} {
			target, own := azureOwnTargetFor(ownAddressCred(saved, map[string]string{"use_azure_gateway": gateway}), "gpt-6-luna", azureChatOp)
			require.True(t, own, saved)
			assert.Equal(t, azureOwnTarget{
				base: named, path: "/chat/completions?api-version=2024-06-01", wire: "luna judge", resource: true, named: true, v1: "https://acme.openai.azure.com",
			}, target, saved)
		}
	}
}

// @scenario "A resource saved with a deployment behind its host"
func TestAzureOwnAddress_ResourceWithADeploymentPathAnswers(t *testing.T) {
	for _, suffix := range []string{
		"/openai/deployments/named", "/openai/deployments/named/", "/openai/v1", "/openai/v1/chat/completions",
		"/openai/deployments/named/chat/completions?api-version=2024-06-01",
	} {
		address := newOwnAddress(t, "/openai/v1/")
		router, endpoint := resourceRouter(t, address)

		assert.Equal(t, http.StatusOK, dispatchOwnChat(t, router, ownAddressCred(endpoint+suffix, nil)).StatusCode, suffix)
		calls := address.taken()
		require.Len(t, calls, 1, suffix)
		assert.Equal(t, "/openai/v1/chat/completions", calls[0].uri, suffix)
		assert.Equal(t, "luna judge", gjson.GetBytes(calls[0].body, "model").String())
	}

	address := newOwnAddress(t, "/deployments/named/")
	router, endpoint := resourceRouter(t, address)
	cred := ownAddressCred(endpoint+"/openai/deployments/named", nil)
	assert.Equal(t, http.StatusOK, dispatchOwnChat(t, router, cred).StatusCode, "no deployment has the model's name")
	assert.Equal(t, []string{"/openai/v1/chat/completions", "/openai/deployments/named/chat/completions"}, address.paths())
}

// @scenario "A plain Azure resource stays on the v1 route"
func TestAzureOwnAddress_PlainResourceStaysOnV1(t *testing.T) {
	for _, endpoint := range []string{
		"https://acme.openai.azure.com", "https://acme.openai.azure.com/openai/", "https://acme.openai.azure.com/openai/v1/",
		"https://acme.openai.azure.com/openai/v1/chat/completions", "https://acme.openai.azure.com/openai/responses?api-version=2025-04-01-preview",
		"https://acme.cognitiveservices.azure.com", "https://acme.services.ai.azure.com/openai/deployments/",
		"https://apim.example.net/team/openai/v1", "https://apim.example.net/team/openai/v1/chat/completions", "",
	} {
		for _, gateway := range []string{"", "true"} {
			_, own := azureOwnTargetFor(ownAddressCred(endpoint, map[string]string{"use_azure_gateway": gateway}), "gpt-6-luna", azureChatOp)
			assert.False(t, own, "%q switch=%q", endpoint, gateway)
		}
	}
	_, own := azureOwnTargetFor(ownAddressCred("https://apim.example.net", nil), "claude-opus-5", azureChatOp)
	assert.False(t, own, "Claude on Azure keeps its Anthropic route")
}

func TestAzureOwnAddress_ErrorsNameAzure(t *testing.T) {
	address := newOwnAddress(t)
	router := azureRouter(t)
	bfCtx := bfschemas.NewBifrostContext(withCredential(context.Background(), ownAddressCred(address.srv.URL, nil)), time.Time{})
	text := "hi"
	req := &bfschemas.BifrostChatRequest{Provider: bfschemas.Azure, Model: "gpt-6-luna", Input: []bfschemas.ChatMessage{{
		Role: bfschemas.ChatMessageRoleUser, Content: &bfschemas.ChatMessageContent{ContentStr: &text},
	}}}

	_, berr := router.completeChat(bfCtx, req, ownAddressCred(address.srv.URL, nil))

	require.NotNil(t, berr)
	assert.Equal(t, bfschemas.Azure, berr.ExtraFields.RoutingInfo.Provider, "the derived provider key is ours, not the caller's")
}

// @scenario "A full deployment address is used as written"
func TestAzureOwnAddress_DeploymentNamedAsAnOperation(t *testing.T) {
	for _, name := range []string{"embeddings", "responses"} {
		address := newOwnAddress(t, "/deployments/"+name+"/")
		for _, suffix := range []string{"", "/", "/chat/completions"} {
			cred := ownAddressCred(address.srv.URL+"/openai/deployments/"+name+suffix, nil)

			assert.Equal(t, http.StatusOK, dispatchOwnChat(t, azureRouter(t), cred).StatusCode)
			assert.Equal(t, []string{"/openai/deployments/" + name + "/chat/completions"}, address.paths(), suffix)
		}
	}
}
