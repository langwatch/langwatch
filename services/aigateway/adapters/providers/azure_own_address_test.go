package providers

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Spec: specs/ai-gateway/azure-own-addresses.feature

const (
	azureNotFoundAnswer  = `{"error":{"code":"404","message":"Resource not found"}}`
	azureEmbeddingAnswer = `{"object":"list","data":[{"object":"embedding","index":0,"embedding":[0.1,0.2]}],` +
		`"model":"text-embedding-3-small","usage":{"prompt_tokens":3,"total_tokens":3}}`
	azureChatStream = "data: {\"id\":\"c1\",\"object\":\"chat.completion.chunk\",\"created\":1,\"model\":\"gpt-6-luna\"," +
		"\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\",\"content\":\"yes\"},\"finish_reason\":null}]}\n\n" +
		"data: {\"id\":\"c1\",\"object\":\"chat.completion.chunk\",\"created\":1,\"model\":\"gpt-6-luna\"," +
		"\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}]," +
		"\"usage\":{\"prompt_tokens\":12,\"completion_tokens\":1,\"total_tokens\":13}}\n\ndata: [DONE]\n\n"
)

type ownAddressCall struct {
	uri    string
	path   string
	header http.Header
	body   []byte
}

// ownAddress stands in for an Azure address: it serves the paths containing
// one of its routes and answers Azure's 404 to every other.
type ownAddress struct {
	srv    *httptest.Server
	mu     sync.Mutex
	routes []string
	calls  []ownAddressCall
}

func newOwnAddress(t *testing.T, routes ...string) *ownAddress {
	t.Helper()
	a := &ownAddress{routes: routes}
	a.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		a.mu.Lock()
		a.calls = append(a.calls, ownAddressCall{uri: r.RequestURI, path: r.URL.Path, header: r.Header.Clone(), body: body})
		served := false
		for _, route := range a.routes {
			served = served || strings.Contains(r.URL.Path, route)
		}
		a.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		switch {
		case !served:
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(azureNotFoundAnswer))
		case strings.HasSuffix(r.URL.Path, "/embeddings"):
			_, _ = w.Write([]byte(azureEmbeddingAnswer))
		case gjson.GetBytes(body, "stream").Bool():
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = w.Write([]byte(azureChatStream))
		case strings.HasSuffix(r.URL.Path, "/responses"):
			_, _ = w.Write([]byte(azureLunaResponsesAnswer))
		default:
			_, _ = w.Write([]byte(azureLunaChatAnswer))
		}
	}))
	t.Cleanup(a.srv.Close)
	return a
}

func (a *ownAddress) serve(routes ...string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.routes = routes
}

// taken returns the calls received since the last time and forgets them.
func (a *ownAddress) taken() []ownAddressCall {
	a.mu.Lock()
	defer a.mu.Unlock()
	calls := a.calls
	a.calls = nil
	return calls
}

func (a *ownAddress) paths() []string {
	paths := []string{}
	for _, call := range a.taken() {
		paths = append(paths, call.path)
	}
	return paths
}

func ownAddressCred(endpoint string, extra map[string]string) domain.Credential {
	cred := domain.Credential{
		ID:            "nlpgo-inline-azure",
		ProviderID:    domain.ProviderAzure,
		APIKey:        "az-own-key",
		Extra:         map[string]string{"api_base": endpoint, "api_version": "2024-06-01"},
		DeploymentMap: map[string]string{"gpt-6-luna": "luna judge"},
	}
	for name, value := range extra {
		cred.Extra[name] = value
	}
	return cred
}

const ownAddressChatBody = `{"model":"gpt-6-luna","messages":[{"role":"user","content":"Is the sky blue?"}]}`

func dispatchOwnChat(t *testing.T, router *BifrostRouter, cred domain.Credential) *domain.Response {
	t.Helper()
	resp, err := router.Dispatch(context.Background(), azureLunaRequest(domain.RequestTypeChat, ownAddressChatBody), cred)
	require.NoError(t, err)
	return resp
}

// drainStream returns every chunk of a stream as one string.
func drainOwnStream(t *testing.T, stream domain.StreamIterator, err error) string {
	t.Helper()
	require.NoError(t, err)
	defer func() { _ = stream.Close() }()
	var out strings.Builder
	for stream.Next(context.Background()) {
		out.Write(stream.Chunk())
	}
	if streamErr := stream.Err(); streamErr != nil && !errors.Is(streamErr, io.EOF) {
		require.NoError(t, streamErr)
	}
	return out.String()
}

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
				base: named, path: "/chat/completions?api-version=2024-06-01", wire: "luna judge", orV1: true, v1First: true,
			}, target, saved)
		}
	}
}

// resourceRouter sends an Azure resource host to a local address, so the calls
// to a real resource name can be read.
func resourceRouter(t *testing.T, address *ownAddress) (router *BifrostRouter, endpoint string) {
	t.Helper()
	u, err := url.Parse(address.srv.URL)
	require.NoError(t, err)
	const host = "acme.openai.azure.com"
	router, err = NewBifrostRouter(context.Background(), BifrostOptions{
		Logger: zap.NewNop(), AllowedEndpointHosts: []string{host},
		lookup: func(context.Context, string) ([]netip.Addr, error) {
			return []netip.Addr{netip.MustParseAddr(u.Hostname())}, nil
		},
	})
	require.NoError(t, err)
	t.Cleanup(router.Close)
	return router, "http://" + net.JoinHostPort(host, u.Port())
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

// @scenario "An own address that serves only the v1 route still answers"
func TestAzureOwnAddress_FallsBackToV1Once(t *testing.T) {
	address := newOwnAddress(t, "/openai/v1/")
	router := azureRouter(t)
	cred := ownAddressCred(address.srv.URL, map[string]string{"extra_headers": `{"X-Team":"judges"}`})

	resp := dispatchOwnChat(t, router, cred)

	assert.Equal(t, http.StatusOK, resp.StatusCode)
	calls := address.taken()
	require.Len(t, calls, 2)
	assert.Equal(t, "/openai/v1/chat/completions", calls[1].uri)
	assert.Equal(t, []string{"az-own-key"}, calls[1].header.Values("api-key"))
	assert.Equal(t, "judges", calls[1].header.Get("X-Team"))
	assert.Equal(t, "luna judge", gjson.GetBytes(calls[1].body, "model").String())

	assert.Equal(t, http.StatusOK, dispatchOwnChat(t, router, cred).StatusCode)
	assert.Equal(t, []string{"/openai/v1/chat/completions"}, address.paths())
}

// @scenario "A kept route that stops answering is looked for again"
func TestAzureOwnAddress_ForgetsARouteThatAnswers404(t *testing.T) {
	address := newOwnAddress(t, "/openai/v1/")
	router := azureRouter(t)
	cred := ownAddressCred(address.srv.URL, nil)
	dispatchOwnChat(t, router, cred)

	address.serve("/deployments/")
	assert.Equal(t, http.StatusNotFound, dispatchOwnChat(t, router, cred).StatusCode)
	assert.Equal(t, http.StatusOK, dispatchOwnChat(t, router, cred).StatusCode)

	memory := newAzureRouteMemory()
	memory.keep("a", true)
	memory.now = func() time.Time { return time.Now().Add(azureRouteTTL + time.Minute) }
	_, kept := memory.get("a")
	assert.False(t, kept, "a route is kept for an hour")
}

// @scenario "With the switch on a 404 is not tried elsewhere"
func TestAzureOwnAddress_GatewaySwitchNeverFallsBack(t *testing.T) {
	address := newOwnAddress(t, "/openai/v1/")

	resp := dispatchOwnChat(t, azureRouter(t), ownAddressCred(address.srv.URL+"/openai", map[string]string{"use_azure_gateway": "true"}))

	assert.Equal(t, http.StatusNotFound, resp.StatusCode)
	assert.JSONEq(t, azureNotFoundAnswer, string(resp.Body))
	assert.Len(t, address.paths(), 1)
}

// @scenario "Two credentials on one address do not share a kept route"
func TestAzureOwnAddress_RouteIsKeptPerCredential(t *testing.T) {
	first := ownAddressCred("https://apim.example.net", nil)
	second := first
	second.APIKey = "another-key"
	assert.Equal(t, first.ID, second.ID, "inline credentials all carry one id")
	target := azureOwnTarget{base: "https://apim.example.net", wire: "luna"}
	assert.NotEqual(t, azureRouteKey(first, target, azureChatOp), azureRouteKey(second, target, azureChatOp))
	other := target
	other.wire = "another"
	assert.NotEqual(t, azureRouteKey(first, target, azureChatOp), azureRouteKey(first, other, azureChatOp), "nor do two deployments")
}

// @scenario "Extra headers reach a plain resource and an own address"
func TestAzureOwnAddress_ExtraHeaders(t *testing.T) {
	address := newOwnAddress(t, "/openai/")
	router := azureRouter(t)
	extra := map[string]string{"extra_headers": `{"x-team":"judges","api-key":"az-own-key"}`}

	for _, suffix := range []string{"/openai/v1", "/openai"} {
		dispatchOwnChat(t, router, ownAddressCred(address.srv.URL+suffix, extra))
		calls := address.taken()
		require.Len(t, calls, 1)
		assert.Equal(t, []string{"judges"}, calls[0].header.Values("X-Team"), suffix)
		assert.Equal(t, []string{"az-own-key"}, calls[0].header.Values("api-key"), suffix)
	}

	extra["use_azure_gateway"] = "true"
	dispatchOwnChat(t, router, ownAddressCred(address.srv.URL+"/openai", extra))
	calls := address.taken()
	require.Len(t, calls, 1)
	assert.Equal(t, "Bearer az-own-key", calls[0].header.Get("Authorization"))
	assert.Equal(t, []string{"az-own-key"}, calls[0].header.Values("api-key"), "a saved api-key header is sent as saved")
}

// @scenario "Extra headers that would change the request itself are not sent"
func TestAzureOwnAddress_UnsafeExtraHeaders(t *testing.T) {
	cred := ownAddressCred("https://apim.example.net", map[string]string{
		"extra_headers": `{"Host":"other.example","content-length":"1","Transfer-Encoding":"chunked","X-Bad":"a\r\nb","X Bad":"a","X-Team":"judges"}`,
	})
	assert.Equal(t, http.Header{"X-Team": {"judges"}}, domain.AzureExtraHeaders(cred))

	cred.Extra["extra_headers"] = "not json"
	assert.Empty(t, domain.AzureExtraHeaders(cred))
	assert.Nil(t, azureV1Headers(cred))

	cred.ProviderID = domain.ProviderOpenAI
	cred.Extra["extra_headers"] = `{"X-Team":"judges"}`
	assert.Nil(t, domain.AzureExtraHeaders(cred), "only Azure rows carry extra headers here")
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
