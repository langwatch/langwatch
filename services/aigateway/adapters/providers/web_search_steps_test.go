package providers

// OpenAI lists one web_search_call item per step of a web search: a search,
// opening a page or finding text in a page. Only the search step has a tool
// call cost, so only it counts as a web search.
// Spec: specs/ai-gateway/spend-rating.feature

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// searchSteps is an answer that searched once, opened a page and found text in it.
const searchSteps = `{"type":"web_search_call","id":"ws_1","status":"completed","action":{"type":"search","query":"acme news"}},` +
	`{"type":"web_search_call","id":"ws_2","status":"completed","action":{"type":"open_page","url":"https://example.com/acme"}},` +
	`{"type":"web_search_call","id":"ws_3","status":"completed","action":{"type":"find_in_page","url":"https://example.com/acme","pattern":"acme"}}`

// stepsWithoutAction is an older answer whose items name no action.
const stepsWithoutAction = `{"type":"web_search_call","id":"ws_1","status":"completed"},` +
	`{"type":"web_search_call","id":"ws_2","status":"completed"}`

// fakeOpenAIResponses answers /v1/responses in OpenAI's own shape, streamed or
// not, with the given web_search_call items ahead of the message.
func fakeOpenAIResponses(t *testing.T, items string) *httptest.Server {
	t.Helper()
	message := `{"type":"message","id":"msg_1","role":"assistant","status":"completed","content":[{"type":"output_text","text":"ok","annotations":[]}]}`
	output := "[" + items + "," + message + "]"
	usage := `{"input_tokens":30,"output_tokens":12,"total_tokens":42}`
	response := func(status, output, usage string) string {
		body := `{"id":"resp_1","object":"response","created_at":1767000000,"status":"` + status + `","model":"gpt-5-mini","output":` + output
		if usage != "" {
			body += `,"usage":` + usage
		}
		return body + "}"
	}
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sent, _ := io.ReadAll(r.Body)
		if !gjson.GetBytes(sent, "stream").Bool() {
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, response("completed", output, usage))
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		var frames strings.Builder
		frame := func(kind, data string) {
			frames.WriteString("event: " + kind + "\ndata: " + data + "\n\n")
		}
		frame("response.created", `{"type":"response.created","sequence_number":0,"response":`+response("in_progress", "[]", "")+`}`)
		for i, item := range gjson.Parse(output).Array() {
			index := strconv.Itoa(i)
			frame("response.output_item.added", `{"type":"response.output_item.added","sequence_number":`+strconv.Itoa(2*i+1)+`,"output_index":`+index+`,"item":`+item.Raw+`}`)
			frame("response.output_item.done", `{"type":"response.output_item.done","sequence_number":`+strconv.Itoa(2*i+2)+`,"output_index":`+index+`,"item":`+item.Raw+`}`)
		}
		frame("response.completed", `{"type":"response.completed","sequence_number":99,"response":`+response("completed", output, usage)+`}`)
		_, _ = io.WriteString(w, frames.String())
	}))
	t.Cleanup(provider.Close)
	return provider
}

// stepsRouter sends OpenAI calls to the fake on bifrost's own OpenAI provider;
// a credential base_url would take the chat-compatible lane instead.
func stepsRouter(t *testing.T, url string) *BifrostRouter {
	t.Helper()
	router, err := NewBifrostRouter(context.Background(), BifrostOptions{Logger: zap.NewNop(), OpenAIBackendURL: url, AllowedEndpointHosts: []string{"127.0.0.1"}})
	require.NoError(t, err)
	t.Cleanup(router.Close)
	return router
}

func openAIStepsCredential() domain.Credential {
	return domain.Credential{ID: "openai_1", ProviderID: domain.ProviderOpenAI, APIKey: "sk-test"}
}

func azureStepsCredential(url string) domain.Credential {
	return domain.Credential{ID: "azure_1", ProviderID: domain.ProviderAzure, APIKey: "az-test",
		Extra: map[string]string{"endpoint": url, "api_version": "2025-04-01-preview"}}
}

// stepsUsage sends one call on the given lane and returns the usage it recorded.
func stepsUsage(t *testing.T, router *BifrostRouter, cred domain.Credential, reqType domain.RequestType, stream bool) domain.Usage {
	t.Helper()
	body := `{"model":"gpt-5-mini","stream":` + strconv.FormatBool(stream) + `,"input":"acme news?","tools":[{"type":"web_search"}]}`
	if reqType == domain.RequestTypeMessages {
		body = `{"model":"gpt-5-mini","stream":` + strconv.FormatBool(stream) + `,"max_tokens":300,` +
			`"messages":[{"role":"user","content":"acme news?"}],"tools":[{"type":"web_search_20250305","name":"web_search"}]}`
	}
	req := &domain.Request{
		Type: reqType, Model: "gpt-5-mini", Body: []byte(body),
		Resolved: &domain.ResolvedModel{ProviderID: cred.ProviderID, ModelID: "gpt-5-mini"},
	}
	if !stream {
		resp, err := router.Dispatch(context.Background(), req, cred)
		require.NoError(t, err)
		return resp.Usage
	}
	it, err := router.DispatchStream(context.Background(), req, cred)
	require.NoError(t, err)
	for it.Next(context.Background()) {
		_ = it.Chunk()
	}
	require.NoError(t, it.Err())
	return it.Usage()
}

// @scenario "Only a search step of an OpenAI web search counts as a web search"
func TestWebSearchSteps_OnlyTheSearchStepCounts(t *testing.T) {
	for _, tc := range []struct {
		name  string
		items string
		want  int
	}{
		{"a search, a page open and a find in page", searchSteps, 1},
		{"items with no action", stepsWithoutAction, 2},
	} {
		provider := fakeOpenAIResponses(t, tc.items)
		router := stepsRouter(t, provider.URL)
		for _, cred := range []domain.Credential{openAIStepsCredential(), azureStepsCredential(provider.URL)} {
			for _, reqType := range []domain.RequestType{domain.RequestTypeResponses, domain.RequestTypeMessages} {
				for _, stream := range []bool{false, true} {
					u := stepsUsage(t, router, cred, reqType, stream)
					assert.Equal(t, tc.want, u.WebSearchRequests, "%s: %s %s stream=%v", tc.name, cred.ProviderID, reqType, stream)
					assert.Equal(t, 12, u.CompletionTokens, "%s: %s %s stream=%v", tc.name, cred.ProviderID, reqType, stream)
				}
			}
		}
	}
}

// @scenario "Only a search step of an OpenAI web search counts as a web search"
func TestWebSearchSteps_RawBodyCountsOnlyTheSearchStep(t *testing.T) {
	body := `{"output":[` + searchSteps + `,{"type":"message"}],"usage":{"input_tokens":10,"output_tokens":5}}`
	older := `{"output":[` + stepsWithoutAction + `],"usage":{"input_tokens":10,"output_tokens":5}}`
	for _, provider := range []domain.ProviderID{domain.ProviderOpenAI, domain.ProviderAzure, domain.ProviderOpenAICodex} {
		steps := webSearchStepsOf(provider)
		assert.Equal(t, 1, usageFromRawJSON([]byte(body), domain.RequestTypeResponses, steps).WebSearchRequests, provider)
		assert.Equal(t, 2, usageFromRawJSON([]byte(older), domain.RequestTypeResponses, steps).WebSearchRequests, "%s: no action still counts", provider)
	}
}

// @scenario "Only a search step of an OpenAI web search counts as a web search"
func TestWebSearchSteps_AnOutputThatIsNotAListCountsNone(t *testing.T) {
	body := `{"output":{"detail":{"type":"web_search_call"}},"usage":{"input_tokens":10,"output_tokens":5}}`
	for _, provider := range []domain.ProviderID{domain.ProviderOpenAI, domain.ProviderXAI} {
		assert.Equal(t, 0, usageFromRawJSON([]byte(body), domain.RequestTypeResponses, webSearchStepsOf(provider)).WebSearchRequests, provider)
	}
}

// @scenario "A provider that does not say how it bills a search step counts every step"
func TestWebSearchSteps_XAIKeepsCountingEveryStep(t *testing.T) {
	body := `{"output":[` + searchSteps + `,{"type":"message"}],"usage":{"input_tokens":10,"output_tokens":5}}`
	assert.Equal(t, 3, usageFromRawJSON([]byte(body), domain.RequestTypeResponses, webSearchStepsOf(domain.ProviderXAI)).WebSearchRequests)
}

// @scenario "A Codex answer counts its web search calls"
func TestCodex_CountsOnlyTheSearchStep(t *testing.T) {
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		var frames strings.Builder
		for _, item := range gjson.Parse("[" + searchSteps + "]").Array() {
			frames.WriteString(`data: {"type":"response.output_item.done","item":` + item.Raw + "}\n\n")
		}
		frames.WriteString(`data: {"type":"response.completed","response":{"id":"resp-1","output":[],"usage":{"input_tokens":3,"output_tokens":2}}}` + "\n\n")
		_, _ = io.WriteString(w, frames.String())
	}))
	defer backend.Close()
	router := codexTestRouter(backend.URL, nil)

	resp, err := router.dispatchCodex(context.Background(), codexRequest(`{"input":[]}`), "openai_codex/gpt-5.6-terra", codexCredential())
	require.NoError(t, err)
	assert.Equal(t, 1, resp.Usage.WebSearchRequests, "not streamed")

	it, err := router.dispatchCodexStream(context.Background(), codexRequest(`{"input":[]}`), "openai_codex/gpt-5.6-terra", codexCredential())
	require.NoError(t, err)
	for it.Next(context.Background()) {
		_ = it.Chunk()
	}
	assert.Equal(t, 1, it.Usage().WebSearchRequests, "streamed")
}
