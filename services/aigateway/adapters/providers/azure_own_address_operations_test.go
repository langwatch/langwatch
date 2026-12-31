package providers

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Spec: specs/ai-gateway/azure-own-addresses.feature

// @scenario "A streamed answer behind an own address"
func TestAzureOwnAddress_Stream(t *testing.T) {
	address := newOwnAddress(t, "/deployments/")
	router := azureRouter(t)
	body := strings.Replace(ownAddressChatBody, "{", `{"stream":true,`, 1)

	stream, err := router.DispatchStream(context.Background(), azureLunaRequest(domain.RequestTypeChat, body), ownAddressCred(address.srv.URL, nil))

	assert.Contains(t, drainOwnStream(t, stream, err), "yes")
	assert.Equal(t, []string{"/openai/deployments/luna judge/chat/completions"}, address.paths())

	address.serve("/openai/v1/")
	stream, err = azureRouter(t).DispatchStream(context.Background(), azureLunaRequest(domain.RequestTypeChat, body), ownAddressCred(address.srv.URL, nil))
	assert.Contains(t, drainOwnStream(t, stream, err), "yes", "a stream that did not open is tried on v1")
	assert.Equal(t, []string{"/openai/deployments/luna judge/chat/completions", "/openai/v1/chat/completions"}, address.paths())
}

// @scenario "Embeddings behind an own address"
func TestAzureOwnAddress_Embeddings(t *testing.T) {
	address := newOwnAddress(t, "/deployments/")

	resp, err := azureRouter(t).Dispatch(context.Background(),
		azureLunaRequest(domain.RequestTypeEmbeddings, `{"model":"gpt-6-luna","input":"hello"}`), ownAddressCred(address.srv.URL, nil))

	require.NoError(t, err)
	assert.Equal(t, http.StatusOK, resp.StatusCode)
	assert.Equal(t, 3, resp.Usage.PromptTokens)
	calls := address.taken()
	require.Len(t, calls, 1)
	assert.Equal(t, "/openai/deployments/luna%20judge/embeddings?api-version=2024-06-01", calls[0].uri)
}

// @scenario "Responses and Messages calls behind an own address become chat completions"
func TestAzureOwnAddress_ResponsesAndMessages(t *testing.T) {
	const chatPath = "/openai/deployments/luna judge/chat/completions"
	calls := []struct {
		kind               domain.RequestType
		body, answer, sent string
	}{
		{domain.RequestTypeResponses, `{"model":"gpt-6-luna","input":"Is the sky blue?"}`, "output.#.content.0.text", "response.completed"},
		{domain.RequestTypeMessages, `{"model":"gpt-6-luna","max_tokens":50,"messages":[{"role":"user","content":"Is the sky blue?"}]}`, "content.#.text", "message_stop"},
	}
	for _, gateway := range []string{"", "true"} {
		for _, call := range calls {
			t.Run(string(call.kind)+" switch="+gateway, func(t *testing.T) {
				address := newOwnAddress(t, "/deployments/")
				router := azureRouter(t)
				cred := ownAddressCred(address.srv.URL+"/openai", map[string]string{"use_azure_gateway": gateway})

				resp, err := router.Dispatch(context.Background(), azureLunaRequest(call.kind, call.body), cred)

				require.NoError(t, err)
				assert.Equal(t, http.StatusOK, resp.StatusCode, string(resp.Body))
				assert.Contains(t, gjson.GetBytes(resp.Body, call.answer).String(), "yes", string(resp.Body))
				assert.Equal(t, 12, resp.Usage.PromptTokens)
				paths := address.paths()
				assert.Equal(t, chatPath, paths[len(paths)-1])
				if gateway == "true" {
					assert.Len(t, paths, 1)
				}

				body := strings.Replace(call.body, "{", `{"stream":true,`, 1)
				stream, err := router.DispatchStream(context.Background(), azureLunaRequest(call.kind, body), cred)
				out := drainOwnStream(t, stream, err)
				assert.Contains(t, out, call.sent)
				assert.Contains(t, out, "yes")
				assert.Equal(t, []string{chatPath}, address.paths(), "the route that answered is kept")
			})
		}
	}
}

// @scenario "Answers of an own address name Azure and keep every parameter"
func TestAzureOwnAddress_ReadsAsAzure(t *testing.T) {
	address := newOwnAddress(t, "/deployments/")
	router := azureRouter(t)
	cred := ownAddressCred(address.srv.URL+"/?subscription-key=abc", nil)
	body := strings.Replace(ownAddressChatBody, "{", `{"store":true,"prompt_cache_key":"judge-1","verbosity":"low",`, 1)

	resp, err := router.Dispatch(context.Background(), azureLunaRequest(domain.RequestTypeChat, body), cred)
	require.NoError(t, err)
	assert.Equal(t, "azure", gjson.GetBytes(resp.Body, "extra_fields.provider").String(), string(resp.Body))
	stream, err := router.DispatchStream(context.Background(), azureLunaRequest(domain.RequestTypeChat, strings.Replace(body, "{", `{"stream":true,`, 1)), cred)
	out := drainOwnStream(t, stream, err)
	assert.Contains(t, out, `"provider":"azure"`)
	assert.NotContains(t, out+string(resp.Body), azureOwnPrefix)

	calls := address.taken()
	require.Len(t, calls, 2)
	for _, call := range calls {
		assert.True(t, gjson.GetBytes(call.body, "store").Bool(), string(call.body))
		assert.Equal(t, "judge-1", gjson.GetBytes(call.body, "prompt_cache_key").String())
		assert.Equal(t, "low", gjson.GetBytes(call.body, "verbosity").String())
		assert.Contains(t, call.uri, "subscription-key=abc")
	}

	address.serve("/openai/v1/")
	dispatchOwnChat(t, azureRouter(t), cred)
	calls = address.taken()
	require.Len(t, calls, 2)
	assert.Equal(t, "/openai/v1/chat/completions", calls[1].uri, "the saved query goes with the deployment route only")
}
