package providers

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Spec: specs/model-providers/mistral-provider.feature

// mistralChunk renders one api.eu.mistral.ai-shaped SSE chunk.
func mistralChunk(delta string) string {
	return `data: {"id":"cmpl-m5","object":"chat.completion.chunk","created":1797948010,"model":"mistral-5-flash","choices":[{"index":0,"delta":` + delta + `,"finish_reason":null}]}` + "\n\n"
}

// mistralReasoningScript is the documented Mistral reasoning stream: content
// is a list holding a thinking part, then one list closing the thinking and
// opening the text, then plain strings.
func mistralReasoningScript() string {
	return mistralChunk(`{"role":"assistant","content":[{"type":"thinking","thinking":[{"type":"text","text":"The user wants "}]}]}`) +
		mistralChunk(`{"content":[{"type":"thinking","thinking":[{"type":"text","text":"twelve words."}]},{"type":"text","text":"ALPHA BRAVO"}]}`) +
		mistralChunk(`{"content":[{"type":"text","text":" CHARLIE"},{"type":"text","text":" DELTA"}]}`) +
		mistralChunk(`{"content":" ECHO FOXTROT"}`) +
		`data: {"id":"cmpl-m5","object":"chat.completion.chunk","created":1797948010,"model":"mistral-5-flash","choices":[{"index":0,"delta":{"content":""},"finish_reason":"stop"}],"usage":{"prompt_tokens":45,"completion_tokens":30,"total_tokens":75}}` + "\n\n" +
		"data: [DONE]\n\n"
}

// @scenario "A streamed Mistral reply keeps its first words"
func TestDispatchStream_MistralListContentKeepsFirstWords(t *testing.T) {
	backend := openAISSEBackend(t, mistralReasoningScript())
	router, err := NewBifrostRouter(context.Background(), BifrostOptions{
		Logger:            zap.NewNop(),
		MistralBackendURL: backend.URL,
	})
	require.NoError(t, err)
	t.Cleanup(router.Close)

	cred := domain.Credential{ID: "mp-mistral-stream", ProviderID: domain.ProviderMistral, APIKey: "mistral-test-key"}
	iter, err := router.DispatchStream(context.Background(), &domain.Request{
		Type:     domain.RequestTypeChat,
		Model:    "mistral-5-flash",
		Resolved: &domain.ResolvedModel{ModelID: "mistral-5-flash", ProviderID: domain.ProviderMistral},
		Body:     []byte(`{"model":"mistral-5-flash","messages":[{"role":"user","content":"hi"}],"stream":true}`),
	}, cred)
	require.NoError(t, err)

	var content, reasoning strings.Builder
	deltas := deltasForChoice(collectChatStream(t, iter), 0)
	for _, d := range deltas {
		if s, ok := d["content"].(string); ok {
			content.WriteString(s)
		}
		if s, ok := d["reasoning"].(string); ok {
			reasoning.WriteString(s)
		}
	}
	assert.Equal(t, "ALPHA BRAVO CHARLIE DELTA ECHO FOXTROT", content.String())
	assert.Equal(t, "The user wants twelve words.", reasoning.String())
	require.NotEmpty(t, deltas)
	assert.Equal(t, "assistant", deltas[0]["role"])
	assert.Equal(t, 30, iter.Usage().CompletionTokens)
}

func mistralStreamRouter(t *testing.T, backendURL string) *BifrostRouter {
	t.Helper()
	router, err := NewBifrostRouter(context.Background(), BifrostOptions{Logger: zap.NewNop(), MistralBackendURL: backendURL})
	require.NoError(t, err)
	t.Cleanup(router.Close)
	return router
}

func mistralStreamRequest() *domain.Request {
	return &domain.Request{
		Type:     domain.RequestTypeChat,
		Model:    "mistral-5-flash",
		Resolved: &domain.ResolvedModel{ModelID: "mistral-5-flash", ProviderID: domain.ProviderMistral},
		Body:     []byte(`{"model":"mistral-5-flash","messages":[{"role":"user","content":"hi"}],"stream":true}`),
	}
}

func TestDispatchStream_MistralInBandErrorEndsStreamWithError(t *testing.T) {
	backend := openAISSEBackend(t, mistralChunk(`{"role":"assistant","content":"ALPHA"}`)+
		`data: {"error":{"message":"upstream overloaded","type":"server_error"}}`+"\n\n")
	cred := domain.Credential{ID: "m", ProviderID: domain.ProviderMistral, APIKey: "k"}
	iter, err := mistralStreamRouter(t, backend.URL).DispatchStream(context.Background(), mistralStreamRequest(), cred)
	require.NoError(t, err)
	for iter.Next(context.Background()) {
	}
	require.Error(t, iter.Err())
	assert.Contains(t, iter.Err().Error(), "upstream overloaded")
}

func TestDispatchStream_MistralHTTPErrorIsForwarded(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"message":"Unauthorized"}`))
	}))
	t.Cleanup(srv.Close)
	cred := domain.Credential{ID: "m", ProviderID: domain.ProviderMistral, APIKey: "bad"}
	_, err := mistralStreamRouter(t, srv.URL).DispatchStream(context.Background(), mistralStreamRequest(), cred)
	var upstream *domain.UpstreamError
	require.ErrorAs(t, err, &upstream)
	assert.Equal(t, http.StatusUnauthorized, upstream.StatusCode)
	assert.JSONEq(t, `{"message":"Unauthorized"}`, string(upstream.Body))
}
