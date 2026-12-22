package providers

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/pkg/herr"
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
		w.Header().Set("Retry-After", "30")
		w.WriteHeader(http.StatusTooManyRequests)
		_, _ = w.Write([]byte(`{"object":"error","message":"Requests rate limit exceeded","type":"rate_limited","code":"1300"}`))
	}))
	t.Cleanup(srv.Close)
	cred := domain.Credential{ID: "m", ProviderID: domain.ProviderMistral, APIKey: "k"}
	_, err := mistralStreamRouter(t, srv.URL).DispatchStream(context.Background(), mistralStreamRequest(), cred)
	var upstream *domain.UpstreamError
	require.ErrorAs(t, err, &upstream)
	assert.Equal(t, http.StatusTooManyRequests, upstream.StatusCode)
	assert.Equal(t, "Requests rate limit exceeded", upstream.Message)
	assert.Equal(t, "rate_limited", upstream.ErrorType)
	assert.Equal(t, "1300", upstream.ErrorCode)
	assert.Equal(t, map[string]string{"Retry-After": "30"}, upstream.Headers)
}

func TestDispatchStream_MistralSendsBifrostsRequestBody(t *testing.T) {
	var path, auth, body string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		path, auth, body = r.URL.Path, r.Header.Get("Authorization"), string(raw)
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = w.Write([]byte(mistralChunk(`{"role":"assistant","content":"ok"}`) + "data: [DONE]\n\n"))
	}))
	t.Cleanup(srv.Close)
	req := mistralStreamRequest()
	req.Body = []byte(`{"model":"mistral-5-flash","messages":[{"role":"user","content":"hi"}],"max_completion_tokens":64,"stream":true}`)
	cred := domain.Credential{ID: "m", ProviderID: domain.ProviderMistral, APIKey: "mistral-test-key"}
	iter, err := mistralStreamRouter(t, srv.URL).DispatchStream(context.Background(), req, cred)
	require.NoError(t, err)
	collectChatStream(t, iter)

	assert.Equal(t, "/v1/chat/completions", path)
	assert.Equal(t, "Bearer mistral-test-key", auth)
	assert.Equal(t, "mistral-5-flash", gjson.Get(body, "model").String())
	assert.Equal(t, "hi", gjson.Get(body, "messages.0.content").String())
	assert.True(t, gjson.Get(body, "stream").Bool())
	assert.True(t, gjson.Get(body, "stream_options.include_usage").Bool())
	assert.Equal(t, int64(64), gjson.Get(body, "max_tokens").Int(), "Bifrost's Mistral conversion still applies")
}

// A saved base URL keeps the credential on Bifrost's OpenAI-compatible route.
func TestDispatchStream_MistralBaseURLStaysOffTheLane(t *testing.T) {
	lane := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		t.Error("a base-URL credential must not reach the Mistral lane")
		w.WriteHeader(http.StatusTeapot)
	}))
	t.Cleanup(lane.Close)
	own := openAISSEBackend(t, mistralChunk(`{"role":"assistant","content":"bonjour"}`)+"data: [DONE]\n\n")
	cred := domain.Credential{ID: "m", ProviderID: domain.ProviderMistral, APIKey: "k", Extra: map[string]string{"base_url": own.URL + "/v1"}}
	iter, err := mistralStreamRouter(t, lane.URL).DispatchStream(context.Background(), mistralStreamRequest(), cred)
	require.NoError(t, err)
	deltas := deltasForChoice(collectChatStream(t, iter), 0)
	require.NotEmpty(t, deltas)
	assert.Equal(t, "bonjour", deltas[0]["content"])
}

// The lane dials Mistral's EU host, through the debug outbound proxy when one
// is set, like every Bifrost provider does.
func TestDispatchStream_MistralLaneDialsEUThroughOutboundProxy(t *testing.T) {
	dialed := make(chan string, 1)
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case dialed <- r.Host:
		default:
		}
		http.Error(w, "tunnel refused by test proxy", http.StatusBadGateway)
	}))
	t.Cleanup(proxy.Close)
	t.Setenv("LW_GATEWAY_OUTBOUND_PROXY", proxy.URL)
	router, err := NewBifrostRouter(context.Background(), BifrostOptions{Logger: zap.NewNop()})
	require.NoError(t, err)
	t.Cleanup(router.Close)

	cred := domain.Credential{ID: "m", ProviderID: domain.ProviderMistral, APIKey: "k"}
	_, err = router.DispatchStream(context.Background(), mistralStreamRequest(), cred)
	require.Error(t, err, "the test proxy refuses the tunnel")
	select {
	case host := <-dialed:
		assert.Equal(t, "api.eu.mistral.ai:443", host)
	default:
		t.Fatal("the stream never reached the outbound proxy")
	}
}

func TestDispatchStream_MistralNonStreamAnswerIsAnError(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"id":"cmpl","object":"chat.completion","choices":[]}`))
	}))
	t.Cleanup(srv.Close)
	cred := domain.Credential{ID: "m", ProviderID: domain.ProviderMistral, APIKey: "k"}
	_, err := mistralStreamRouter(t, srv.URL).DispatchStream(context.Background(), mistralStreamRequest(), cred)
	require.Error(t, err)
	assert.True(t, herr.IsCode(err, domain.ErrProviderError), "got %v", err)
}

func TestDispatchStream_MistralInBandErrorKeepsTypeAndCode(t *testing.T) {
	backend := openAISSEBackend(t, mistralChunk(`{"role":"assistant","content":"ALPHA"}`)+
		`data: {"error":{"message":"limited","type":"rate_limited","code":"1300"}}`+"\n\n")
	cred := domain.Credential{ID: "m", ProviderID: domain.ProviderMistral, APIKey: "k"}
	iter, err := mistralStreamRouter(t, backend.URL).DispatchStream(context.Background(), mistralStreamRequest(), cred)
	require.NoError(t, err)
	for iter.Next(context.Background()) {
	}
	var upstream *domain.UpstreamError
	require.ErrorAs(t, iter.Err(), &upstream)
	assert.Equal(t, "limited", upstream.Message)
	assert.Equal(t, "rate_limited", upstream.ErrorType)
	assert.Equal(t, "1300", upstream.ErrorCode)
}

// stallingMistral sends one chunk, then holds the stream open until the test
// ends, reporting when the gateway hangs up.
func stallingMistral(t *testing.T) (*httptest.Server, <-chan struct{}) {
	t.Helper()
	hungUp, release := make(chan struct{}), make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = w.Write([]byte(mistralChunk(`{"role":"assistant","content":"ALPHA"}`)))
		w.(http.Flusher).Flush()
		select {
		case <-r.Context().Done():
			close(hungUp)
		case <-release:
		}
	}))
	t.Cleanup(func() { close(release); srv.Close() })
	return srv, hungUp
}

func TestDispatchStream_MistralSilenceEndsTheStream(t *testing.T) {
	srv, _ := stallingMistral(t)
	router := mistralStreamRouter(t, srv.URL)
	router.mistralIdleTimeout = 100 * time.Millisecond
	cred := domain.Credential{ID: "m", ProviderID: domain.ProviderMistral, APIKey: "k"}
	iter, err := router.DispatchStream(context.Background(), mistralStreamRequest(), cred)
	require.NoError(t, err)
	done := make(chan struct{})
	go func() {
		for iter.Next(context.Background()) {
		}
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("a silent stream must end at the idle limit")
	}
	require.Error(t, iter.Err())
	assert.Contains(t, iter.Err().Error(), "idle limit")
}

func TestDispatchStream_MistralCloseReleasesTheStream(t *testing.T) {
	srv, hungUp := stallingMistral(t)
	cred := domain.Credential{ID: "m", ProviderID: domain.ProviderMistral, APIKey: "k"}
	iter, err := mistralStreamRouter(t, srv.URL).DispatchStream(context.Background(), mistralStreamRequest(), cred)
	require.NoError(t, err)
	require.True(t, iter.Next(context.Background()))
	require.NoError(t, iter.Close())
	select {
	case <-hungUp:
	case <-time.After(5 * time.Second):
		t.Fatal("Close must end the upstream request while the caller's context is still alive")
	}
}

// A caller that reads slowly is not Mistral going quiet: the idle limit must
// count only while the lane waits on Mistral, never while it waits on the caller.
func TestDispatchStream_MistralSlowCallerKeepsTheWholeReply(t *testing.T) {
	const words = 400 // more than the lane's 256-chunk buffer, so the pump blocks on the caller
	var script strings.Builder
	script.WriteString(mistralChunk(`{"role":"assistant","content":"w"}`))
	for i := 1; i < words; i++ {
		script.WriteString(mistralChunk(`{"content":"w"}`))
	}
	script.WriteString("data: [DONE]\n\n")
	backend := openAISSEBackend(t, script.String())
	router := mistralStreamRouter(t, backend.URL)
	router.mistralIdleTimeout = 100 * time.Millisecond
	cred := domain.Credential{ID: "m", ProviderID: domain.ProviderMistral, APIKey: "k"}
	iter, err := router.DispatchStream(context.Background(), mistralStreamRequest(), cred)
	require.NoError(t, err)

	got := 0
	for iter.Next(context.Background()) {
		if got == 0 {
			time.Sleep(400 * time.Millisecond)
		}
		got++
	}
	require.NoError(t, iter.Err(), "a slow caller must not trip the idle limit")
	assert.Equal(t, words, got)
}
