package providers

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// The Mistral stream lane serves every route a Mistral stream reaches: chat,
// Responses and Messages, for the stock provider and for a credential with its
// own base URL (#10985). Spec: specs/model-providers/mistral-provider.feature

const (
	mistralWholeReply    = "ALPHA BRAVO CHARLIE DELTA ECHO FOXTROT"
	mistralWholeThinking = "The user wants twelve words."
)

// mistralRouteCase is one way a Mistral credential reaches Mistral: through
// the stock provider (the router's EU override) or its own base URL.
type mistralRouteCase struct {
	name string
	// setup returns the router and credential for a backend serving script,
	// and the calls that backend received.
	setup func(t *testing.T, script string) (*BifrostRouter, domain.Credential, func() []upstreamCall)
}

func mistralRouteCases() []mistralRouteCase {
	return []mistralRouteCase{
		{name: "stock provider", setup: func(t *testing.T, script string) (*BifrostRouter, domain.Credential, func() []upstreamCall) {
			t.Helper()
			backend, paths := recordingSSEBackend(t, script)
			cred := domain.Credential{ID: "mp-mistral", ProviderID: domain.ProviderMistral, APIKey: "mistral-test-key"}
			return mistralStreamRouter(t, backend.URL), cred, paths
		}},
		{name: "own base URL", setup: func(t *testing.T, script string) (*BifrostRouter, domain.Credential, func() []upstreamCall) {
			t.Helper()
			lane := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				t.Error("a base-URL credential must reach its own host, never the EU endpoint")
				w.WriteHeader(http.StatusTeapot)
			}))
			t.Cleanup(lane.Close)
			own, paths := recordingSSEBackend(t, script)
			cred := domain.Credential{ID: "mp-mistral-own", ProviderID: domain.ProviderMistral, APIKey: "mistral-test-key", Extra: map[string]string{"base_url": own.URL + "/v1"}}
			return mistralStreamRouter(t, lane.URL), cred, paths
		}},
	}
}

// upstreamCall is one request the stand-in for Mistral received.
type upstreamCall struct{ path, body string }

// recordingSSEBackend serves script as an event stream and records each call.
func recordingSSEBackend(t *testing.T, script string) (*httptest.Server, func() []upstreamCall) {
	t.Helper()
	var (
		mu    sync.Mutex
		calls []upstreamCall
	)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		mu.Lock()
		calls = append(calls, upstreamCall{path: r.URL.Path, body: string(raw)})
		mu.Unlock()
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = w.Write([]byte(script))
	}))
	t.Cleanup(srv.Close)
	return srv, func() []upstreamCall {
		mu.Lock()
		defer mu.Unlock()
		return append([]upstreamCall(nil), calls...)
	}
}

// assertAskedChat checks Mistral got one streamed chat completion carrying
// the caller's question.
func assertAskedChat(t *testing.T, calls []upstreamCall, question string) {
	t.Helper()
	require.Len(t, calls, 1)
	assert.Equal(t, "/v1/chat/completions", calls[0].path)
	content := gjson.Get(calls[0].body, `messages.#(role=="user").content`)
	if content.IsArray() {
		content = content.Get("0.text")
	}
	assert.Equal(t, question, content.String(), calls[0].body)
	assert.True(t, gjson.Get(calls[0].body, "stream").Bool(), calls[0].body)
}

func mistralRouteRequest(kind domain.RequestType, body string) *domain.Request {
	return &domain.Request{
		Type:     kind,
		Model:    "mistral-5-flash",
		Resolved: &domain.ResolvedModel{ModelID: "mistral-5-flash", ProviderID: domain.ProviderMistral},
		Body:     []byte(body),
	}
}

// @scenario "A streamed Mistral reply keeps its first words"
func TestDispatchStream_MistralChatKeepsFirstWordsOnEveryCredential(t *testing.T) {
	for _, tc := range mistralRouteCases() {
		t.Run(tc.name, func(t *testing.T) {
			router, cred, paths := tc.setup(t, mistralReasoningScript())
			iter, err := router.DispatchStream(context.Background(), mistralStreamRequest(), cred)
			require.NoError(t, err)

			var content, reasoning strings.Builder
			for _, d := range deltasForChoice(collectChatStream(t, iter), 0) {
				if s, ok := d["content"].(string); ok {
					content.WriteString(s)
				}
				if s, ok := d["reasoning"].(string); ok {
					reasoning.WriteString(s)
				}
			}
			require.NoError(t, iter.Err())
			assert.Equal(t, mistralWholeReply, content.String())
			assert.Equal(t, mistralWholeThinking, reasoning.String())
			assert.Equal(t, 30, iter.Usage().CompletionTokens)
			assertAskedChat(t, paths(), "hi")
		})
	}
}

// collectResponsesEvents drives a Responses stream and parses every event.
func collectResponsesEvents(t *testing.T, iter domain.StreamIterator) []map[string]any {
	t.Helper()
	var events []map[string]any
	for iter.Next(context.Background()) {
		var event map[string]any
		require.NoError(t, json.Unmarshal(iter.Chunk(), &event), string(iter.Chunk()))
		events = append(events, event)
	}
	return events
}

// @scenario "A streamed Mistral reply keeps its first words on the Responses and Messages routes"
func TestDispatchStream_MistralResponsesKeepsFirstWords(t *testing.T) {
	for _, tc := range mistralRouteCases() {
		t.Run(tc.name, func(t *testing.T) {
			router, cred, paths := tc.setup(t, mistralReasoningScript())
			req := mistralRouteRequest(domain.RequestTypeResponses, `{"model":"mistral-5-flash","input":"Say twelve words.","stream":true}`)
			iter, err := router.DispatchStream(context.Background(), req, cred)
			require.NoError(t, err)
			t.Cleanup(func() { _ = iter.Close() })

			events := collectResponsesEvents(t, iter)
			require.NoError(t, iter.Err())
			var text strings.Builder
			for _, ev := range events {
				if ev["type"] == "response.output_text.delta" {
					text.WriteString(ev["delta"].(string))
				}
			}
			assert.Equal(t, mistralWholeReply, text.String(), "every word reaches the caller, the first ones included")
			require.NotEmpty(t, events)
			last := events[len(events)-1]
			assert.Equal(t, "response.completed", last["type"])
			assert.Equal(t, "completed", last["response"].(map[string]any)["status"])
			assert.Equal(t, 45, iter.Usage().PromptTokens)
			assert.Equal(t, 30, iter.Usage().CompletionTokens)
			assertAskedChat(t, paths(), "Say twelve words.")
		})
	}
}

// @scenario "A streamed Mistral reply keeps its first words on the Responses and Messages routes"
func TestDispatchStream_MistralMessagesKeepsFirstWords(t *testing.T) {
	for _, tc := range mistralRouteCases() {
		t.Run(tc.name, func(t *testing.T) {
			router, cred, paths := tc.setup(t, mistralReasoningScript())
			req := mistralRouteRequest(domain.RequestTypeMessages, `{"model":"mistral-5-flash","max_tokens":1024,"messages":[{"role":"user","content":"Say twelve words."}],"stream":true}`)
			iter, err := router.DispatchStream(context.Background(), req, cred)
			require.NoError(t, err)
			t.Cleanup(func() { _ = iter.Close() })

			events, err := collectAnthropicStream(t, context.Background(), iter)
			require.NoError(t, err)
			assertValidAnthropicSequence(t, events)
			var text, thinking strings.Builder
			var stopReason any
			for _, ev := range events {
				switch ev.Type {
				case "content_block_delta":
					delta := ev.Raw["delta"].(map[string]any)
					if s, ok := delta["text"].(string); ok {
						text.WriteString(s)
					}
					if s, ok := delta["thinking"].(string); ok {
						thinking.WriteString(s)
					}
				case "message_delta":
					stopReason = ev.Raw["delta"].(map[string]any)["stop_reason"]
				}
			}
			assert.Equal(t, mistralWholeReply, text.String(), "every word reaches the caller, the first ones included")
			assert.Equal(t, mistralWholeThinking, thinking.String(), "the thinking arrives as thinking, not as reply text")
			assert.Equal(t, "end_turn", stopReason)
			assert.Equal(t, 30, iter.Usage().CompletionTokens)
			assertAskedChat(t, paths(), "Say twelve words.")
		})
	}
}

// @scenario "A streamed Mistral reply keeps its first words on the Responses and Messages routes"
func TestDispatchStream_MistralMessagesStreamsToolCalls(t *testing.T) {
	var script strings.Builder
	for _, chunk := range mistralToolCallStream {
		script.WriteString("data: " + chunk + "\n\n")
	}
	script.WriteString("data: [DONE]\n\n")
	for _, tc := range mistralRouteCases() {
		t.Run(tc.name, func(t *testing.T) {
			router, cred, _ := tc.setup(t, script.String())
			req := mistralRouteRequest(domain.RequestTypeMessages, `{"model":"mistral-5-flash","max_tokens":1024,"messages":[{"role":"user","content":"Is the sky blue?"}],"tools":[{"name":"answer","description":"The verdict","input_schema":{"type":"object","properties":{"result":{"type":"boolean"}}}}],"stream":true}`)
			iter, err := router.DispatchStream(context.Background(), req, cred)
			require.NoError(t, err)
			t.Cleanup(func() { _ = iter.Close() })

			events, err := collectAnthropicStream(t, context.Background(), iter)
			require.NoError(t, err)
			assertValidAnthropicSequence(t, events)
			var toolName string
			var args strings.Builder
			var stopReason any
			for _, ev := range events {
				switch ev.Type {
				case "content_block_start":
					if block := ev.Raw["content_block"].(map[string]any); block["type"] == "tool_use" {
						toolName, _ = block["name"].(string)
					}
				case "content_block_delta":
					if s, ok := ev.Raw["delta"].(map[string]any)["partial_json"].(string); ok {
						args.WriteString(s)
					}
				case "message_delta":
					stopReason = ev.Raw["delta"].(map[string]any)["stop_reason"]
				}
			}
			assert.Equal(t, "answer", toolName)
			assert.JSONEq(t, `{"result":true}`, args.String())
			assert.Equal(t, "tool_use", stopReason)
			assert.Equal(t, 5, iter.Usage().CompletionTokens)
		})
	}
}

// A saved base URL used to reach Mistral through Bifrost's vLLM provider, which
// passes unknown body fields through; the lane keeps doing so.
func TestDispatchStream_MistralBaseURLKeepsExtraParameters(t *testing.T) {
	var body string
	own := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		body = string(raw)
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = w.Write([]byte(mistralLastChunk(`{"role":"assistant","content":"ok"}`) + "data: [DONE]\n\n"))
	}))
	t.Cleanup(own.Close)
	cred := domain.Credential{ID: "m", ProviderID: domain.ProviderMistral, APIKey: "k", Extra: map[string]string{"base_url": own.URL + "/v1/"}}
	req := mistralStreamRequest()
	req.Body = []byte(`{"model":"mistral-5-flash","messages":[{"role":"user","content":"hi"}],"safe_prompt":true,"stream":true}`)
	iter, err := newTestRouter(t).DispatchStream(context.Background(), req, cred)
	require.NoError(t, err)
	collectChatStream(t, iter)
	require.NoError(t, iter.Err())
	assert.True(t, gjson.Get(body, "safe_prompt").Bool(), body)
}

// On /v1/messages Bifrost carries stop_sequences and top_k as extra parameters,
// which its vLLM route passed to a saved base URL; the lane keeps passing them.
func TestDispatchStream_MistralBaseURLMessagesKeepsExtraParameters(t *testing.T) {
	own, calls := recordingSSEBackend(t, mistralChunk(`{"role":"assistant","content":"ok"}`)+mistralFinishChunk()+"data: [DONE]\n\n")
	cred := domain.Credential{ID: "m", ProviderID: domain.ProviderMistral, APIKey: "k", Extra: map[string]string{"base_url": own.URL}}
	req := mistralRouteRequest(domain.RequestTypeMessages, `{"model":"mistral-5-flash","max_tokens":64,"stop_sequences":["END"],"top_k":40,"messages":[{"role":"user","content":"Say twelve words."}],"stream":true}`)
	iter, err := newTestRouter(t).DispatchStream(context.Background(), req, cred)
	require.NoError(t, err)
	t.Cleanup(func() { _ = iter.Close() })
	_, err = collectAnthropicStream(t, context.Background(), iter)
	require.NoError(t, err)
	got := calls()
	require.Len(t, got, 1)
	assert.Equal(t, "END", gjson.Get(got[0].body, "stop.0").String(), got[0].body)
	assert.Equal(t, int64(40), gjson.Get(got[0].body, "top_k").Int(), got[0].body)
}

// A Mistral error in the middle of a stream ends it with that error on both
// translated routes, and an answer that never opens comes back in the route's
// own error shape.
func TestDispatchStream_MistralTranslatedRoutesReportErrors(t *testing.T) {
	script := mistralChunk(`{"role":"assistant","content":"ALPHA"}`) +
		`data: {"error":{"message":"upstream overloaded","type":"server_error"}}` + "\n\n"
	t.Run("responses mid-stream", func(t *testing.T) {
		backend, _ := recordingSSEBackend(t, script)
		cred := domain.Credential{ID: "m", ProviderID: domain.ProviderMistral, APIKey: "k"}
		req := mistralRouteRequest(domain.RequestTypeResponses, `{"model":"mistral-5-flash","input":"hi","stream":true}`)
		iter, err := mistralStreamRouter(t, backend.URL).DispatchStream(context.Background(), req, cred)
		require.NoError(t, err)
		collectResponsesEvents(t, iter)
		require.Error(t, iter.Err())
		assert.Contains(t, iter.Err().Error(), "upstream overloaded")
	})
	t.Run("messages mid-stream", func(t *testing.T) {
		backend, _ := recordingSSEBackend(t, script)
		cred := domain.Credential{ID: "m", ProviderID: domain.ProviderMistral, APIKey: "k"}
		req := mistralRouteRequest(domain.RequestTypeMessages, `{"model":"mistral-5-flash","max_tokens":64,"messages":[{"role":"user","content":"hi"}],"stream":true}`)
		iter, err := mistralStreamRouter(t, backend.URL).DispatchStream(context.Background(), req, cred)
		require.NoError(t, err)
		_, err = collectAnthropicStream(t, context.Background(), iter)
		require.Error(t, err)
		assert.Contains(t, err.Error(), "upstream overloaded")
	})
	t.Run("messages that never open", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"id":"cmpl","object":"chat.completion","choices":[]}`))
		}))
		t.Cleanup(srv.Close)
		cred := domain.Credential{ID: "m", ProviderID: domain.ProviderMistral, APIKey: "k"}
		req := mistralRouteRequest(domain.RequestTypeMessages, `{"model":"mistral-5-flash","max_tokens":64,"messages":[{"role":"user","content":"hi"}],"stream":true}`)
		_, err := mistralStreamRouter(t, srv.URL).DispatchStream(context.Background(), req, cred)
		var upstream *domain.UpstreamError
		require.ErrorAs(t, err, &upstream)
		assert.Equal(t, http.StatusBadGateway, upstream.StatusCode)
		assert.Equal(t, "error", gjson.GetBytes(upstream.Body, "type").String(), string(upstream.Body))
		assert.Equal(t, "mistral answered a stream request without an event stream", gjson.GetBytes(upstream.Body, "error.message").String())
	})
}

// Closing a translated stream ends the request to Mistral while the caller's
// context is still alive.
func TestDispatchStream_MistralTranslatedCloseReleasesTheStream(t *testing.T) {
	for _, tc := range []struct {
		name string
		req  *domain.Request
	}{
		{"responses", mistralRouteRequest(domain.RequestTypeResponses, `{"model":"mistral-5-flash","input":"hi","stream":true}`)},
		{"messages", mistralRouteRequest(domain.RequestTypeMessages, `{"model":"mistral-5-flash","max_tokens":64,"messages":[{"role":"user","content":"hi"}],"stream":true}`)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			srv, hungUp := stallingMistral(t)
			cred := domain.Credential{ID: "m", ProviderID: domain.ProviderMistral, APIKey: "k"}
			iter, err := mistralStreamRouter(t, srv.URL).DispatchStream(context.Background(), tc.req, cred)
			require.NoError(t, err)
			require.True(t, iter.Next(context.Background()))
			require.NoError(t, iter.Close())
			select {
			case <-hungUp:
			case <-time.After(5 * time.Second):
				t.Fatal("Close must end the upstream request while the caller's context is still alive")
			}
		})
	}
}

// A caller who hangs up while the stream opens keeps its own code on
// /v1/messages, so it never counts against the credential.
// @scenario "A Mistral stream on /v1/messages that cannot open says why in Anthropic's shape"
func TestDispatchStream_MistralMessagesCallerGoneKeepsItsCode(t *testing.T) {
	answered, release := make(chan struct{}), make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		close(answered)
		select {
		case <-r.Context().Done():
		case <-release:
		}
	}))
	t.Cleanup(func() { close(release); srv.Close() })
	ctx, hangUp := context.WithCancel(context.Background())
	go func() {
		<-answered
		hangUp()
	}()
	cred := domain.Credential{ID: "m", ProviderID: domain.ProviderMistral, APIKey: "k"}
	req := mistralRouteRequest(domain.RequestTypeMessages, `{"model":"mistral-5-flash","max_tokens":64,"messages":[{"role":"user","content":"hi"}],"stream":true}`)
	_, err := mistralStreamRouter(t, srv.URL).DispatchStream(ctx, req, cred)
	require.Error(t, err)
	assert.True(t, herr.IsCode(err, domain.ErrRequestAbandoned), "got %v", err)
}

// A connection that fails answers /v1/messages with a readable sentence in
// Anthropic's envelope, never the dial error.
// @scenario "A Mistral stream on /v1/messages that cannot open says why in Anthropic's shape"
func TestDispatchStream_MistralMessagesConnectionFailureIsReadable(t *testing.T) {
	srv := httptest.NewServer(http.NotFoundHandler())
	closedURL := srv.URL
	srv.Close()
	cred := domain.Credential{ID: "m", ProviderID: domain.ProviderMistral, APIKey: "k"}
	req := mistralRouteRequest(domain.RequestTypeMessages, `{"model":"mistral-5-flash","max_tokens":64,"messages":[{"role":"user","content":"hi"}],"stream":true}`)
	_, err := mistralStreamRouter(t, closedURL).DispatchStream(context.Background(), req, cred)
	var upstream *domain.UpstreamError
	require.ErrorAs(t, err, &upstream)
	assert.Equal(t, http.StatusBadGateway, upstream.StatusCode)
	assert.Equal(t, "error", gjson.GetBytes(upstream.Body, "type").String(), string(upstream.Body))
	assert.Equal(t, "the gateway could not connect to the provider", gjson.GetBytes(upstream.Body, "error.message").String())
	assert.NotContains(t, string(upstream.Body), "dial")
	assert.NotContains(t, string(upstream.Body), "127.0.0.1")
}

// mistralFinishChunk ends a Mistral stream with its stop reason and usage.
func mistralFinishChunk() string {
	return `data: {"id":"cmpl-m5","object":"chat.completion.chunk","created":1797948010,"model":"mistral-5-flash","choices":[{"index":0,"delta":{"content":""},"finish_reason":"stop"}],"usage":{"prompt_tokens":4,"completion_tokens":1,"total_tokens":5}}` + "\n\n"
}
