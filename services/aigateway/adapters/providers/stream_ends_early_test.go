package providers

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// A provider that closes its stream too early, halfway or before its first
// event, must end the caller's stream with an error, on every route.
// Spec: specs/ai-gateway/streaming.feature

// earlyEnd is how the stand-in provider answers a streamed call.
type earlyEnd string

const (
	streamWhole earlyEnd = "whole"
	streamCut   earlyEnd = "cut"
	streamEmpty earlyEnd = "empty"
)

// earlyEndLane is one provider, with its stream in its own words.
type earlyEndLane struct {
	cred  domain.Credential
	model string
	// prompt is the input count the provider states before its final event.
	prompt int
}

func earlyEndLanes() map[string]earlyEndLane {
	return map[string]earlyEndLane{
		"OpenAI":                        {cred: domain.Credential{ProviderID: domain.ProviderOpenAI, APIKey: "k"}, model: "gpt-5-mini"},
		"custom":                        {cred: domain.Credential{ProviderID: domain.ProviderCustom, APIKey: "k"}, model: "qwen3-14b"},
		"Anthropic":                     {cred: domain.Credential{ProviderID: domain.ProviderAnthropic, APIKey: "k"}, model: "claude-haiku-4-5", prompt: 20},
		"Gemini":                        {cred: domain.Credential{ProviderID: domain.ProviderGemini, APIKey: "k"}, model: "gemini-3.5-flash-lite"},
		"Bedrock":                       {cred: ordinaryBedrockCred(), model: bedrockClaude},
		"Bedrock at a private endpoint": {cred: vpceBedrockCred(""), model: bedrockClaude},
	}
}

func (l earlyEndLane) at(url string) domain.Credential {
	cred := l.cred
	cred.ID = "mp-early-end"
	cred.Extra = map[string]string{}
	for k, v := range l.cred.Extra {
		cred.Extra[k] = v
	}
	if _, private := l.cred.Extra["bedrock_runtime_endpoint"]; private {
		cred.Extra["bedrock_runtime_endpoint"] = url
	} else {
		cred.Extra["base_url"] = url
	}
	return cred
}

var earlyEndBodies = map[domain.RequestType]string{
	domain.RequestTypeChat:      `{"model":"m","messages":[{"role":"user","content":"hi"}],"stream":true}`,
	domain.RequestTypeResponses: `{"model":"m","input":"hi","stream":true}`,
	domain.RequestTypeMessages:  `{"model":"m","max_tokens":64,"messages":[{"role":"user","content":"hi"}],"stream":true}`,
}

func (l earlyEndLane) request(route domain.RequestType) *domain.Request {
	return &domain.Request{
		Type: route, Model: l.model, Body: []byte(earlyEndBodies[route]),
		Resolved: &domain.ResolvedModel{ProviderID: l.cred.ProviderID, ModelID: l.model},
	}
}

// earlyEndAnswer is the provider's stream for the path it was called on: the
// events before the final one, and the final ones.
func earlyEndAnswer(t *testing.T, path string) (contentType string, head, tail []byte) {
	t.Helper()
	switch {
	case strings.Contains(path, "converse-stream") || strings.Contains(path, "invoke-with-response-stream"):
		return "application/vnd.amazon.eventstream",
			encodeFrames(t, frameStart, frameDelta("0", `{"text":"Let me"}`), frameDelta("0", `{"text":" look."}`)),
			encodeFrames(t, frameBlockStop("0"), frameStop("end_turn"), frameMetadata)
	case strings.Contains(path, ":streamGenerateContent"):
		return "text/event-stream",
			[]byte(sse(`{"candidates":[{"content":{"role":"model","parts":[{"text":"Let me"}]}}]}`, `{"candidates":[{"content":{"role":"model","parts":[{"text":" look."}]}}]}`)),
			[]byte(sse(geminiAnswer(`{"text":""}`, "STOP")))
	case strings.HasSuffix(path, "/messages"):
		return "text/event-stream",
			[]byte(namedSSE(
				`{"type":"message_start","message":{"id":"msg_1","type":"message","role":"assistant","model":"claude-haiku-4-5","content":[],"usage":{"input_tokens":20,"output_tokens":1}}}`,
				`{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}`,
				`{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Let me"}}`,
				`{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":" look."}}`)),
			[]byte(namedSSE(`{"type":"content_block_stop","index":0}`,
				`{"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"input_tokens":20,"output_tokens":5}}`,
				`{"type":"message_stop"}`))
	case strings.HasSuffix(path, "/responses"):
		return "text/event-stream",
			[]byte(namedSSE(
				`{"type":"response.created","sequence_number":0,"response":{"id":"resp_1","object":"response","status":"in_progress","output":[]}}`,
				`{"type":"response.output_text.delta","sequence_number":1,"item_id":"msg_1","output_index":0,"content_index":0,"delta":"Let me"}`)),
			[]byte(namedSSE(`{"type":"response.completed","sequence_number":2,"response":{"id":"resp_1","object":"response","status":"completed","output":[],"usage":{"input_tokens":20,"output_tokens":5,"total_tokens":25}}}`))
	default:
		return "text/event-stream",
			[]byte(sse(deltaChunk(chatText1, "null"), deltaChunk(`{"content":" look."}`, "null"))),
			[]byte(sse(deltaChunk("{}", `"stop"`),
				`{"id":"c1","object":"chat.completion.chunk","created":1,"model":"m","choices":[],"usage":{"prompt_tokens":20,"completion_tokens":5,"total_tokens":25}}`, "[DONE]"))
	}
}

// earlyEndProvider answers every streamed call the way kind says, and cuts a
// stream by dropping the connection, as a provider or a proxy does.
func earlyEndProvider(t *testing.T, kind earlyEnd) *httptest.Server {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		contentType, head, tail := earlyEndAnswer(t, r.URL.Path)
		w.Header().Set("Content-Type", contentType)
		w.WriteHeader(http.StatusOK)
		switch kind {
		case streamEmpty:
			return
		case streamWhole:
			_, _ = w.Write(append(head, tail...))
			return
		case streamCut:
			_, _ = w.Write(head)
			w.(http.Flusher).Flush()
			if conn, _, err := w.(http.Hijacker).Hijack(); err == nil {
				_ = conn.Close()
			}
		}
	}))
	t.Cleanup(server.Close)
	return server
}

// earlyEndRun is what the caller saw: the frames, and the error that ended them.
type earlyEndRun struct {
	frames []string
	err    error
	usage  domain.Usage
	took   time.Duration
	// opened is false when the error came back from the open, before a byte.
	opened bool
}

// upstream is the run's error as the gateway's upstream error.
func (r earlyEndRun) upstream(t *testing.T) *domain.UpstreamError {
	t.Helper()
	var upstream *domain.UpstreamError
	require.ErrorAs(t, r.err, &upstream)
	return upstream
}

// emptyAnswersAtOpen are the lanes whose empty stream bifrost turns into an
// error before the first byte, so the caller gets a 502 and fallback can run.
// Every other lane opens and then ends its stream with the error.
var emptyAnswersAtOpen = map[string]bool{
	"OpenAI/responses":    true,
	"OpenAI/messages":     true,
	"Anthropic/responses": true,
	"Gemini/chat":         true,
	"custom/messages":     true,
}

// cutByBifrost are the lanes whose cut bifrost reports itself, as its own
// read error, before the gateway's rule sees the stream end.
var cutByBifrost = map[string]bool{"Bedrock": true, "Bedrock at a private endpoint": true}

func runEarlyEnd(t *testing.T, lane earlyEndLane, route domain.RequestType, kind earlyEnd) earlyEndRun {
	t.Helper()
	provider := earlyEndProvider(t, kind)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	start := time.Now()
	it, err := newLocalRouter(t).DispatchStream(ctx, lane.request(route), lane.at(provider.URL))
	if err != nil {
		return earlyEndRun{err: err, took: time.Since(start)}
	}
	t.Cleanup(func() { _ = it.Close() })
	var run earlyEndRun
	for it.Next(ctx) {
		run.frames = append(run.frames, string(it.Chunk()))
	}
	run.err, run.usage, run.took, run.opened = it.Err(), it.Usage(), time.Since(start), true
	require.NoError(t, ctx.Err(), "the stream must end on its own, not when the caller leaves")
	return run
}

var earlyEndRoutes = []domain.RequestType{domain.RequestTypeChat, domain.RequestTypeResponses, domain.RequestTypeMessages}

// @scenario "A stream the provider cuts off halfway ends with an error"
func TestDispatchStream_ProviderCutsTheStreamHalfway(t *testing.T) {
	for name, lane := range earlyEndLanes() {
		for _, route := range earlyEndRoutes {
			t.Run(name+"/"+string(route), func(t *testing.T) {
				run := runEarlyEnd(t, lane, route, streamCut)
				require.Error(t, run.err, "a cut stream must not read as a whole answer: %v", run.frames)
				assert.NotContains(t, run.err.Error(), "context", "the error is the provider's early end, not the caller leaving")
				assert.Less(t, run.took, 5*time.Second)
				assert.True(t, run.opened, "a cut comes after the first byte, so it ends the stream")
				if !cutByBifrost[name] {
					upstream := run.upstream(t)
					assert.Equal(t, http.StatusBadGateway, upstream.StatusCode)
					assert.Equal(t, streamEndedEarlyMessage, upstream.Message)
				}
				if route == domain.RequestTypeChat && lane.prompt > 0 {
					assert.Equal(t, lane.prompt, run.usage.PromptTokens, "the tokens the provider did report are kept")
				}
			})
		}
	}
}

// @scenario "A stream the provider closes without one event ends with an error"
func TestDispatchStream_ProviderClosesAnEmptyStream(t *testing.T) {
	for name, lane := range earlyEndLanes() {
		for _, route := range earlyEndRoutes {
			t.Run(name+"/"+string(route), func(t *testing.T) {
				run := runEarlyEnd(t, lane, route, streamEmpty)
				require.Error(t, run.err, "an empty stream must not read as an answer: %v", run.frames)
				assert.Less(t, run.took, 5*time.Second)
				upstream := run.upstream(t)
				assert.Equal(t, http.StatusBadGateway, upstream.StatusCode)
				if !emptyAnswersAtOpen[name+"/"+string(route)] {
					assert.True(t, run.opened, "this lane opens, then ends its stream with the error")
					assert.Equal(t, streamEndedEarlyMessage, upstream.Message)
					return
				}
				assert.False(t, run.opened, "this lane answers 502 before the first byte")
				assert.Empty(t, run.frames)
				assert.Equal(t, streamEmptyMessage, upstream.Message)
				if route == domain.RequestTypeMessages {
					assert.JSONEq(t, string(anthropicErrorBody(http.StatusBadGateway, streamEmptyMessage)), string(upstream.Body), "the Messages route answers in Anthropic's error shape")
				}
			})
		}
	}
}

// @scenario "A stream that ends with its final event is unchanged"
func TestDispatchStream_WholeStreamEndsWithoutError(t *testing.T) {
	for name, lane := range earlyEndLanes() {
		for _, route := range earlyEndRoutes {
			t.Run(name+"/"+string(route), func(t *testing.T) {
				run := runEarlyEnd(t, lane, route, streamWhole)
				require.NoError(t, run.err)
				require.NotEmpty(t, run.frames)
			})
		}
	}
}

// rawEndingServer streams frames, then closes the body cleanly.
func rawEndingServer(t *testing.T, tls bool, frames ...string) *httptest.Server {
	t.Helper()
	handler := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(http.StatusOK)
		for _, frame := range frames {
			_, _ = w.Write([]byte(frame + "\n\n"))
		}
	})
	server := httptest.NewServer(handler)
	if tls {
		server.Close()
		server = httptest.NewTLSServer(handler)
	}
	t.Cleanup(server.Close)
	return server
}

func drainRaw(t *testing.T, it domain.StreamIterator) error {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for it.Next(ctx) {
	}
	require.NoError(t, ctx.Err())
	return it.Err()
}

// @scenario "A stream the provider cuts off halfway ends with an error"
func TestCodexStream_EndsWithAnErrorWithoutItsFinalEvent(t *testing.T) {
	delta := `data: {"type":"response.output_text.delta","delta":"hi"}`
	for name, tc := range map[string]struct {
		frames []string
		whole  bool
	}{
		"cut":   {frames: []string{delta}},
		"empty": {},
		"whole": {frames: []string{delta, `data: {"type":"response.completed","response":{"usage":{"input_tokens":12,"output_tokens":5}}}`}, whole: true},
	} {
		t.Run(name, func(t *testing.T) {
			backend := rawEndingServer(t, false, tc.frames...)
			it, err := codexTestRouter(backend.URL, nil).dispatchCodexStream(context.Background(), codexRequest(`{"model":"m","input":[]}`), "openai_codex/gpt-5.6-terra", codexCredential())
			require.NoError(t, err)
			err = drainRaw(t, it)
			if tc.whole {
				require.NoError(t, err)
				return
			}
			require.Equal(t, streamEndedEarly(), err)
		})
	}
}

// @scenario "A stream the provider cuts off halfway ends with an error"
func TestLangWatchStream_EndsWithAnErrorWithoutItsFinalFrame(t *testing.T) {
	delta := `data: {"choices":[{"delta":{"content":"he"}}]}`
	for name, tc := range map[string]struct {
		frames []string
		whole  bool
	}{
		"cut":                {frames: []string{delta}},
		"empty":              {},
		"whole chat":         {frames: []string{delta, `data: {"choices":[{"delta":{},"finish_reason":"stop"}]}`, "data: [DONE]"}, whole: true},
		"cut chat with DONE": {frames: []string{delta, "data: [DONE]"}},
		"whole messages":     {frames: []string{"event: message_stop\ndata: {\"type\":\"message_stop\"}"}, whole: true},
		"far gateway failed": {frames: []string{delta, "event: error\ndata: {\"type\":\"error\",\"error\":{\"type\":\"provider_error\",\"message\":\"x\"}}", "data: [DONE]"}, whole: true},
	} {
		t.Run(name, func(t *testing.T) {
			far := rawEndingServer(t, true, tc.frames...)
			router := langWatchTestRouter(zap.NewNop())
			router.langWatchClient = far.Client()
			call := langWatchChatCall(far.URL + "/v1")
			if strings.HasSuffix(name, "messages") {
				call.req.Type = domain.RequestTypeMessages
			}
			it, err := router.dispatchLangWatchStream(context.Background(), call)
			require.NoError(t, err)
			var sent strings.Builder
			for it.Next(context.Background()) {
				sent.Write(it.Chunk())
			}
			err = it.Err()
			if tc.whole {
				require.NoError(t, err)
				return
			}
			require.Equal(t, streamEndedEarly(), err)
			assert.NotContains(t, sent.String(), "[DONE]", "a client that stops at [DONE] must still read the error")
		})
	}
}

// A Gemini-native passthrough on /v1beta is forwarded as Google sent it: its
// end is not judged, so a stream that stops without a finish reason stays as is.
// @scenario "A stream that ends with its final event is unchanged"
func TestPassthroughStream_GeminiNativeEndIsNotJudged(t *testing.T) {
	provider := earlyEndProvider(t, streamCut)
	lane := earlyEndLanes()["Gemini"]
	req := &domain.Request{
		Type: domain.RequestTypePassthrough, Model: lane.model,
		Body:        []byte(`{"contents":[{"role":"user","parts":[{"text":"hi"}]}]}`),
		Resolved:    &domain.ResolvedModel{ProviderID: lane.cred.ProviderID, ModelID: lane.model},
		Passthrough: domain.PassthroughRequest{Method: http.MethodPost, Path: "/v1beta/models/" + lane.model + ":streamGenerateContent", RawQuery: "alt=sse", Stream: true},
	}
	it, err := newLocalRouter(t).DispatchStream(context.Background(), req, lane.at(provider.URL))
	require.NoError(t, err)
	t.Cleanup(func() { _ = it.Close() })
	if err := drainRaw(t, it); err != nil {
		assert.NotContains(t, err.Error(), streamEndedEarlyMessage)
	}
}

// A chat provider on /v1/messages that ends with a finish reason bifrost has no
// stop reason for still ends whole: only a Gemini stream is judged by it.
// @scenario "A stream that ends with its final event is unchanged"
func TestMessagesStream_UnmappedFinishReasonStaysWhole(t *testing.T) {
	for name, lane := range map[string]earlyEndLane{
		"custom":   earlyEndLanes()["custom"],
		"DeepSeek": {cred: domain.Credential{ProviderID: domain.ProviderDeepSeek, APIKey: "k"}, model: "deepseek-chat"},
		"a partner model on Vertex": {
			cred:  domain.Credential{ProviderID: domain.ProviderVertex, Extra: map[string]string{"project_id": "p1", "region": "us-central1"}},
			model: "meta/llama-3.3-70b-instruct-maas",
		},
	} {
		t.Run(name, func(t *testing.T) {
			provider := rawEndingServer(t, false,
				"data: "+deltaChunk(chatText1, "null"),
				"data: "+deltaChunk("{}", `"content_filter"`),
				`data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"m","choices":[],"usage":{"prompt_tokens":20,"completion_tokens":5,"total_tokens":25}}`,
				"data: [DONE]")
			it, err := newLocalRouter(t).DispatchStream(context.Background(), lane.request(domain.RequestTypeMessages), lane.at(provider.URL))
			require.NoError(t, err)
			t.Cleanup(func() { _ = it.Close() })
			events, err := collectAnthropicStream(t, context.Background(), it)
			require.NoError(t, err)
			types := eventTypes(events)
			assert.Equal(t, "message_stop", types[len(types)-1])
		})
	}
}

// On Vertex a Gemini, Gemma or fine-tuned (all-digit id) model streams as
// Gemini and is judged so; a partner model answers in chat and is not.
func TestIsGemini_JudgesVertexByItsModel(t *testing.T) {
	vertex := domain.Credential{ProviderID: domain.ProviderVertex}
	for model, gemini := range map[string]bool{
		"gemini-3.5-flash-lite":            true,
		"gemma-3-27b-it":                   true,
		"1234567890123456789":              true,
		"meta/llama-3.3-70b-instruct-maas": false,
		"claude-haiku-4-5":                 false,
	} {
		assert.Equal(t, gemini, isGemini(vertex, model), model)
	}
}

// A final event is a whole data line, never words that quote one.
func TestSSEEnds_OnlyAWholeDataLineIsAnEnd(t *testing.T) {
	for raw, ends := range map[string]bool{
		"data: [DONE]\n\n": true,
		"event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n":                         true,
		"data:{\"type\":\"response.completed\"}\r\n\r\n":                                     true,
		"data: {\"choices\":[{\"delta\":{\"content\":\"end with data: [DONE]\"}}]}\n\n":      false,
		"data: {\"type\":\"content_block_delta\",\"delta\":{\"text\":\"message_stop\"}}\n\n": false,
		"data: {\"type\":\"message_st":                                                       false,
		"data: {\"type\":\"response.completed\",\"response\":{\"output\":[{\"text\":\"hal":   false,
	} {
		assert.Equal(t, ends, sseEnds([]byte(raw)), raw)
	}
}

// Dispatch stamps the request's provider and model onto the error it returns,
// so two calls must never share one error value.
func TestStreamEndErrors_AreNewForEveryCall(t *testing.T) {
	var opened []*domain.UpstreamError
	for _, lane := range []earlyEndLane{earlyEndLanes()["OpenAI"], earlyEndLanes()["Anthropic"]} {
		provider := earlyEndProvider(t, streamEmpty)
		_, err := newLocalRouter(t).DispatchStream(context.Background(), lane.request(domain.RequestTypeResponses), lane.at(provider.URL))
		var upstream *domain.UpstreamError
		require.ErrorAs(t, err, &upstream)
		assert.Equal(t, streamEmptyMessage, upstream.Message)
		opened = append(opened, upstream)
	}
	opened[0].Provider, opened[0].Model = "openai", "gpt-5-mini"
	assert.Empty(t, opened[1].Provider, "stamping one call's error must not reach another's")
	assert.Empty(t, opened[1].Model)

	first, second := endedEarly(context.Background(), false), endedEarly(context.Background(), false)
	assert.NotSame(t, first, second)
}

// One event's data may span several data lines; SSE joins them.
func TestSSEEnds_JoinsTheDataLinesOfOneEvent(t *testing.T) {
	assert.True(t, sseEnds([]byte("data: {\"type\":\"response.completed\",\ndata: \"response\":{\"status\":\"completed\"}}\n\n")))
	assert.False(t, sseEnds([]byte("data: {\"type\":\"response.completed\",\n\ndata: \"response\":{}}\n\n")), "two events, neither whole")
}

// The bytes a raw lane read last before a cut are dropped when an event in
// them was cut, and closed by a blank line when whole, so the error event the
// writer adds next is never glued onto them.
func TestCutTail_DropsACutEventAndClosesAWholeOne(t *testing.T) {
	for frame, want := range map[string]string{
		`data: {"type":"response.completed","response":`:           "",
		`data: {"type":"response.output_text.delta","delta":"hi"}`: "data: {\"type\":\"response.output_text.delta\",\"delta\":\"hi\"}\n\n",
		"data: {\"choices\":[]}\n\n":                               "data: {\"choices\":[]}\n\n",
		"event: message_start\n":                                   "",
	} {
		assert.Equal(t, want, string(cutTail([]byte(frame))), frame)
	}
}

// @scenario "A stream the provider cuts off halfway ends with an error"
func TestRawLanes_ErrorEventIsNotGluedToACutFrame(t *testing.T) {
	t.Run("LangWatch", func(t *testing.T) {
		far := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = w.Write([]byte("data: {\"choices\":[{\"delta\":{\"content\":\"he\"}}]}\n\ndata: {\"choices\":[{\"delta\":{\"content\":\"ll"))
		}))
		t.Cleanup(far.Close)
		router := langWatchTestRouter(zap.NewNop())
		router.langWatchClient = far.Client()
		it, err := router.dispatchLangWatchStream(context.Background(), langWatchChatCall(far.URL+"/v1"))
		require.NoError(t, err)
		var sent strings.Builder
		for it.Next(context.Background()) {
			sent.Write(it.Chunk())
		}
		require.Equal(t, streamEndedEarly(), it.Err())
		assert.Equal(t, "data: {\"choices\":[{\"delta\":{\"content\":\"he\"}}]}\n\n", sent.String(), "the cut event is dropped")
	})
	t.Run("codex", func(t *testing.T) {
		backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = w.Write([]byte(`data: {"type":"response.output_text.delta","delta":"hi"}`))
		}))
		t.Cleanup(backend.Close)
		it, err := codexTestRouter(backend.URL, nil).dispatchCodexStream(context.Background(), codexRequest(`{"model":"m","input":[]}`), "openai_codex/gpt-5.6-terra", codexCredential())
		require.NoError(t, err)
		var sent strings.Builder
		for it.Next(context.Background()) {
			sent.Write(it.Chunk())
		}
		require.Equal(t, streamEndedEarly(), it.Err())
		assert.True(t, strings.HasSuffix(sent.String(), "\n\n"), "a whole event ends with its blank line: %q", sent.String())
	})
	t.Run("Anthropic passthrough", func(t *testing.T) {
		whole := namedSSE(`{"type":"message_start","message":{"id":"m","type":"message","role":"assistant","content":[],"usage":{"input_tokens":20,"output_tokens":1}}}`)
		cut := "event: content_block_delta\ndata: {\"type\":\"content_block_de"
		for name, provider := range map[string]*httptest.Server{
			"closed cleanly":               exactBodyServer(t, whole+cut),
			"connection breaks in a chunk": brokenChunkServer(t, whole+cut),
		} {
			t.Run(name, func(t *testing.T) {
				lane := earlyEndLanes()["Anthropic"]
				it, err := newLocalRouter(t).DispatchStream(context.Background(), lane.request(domain.RequestTypeMessages), lane.at(provider.URL))
				require.NoError(t, err)
				t.Cleanup(func() { _ = it.Close() })
				var sent strings.Builder
				for it.Next(context.Background()) {
					sent.Write(it.Chunk())
				}
				require.Error(t, it.Err())
				assert.Equal(t, whole, sent.String(), "only whole events are forwarded")
			})
		}
	})
}

// exactBodyServer sends body as it is, then closes the stream cleanly.
func exactBodyServer(t *testing.T, body string) *httptest.Server {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(server.Close)
	return server
}

// brokenChunkServer sends body inside one HTTP chunk that claims more bytes,
// then drops the connection: the read breaks in the middle of the chunk.
func brokenChunkServer(t *testing.T, body string) *httptest.Server {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		conn, buf, err := w.(http.Hijacker).Hijack()
		if err != nil {
			return
		}
		defer func() { _ = conn.Close() }()
		_, _ = fmt.Fprintf(buf, "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n%x\r\n%s", len(body)+64, body)
		_ = buf.Flush()
	}))
	t.Cleanup(server.Close)
	return server
}
