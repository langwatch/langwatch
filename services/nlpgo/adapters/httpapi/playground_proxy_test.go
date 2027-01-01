package httpapi

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/pkg/health"
	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// fakeProxy is a minimal PlaygroundProxy stub for handler tests. It
// records the inbound request and replies with whatever the test set.
// Both typed (Dispatch/DispatchStream) and passthrough (Dispatch is
// the only entry point on PlaygroundProxy — passthrough flows through
// the same Dispatch call with Type=RequestTypePassthrough plus the
// HTTPMethod/Headers/RawQuery fields populated, since the
// shimAdapter routes to dispatcher.Passthrough internally) requests
// land here.
type fakeProxy struct {
	syncResp   *playgroundProxyResponse
	syncErr    error
	streamCh   chan []byte
	streamErr  error
	gotRequest playgroundProxyRequest
	called     int
}

func (f *fakeProxy) Dispatch(_ context.Context, req playgroundProxyRequest) (*playgroundProxyResponse, error) {
	f.called++
	f.gotRequest = req
	if f.syncErr != nil {
		return nil, f.syncErr
	}
	return f.syncResp, nil
}

func (f *fakeProxy) DispatchStream(_ context.Context, req playgroundProxyRequest) (playgroundProxyStream, error) {
	f.called++
	f.gotRequest = req
	if f.streamErr != nil {
		return nil, f.streamErr
	}
	return &fakeStream{ch: f.streamCh}, nil
}

type fakeStream struct {
	ch     chan []byte
	cur    []byte
	closed bool
	err    error
}

func (s *fakeStream) Next(_ context.Context) bool {
	if s.closed {
		return false
	}
	chunk, ok := <-s.ch
	if !ok {
		s.closed = true
		return false
	}
	s.cur = chunk
	return true
}
func (s *fakeStream) Chunk() []byte { return s.cur }
func (s *fakeStream) Err() error    { return s.err }
func (s *fakeStream) Close() error  { s.closed = true; return nil }

func newProxyTestServer(t *testing.T, fake *fakeProxy) *httptest.Server {
	t.Helper()
	probes := health.New("test")
	probes.MarkStarted()
	router := NewRouter(RouterDeps{
		Health:          probes,
		Version:         "test",
		PlaygroundProxy: fake,
	})
	srv := httptest.NewServer(router)
	t.Cleanup(srv.Close)
	return srv
}

func TestPlaygroundProxy_NonStreamingChatCompletions_ForwardsBodyAndCredential(t *testing.T) {
	fake := &fakeProxy{
		syncResp: &playgroundProxyResponse{
			StatusCode: 200,
			Headers:    http.Header{"Content-Type": []string{"application/json"}},
			Body:       []byte(`{"id":"chatcmpl-1","choices":[{"message":{"role":"assistant","content":"hello"}}]}`),
		},
	}
	srv := newProxyTestServer(t, fake)

	body := `{"model":"openai/gpt-5-mini","messages":[{"role":"user","content":"hi"}]}`
	req, _ := http.NewRequest(http.MethodPost, srv.URL+"/go/proxy/v1/chat/completions", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("x-litellm-model", "openai/gpt-5-mini")
	req.Header.Set("x-litellm-api_key", "sk-test")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("Do: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		respBody, _ := io.ReadAll(resp.Body)
		t.Fatalf("status = %d, body = %s", resp.StatusCode, respBody)
	}
	respBody, _ := io.ReadAll(resp.Body)
	if !bytes.Contains(respBody, []byte(`"hello"`)) {
		t.Errorf("response body lost upstream content: %s", respBody)
	}

	// Wire-shape: dispatcher saw the bare model + the right RequestType.
	if fake.gotRequest.Type != domain.RequestTypeChat {
		t.Errorf("Type = %q, want chat", fake.gotRequest.Type)
	}
	if fake.gotRequest.Model != "gpt-5-mini" {
		t.Errorf("Model = %q, want gpt-5-mini (provider prefix stripped)", fake.gotRequest.Model)
	}
	if fake.gotRequest.Credential.ProviderID != domain.ProviderOpenAI {
		t.Errorf("ProviderID = %q", fake.gotRequest.Credential.ProviderID)
	}
	if fake.gotRequest.Credential.APIKey != "sk-test" {
		t.Errorf("APIKey = %q", fake.gotRequest.Credential.APIKey)
	}
	// body.model is rewritten to the bare id before dispatch. OpenAI
	// rejects the langwatch-internal "openai/gpt-5-mini" prefix in body.model
	// with `{"error":"invalid model ID"}`, and Bifrost raw-forwards the body
	// to OpenAI for OpenAI-compatible providers (bifrost_parser.go:50-58),
	// so the rewrite has to happen at this layer. Caught by Studio Monaco
	// code-completion 500s on FF=on (2026-04-29 dogfood).
	if bytes.Contains(fake.gotRequest.Body, []byte("openai/gpt-5-mini")) {
		t.Errorf("body.model should be rewritten from 'openai/gpt-5-mini' to bare 'gpt-5-mini', got: %s", fake.gotRequest.Body)
	}
	if !bytes.Contains(fake.gotRequest.Body, []byte(`"model":"gpt-5-mini"`)) {
		t.Errorf("body.model should be 'gpt-5-mini' (bare), got: %s", fake.gotRequest.Body)
	}
	// Other body fields preserved (key order may shift through json
	// round-trip; we assert the content via Unmarshal).
	var roundTripped struct {
		Messages []struct {
			Role    string `json:"role"`
			Content string `json:"content"`
		} `json:"messages"`
	}
	if err := json.Unmarshal(fake.gotRequest.Body, &roundTripped); err != nil {
		t.Fatalf("forwarded body is not valid JSON: %v\n%s", err, fake.gotRequest.Body)
	}
	if len(roundTripped.Messages) != 1 || roundTripped.Messages[0].Role != "user" || roundTripped.Messages[0].Content != "hi" {
		t.Errorf("messages array contents lost in rewrite, got: %+v", roundTripped.Messages)
	}
}

func TestPlaygroundProxy_NonReasoningModelBodyForwardedByteForByte(t *testing.T) {
	// For non-reasoning models, when the caller already sends a bare
	// model id (no provider prefix), the body is forwarded byte-for-byte
	// — preserving OpenAI's prompt-prefix auto-cache hits for the common
	// playground-tRPC / model.factory.ts callers that already speak the
	// OpenAI wire format directly. (Reasoning models trigger
	// ApplyReasoningOverrides and are covered separately below.)
	fake := &fakeProxy{
		syncResp: &playgroundProxyResponse{
			StatusCode: 200,
			Headers:    http.Header{"Content-Type": []string{"application/json"}},
			Body:       []byte(`{"id":"chatcmpl-1","choices":[]}`),
		},
	}
	srv := newProxyTestServer(t, fake)

	body := `{"model":"gpt-4o","messages":[{"role":"user","content":"hi"}]}`
	req, _ := http.NewRequest(http.MethodPost, srv.URL+"/go/proxy/v1/chat/completions", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("x-litellm-model", "openai/gpt-4o")
	req.Header.Set("x-litellm-api_key", "sk-test")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("Do: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		respBody, _ := io.ReadAll(resp.Body)
		t.Fatalf("status = %d, body = %s", resp.StatusCode, respBody)
	}
	if string(fake.gotRequest.Body) != body {
		t.Errorf("body should be forwarded byte-for-byte when model is non-reasoning + already bare, got: %s", fake.gotRequest.Body)
	}
}

func TestPlaygroundProxy_ReasoningModelMigratesMaxTokensToCompletion(t *testing.T) {
	// gpt-5* / o1 / o3 / o4 reject `max_tokens` ("Unsupported parameter:
	// 'max_tokens' is not supported with this model. Use
	// 'max_completion_tokens' instead.") and pin temperature to 1.0.
	// llmexecutor.ApplyReasoningOverrides already handles this for the
	// internal runSignature path; the proxy mirrors it for /go/proxy/v1
	// callers (Vercel AI SDK in modelProviders/utils.ts emits max_tokens
	// by default — Studio Monaco code-completion 500'd on this until the
	// fix shipped 2026-04-29).
	fake := &fakeProxy{
		syncResp: &playgroundProxyResponse{
			StatusCode: 200,
			Headers:    http.Header{"Content-Type": []string{"application/json"}},
			Body:       []byte(`{"id":"chatcmpl-1","choices":[{"message":{"role":"assistant","content":"ok"}}]}`),
		},
	}
	srv := newProxyTestServer(t, fake)

	body := `{"model":"openai/gpt-5-mini","max_tokens":64,"temperature":0,"messages":[{"role":"user","content":"hi"}]}`
	req, _ := http.NewRequest(http.MethodPost, srv.URL+"/go/proxy/v1/chat/completions", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("x-litellm-model", "openai/gpt-5-mini")
	req.Header.Set("x-litellm-api_key", "sk-test")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("Do: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		respBody, _ := io.ReadAll(resp.Body)
		t.Fatalf("status = %d, body = %s", resp.StatusCode, respBody)
	}

	// Old keys gone, new keys present.
	if bytes.Contains(fake.gotRequest.Body, []byte(`"max_tokens"`)) {
		t.Errorf("body must NOT contain max_tokens for reasoning model, got: %s", fake.gotRequest.Body)
	}
	if !bytes.Contains(fake.gotRequest.Body, []byte(`"max_completion_tokens"`)) {
		t.Errorf("body must contain max_completion_tokens for reasoning model, got: %s", fake.gotRequest.Body)
	}
	// temperature pinned to 1.0 (reasoning models reject other values).
	if !bytes.Contains(fake.gotRequest.Body, []byte(`"temperature":1`)) {
		t.Errorf("temperature must be pinned to 1 for reasoning model, got: %s", fake.gotRequest.Body)
	}
	// Model still rewritten to bare.
	if !bytes.Contains(fake.gotRequest.Body, []byte(`"model":"gpt-5-mini"`)) {
		t.Errorf("body.model must be bare 'gpt-5-mini', got: %s", fake.gotRequest.Body)
	}
}

func TestPlaygroundProxy_StreamingDeltasFlushAsTheyArrive(t *testing.T) {
	fake := &fakeProxy{streamCh: make(chan []byte, 4)}
	fake.streamCh <- []byte("data: {\"choices\":[{\"delta\":{\"content\":\"he\"}}]}\n\n")
	fake.streamCh <- []byte("data: {\"choices\":[{\"delta\":{\"content\":\"llo\"}}]}\n\n")
	fake.streamCh <- []byte("data: [DONE]\n\n")
	close(fake.streamCh)

	srv := newProxyTestServer(t, fake)

	body := `{"model":"openai/gpt-5-mini","stream":true,"messages":[{"role":"user","content":"hi"}]}`
	req, _ := http.NewRequest(http.MethodPost, srv.URL+"/go/proxy/v1/chat/completions", strings.NewReader(body))
	req.Header.Set("x-litellm-model", "openai/gpt-5-mini")
	req.Header.Set("x-litellm-api_key", "sk-test")
	req.Header.Set("Content-Type", "application/json")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("Do: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d", resp.StatusCode)
	}
	if ct := resp.Header.Get("Content-Type"); !strings.HasPrefix(ct, "text/event-stream") {
		t.Errorf("Content-Type = %q, want text/event-stream", ct)
	}

	// Drain the SSE stream and assert frame ordering.
	var frames []string
	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 0, 1024), 1024*1024)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		frames = append(frames, line)
	}
	if len(frames) < 3 {
		t.Fatalf("expected at least 3 SSE frames, got %d: %v", len(frames), frames)
	}
	if !strings.Contains(frames[0], `"he"`) || !strings.Contains(frames[1], `"llo"`) {
		t.Errorf("ordering wrong: %v", frames)
	}
	if frames[len(frames)-1] != "data: [DONE]" {
		t.Errorf("last frame = %q, want [DONE]", frames[len(frames)-1])
	}

	// Stream call counted once.
	if fake.called != 1 {
		t.Errorf("DispatchStream called %d times, want 1", fake.called)
	}
	if fake.gotRequest.Type != domain.RequestTypeChat {
		t.Errorf("Type = %q, want chat for streaming chat-completions", fake.gotRequest.Type)
	}
}

func TestPlaygroundProxy_MissingProviderHeader_400(t *testing.T) {
	fake := &fakeProxy{}
	srv := newProxyTestServer(t, fake)

	body := `{"model":"gpt-5-mini","messages":[]}`
	req, _ := http.NewRequest(http.MethodPost, srv.URL+"/go/proxy/v1/chat/completions", strings.NewReader(body))
	// No x-litellm-model with provider prefix and no x-litellm-custom_llm_provider.
	req.Header.Set("Content-Type", "application/json")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("Do: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", resp.StatusCode)
	}
	if fake.called != 0 {
		t.Errorf("dispatcher must not be called when provider is missing (got %d calls)", fake.called)
	}
}

func TestPlaygroundProxy_DispatcherErrorReturns502(t *testing.T) {
	fake := &fakeProxy{syncErr: errors.New("upstream down")}
	srv := newProxyTestServer(t, fake)

	body := `{"model":"openai/gpt-5-mini","messages":[]}`
	req, _ := http.NewRequest(http.MethodPost, srv.URL+"/go/proxy/v1/chat/completions", strings.NewReader(body))
	req.Header.Set("x-litellm-model", "openai/gpt-5-mini")
	req.Header.Set("x-litellm-api_key", "sk-test")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("Do: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 500 || resp.StatusCode >= 600 {
		t.Errorf("status = %d, want 5xx for dispatcher error", resp.StatusCode)
	}
}

// The Bedrock Converse lane keeps no native body, so its refusal is an envelope of the status and
// message; every other lane's body is passed on as it came.
//
// @scenario "a provider's refusal keeps its status, message and retry headers"
func TestPlaygroundProxy_ProviderRefusalKeepsItsStatusAndMessage(t *testing.T) {
	refused := &domain.UpstreamError{
		StatusCode: http.StatusForbidden,
		Message:    "The security token included in the request is invalid.",
		ErrorCode:  "UnrecognizedClientException",
		Provider:   "bedrock",
	}
	native := &domain.UpstreamError{
		StatusCode: http.StatusTooManyRequests,
		Body:       []byte(`{"error":{"message":"slow down","code":"rate_limit_exceeded"}}`),
		Headers:    map[string]string{"Retry-After": "7"},
	}
	for name, stream := range map[string]string{"sync": "false", "stream": "true"} {
		t.Run(name, func(t *testing.T) {
			call := func(refusal error) (*http.Response, string) {
				srv := newProxyTestServer(t, &fakeProxy{syncErr: refusal, streamErr: refusal})
				body := `{"model":"gpt-5-mini","messages":[],"stream":` + stream + `}`
				req, err := http.NewRequest(http.MethodPost, srv.URL+"/go/proxy/v1/chat/completions", strings.NewReader(body))
				require.NoError(t, err)
				req.Header.Set("x-litellm-model", "openai/gpt-5-mini")
				req.Header.Set("x-litellm-api_key", "sk-test")
				resp, err := http.DefaultClient.Do(req)
				require.NoError(t, err)
				defer resp.Body.Close()
				raw, err := io.ReadAll(resp.Body)
				require.NoError(t, err)
				return resp, string(raw)
			}

			answered, body := call(refused)
			assert.Equal(t, http.StatusForbidden, answered.StatusCode)
			assert.JSONEq(t, `{"type":"error","error":{"type":"provider_error",
				"code":"UnrecognizedClientException",
				"message":"The security token included in the request is invalid."}}`, body)

			limited, body := call(native)
			assert.Equal(t, http.StatusTooManyRequests, limited.StatusCode)
			assert.Equal(t, "7", limited.Header.Get("Retry-After"))
			assert.JSONEq(t, string(native.Body), body)
		})
	}
}

// A refusal the dispatcher made of the caller keeps its own status, so a
// scenario judge that hits a rate limit reads the limit, not "Bad Gateway".
func TestPlaygroundProxy_DispatcherRefusalKeepsItsStatus(t *testing.T) {
	refusal := herr.New(context.Background(), domain.ErrRateLimited, herr.M{"message": "rpm 1 exceeded"})
	fake := &fakeProxy{syncErr: refusal}
	srv := newProxyTestServer(t, fake)

	body := `{"model":"openai/gpt-5-mini","messages":[]}`
	req, _ := http.NewRequest(http.MethodPost, srv.URL+"/go/proxy/v1/chat/completions", strings.NewReader(body))
	req.Header.Set("x-litellm-model", "openai/gpt-5-mini")
	req.Header.Set("x-litellm-api_key", "sk-test")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("Do: %v", err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusTooManyRequests {
		t.Fatalf("status = %d, want 429; body %s", resp.StatusCode, raw)
	}
	if !strings.Contains(string(raw), "rate_limited") {
		t.Errorf("body does not name the rate limit: %s", raw)
	}
}

// As a 502 the caller would retry it and never read which setting is missing.
//
// @scenario "a provider saved without its API key is refused with the reason"
func TestPlaygroundProxy_MissingAPIKeyKeepsItsReason(t *testing.T) {
	const reason = "This model provider has no API key saved."
	refusal := herr.New(context.Background(), domain.ErrProviderConfigInvalid, herr.M{"message": reason})
	srv := newProxyTestServer(t, &fakeProxy{syncErr: refusal})

	body := `{"model":"azure/gpt-5-mini","messages":[]}`
	req, _ := http.NewRequest(http.MethodPost, srv.URL+"/go/proxy/v1/chat/completions", strings.NewReader(body))
	req.Header.Set("x-litellm-model", "azure/gpt-5-mini")
	req.Header.Set("x-litellm-api_base", "https://acme.openai.azure.com")

	resp, err := http.DefaultClient.Do(req)
	require.NoError(t, err)
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	assert.Equal(t, http.StatusBadRequest, resp.StatusCode)
	assert.Contains(t, string(raw), reason)
}

// TestPlaygroundProxy_PassthroughStreamPathDetectsActionSuffix pins
// CodeRabbit feedback on PR #3607: Gemini-native streaming endpoints
// (`:streamGenerateContent`, `:streamRawPredict`) signal streaming via
// the URL action suffix — they don't set OpenAI's `"stream": true`
// body flag. Pre-fix the handler peeked only at body.stream and
// streamGenerateContent calls fell through to handleSync, discarding
// SSE deltas. Post-fix isPassthroughStreamPath promotes streaming
// when the path's `:`-action matches a known stream action.
func TestPlaygroundProxy_PassthroughStreamPathDetectsActionSuffix(t *testing.T) {
	cases := []struct {
		name string
		path string
		want bool
	}{
		{"sync_generateContent", "/models/gemini-2.5-flash:generateContent", false},
		{"stream_generateContent", "/models/gemini-2.5-flash:streamGenerateContent", true},
		{"stream_rawPredict", "/publishers/google/models/gemini-2.5-flash:streamRawPredict", true},
		{"sync_countTokens", "/models/gemini-2.5-flash:countTokens", false},
		{"no_action_suffix", "/models/gemini-2.5-flash", false},
		{"unknown_action", "/models/gemini-2.5-flash:fakeAction", false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := isPassthroughStreamPath(tc.path)
			if got != tc.want {
				t.Errorf("isPassthroughStreamPath(%q) = %v, want %v", tc.path, got, tc.want)
			}
		})
	}
}

// TestFilterPassthroughHeaders_StripsConnectionNominatedHeaders pins
// CodeRabbit feedback on PR #3607: RFC 7230 §6.1 says headers nominated
// by `Connection: Foo, Bar` are also hop-by-hop. The static denylist
// already drops Connection itself, but pre-fix it forwarded any
// header named in the Connection token list (e.g. `Connection: Foo` +
// `Foo: bar` would leak `Foo: bar` upstream). Post-fix we parse the
// Connection tokens and add them to the skip set.
func TestFilterPassthroughHeaders_StripsConnectionNominatedHeaders(t *testing.T) {
	in := http.Header{}
	in.Set("Connection", "X-Hop-By-Hop, Trailer-Test")
	in.Set("X-Hop-By-Hop", "should-be-stripped")
	in.Set("Trailer-Test", "should-be-stripped-too")
	in.Set("Accept", "application/json")  // canonical pass-through
	in.Set("Authorization", "Bearer x")   // explicit deny
	in.Set("X-LangWatch-Trace-Id", "tid") // pass-through
	in.Set("x-litellm-model", "leak")     // explicit deny

	out := filterPassthroughHeaders(in)

	for _, k := range []string{"X-Hop-By-Hop", "Trailer-Test", "Connection", "Authorization", "X-Litellm-Model"} {
		if _, present := out[k]; present {
			t.Errorf("header %q must NOT be forwarded: %v", k, out)
		}
	}
	if out["Accept"] != "application/json" {
		t.Errorf("Accept lost: %v", out)
	}
	if out["X-Langwatch-Trace-Id"] != "tid" && out["X-LangWatch-Trace-Id"] != "tid" {
		t.Errorf("X-LangWatch-Trace-Id should pass through: %v", out)
	}
}

func TestPlaygroundProxy_PassthroughForwardsHTTPShapeToDispatcher(t *testing.T) {
	// /v1beta/* paths (Gemini-native generateContent + streamGenerateContent,
	// called by gemini-cli + Google GenAI SDK) classify as
	// RequestTypePassthrough and now reach the dispatcher's typed
	// Passthrough API. Pre-fix the handler short-circuited with a 501
	// passthrough_not_implemented; post-fix it captures the inbound HTTP
	// method/query/forwarded-headers and hands them to the proxy so the
	// dispatcher can reconstruct the upstream call. Auth headers
	// (x-litellm-*, Authorization) are stripped by the handler since the
	// gateway already parsed them into the typed Credential.
	fake := &fakeProxy{
		syncResp: &playgroundProxyResponse{
			StatusCode: 200,
			Headers:    http.Header{"Content-Type": []string{"application/json"}},
			Body:       []byte(`{"candidates":[{"content":{"parts":[{"text":"ok"}]}}]}`),
		},
	}
	srv := newProxyTestServer(t, fake)

	body := `{"model":"vertex_ai/gemini-2.5-flash","contents":[]}`
	req, _ := http.NewRequest(http.MethodPost, srv.URL+"/go/proxy/v1beta/models/gemini-2.5-flash:generateContent?alt=json", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("x-litellm-model", "vertex_ai/gemini-2.5-flash")
	req.Header.Set("x-litellm-vertex_credentials", `{"type":"service_account"}`)
	req.Header.Set("x-litellm-vertex_project", "p")
	req.Header.Set("x-litellm-vertex_location", "us-central1")
	// Authorization header should be stripped — never expected from a
	// /v1beta caller in our deployment shape; if forwarded it would
	// leak the inbound auth to the upstream provider.
	req.Header.Set("Authorization", "Bearer should-be-stripped")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("Do: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		respBody, _ := io.ReadAll(resp.Body)
		t.Fatalf("status = %d, body = %s", resp.StatusCode, respBody)
	}

	// (1) Dispatcher was called exactly once.
	if fake.called != 1 {
		t.Errorf("dispatcher called %d times, want 1", fake.called)
	}
	// (2) Type classified as passthrough.
	if fake.gotRequest.Type != domain.RequestTypePassthrough {
		t.Errorf("Type = %q, want passthrough", fake.gotRequest.Type)
	}
	// (3) HTTP shape captured for dispatcher.PassthroughRequest.
	if fake.gotRequest.HTTPMethod != http.MethodPost {
		t.Errorf("HTTPMethod = %q, want POST", fake.gotRequest.HTTPMethod)
	}
	if fake.gotRequest.HTTPPath != "/models/gemini-2.5-flash:generateContent" {
		t.Errorf("HTTPPath = %q, want /models/gemini-2.5-flash:generateContent", fake.gotRequest.HTTPPath)
	}
	if fake.gotRequest.HTTPRawQuery != "alt=json" {
		t.Errorf("HTTPRawQuery = %q, want alt=json", fake.gotRequest.HTTPRawQuery)
	}
	// (4) Forwarded headers include caller's Content-Type / Accept but
	// strip x-litellm-* (already in Credential) and Authorization.
	hdrs := fake.gotRequest.HTTPHeaders
	if hdrs == nil {
		t.Fatal("HTTPHeaders nil — passthrough must forward inbound headers")
	}
	if hdrs["Accept"] != "application/json" {
		t.Errorf("Accept header lost: %v", hdrs)
	}
	for k := range hdrs {
		lk := strings.ToLower(k)
		if strings.HasPrefix(lk, "x-litellm-") {
			t.Errorf("x-litellm-* header must NOT be forwarded (already in Credential): %q", k)
		}
		if lk == "authorization" {
			t.Errorf("Authorization header must NOT be forwarded to upstream: %q", k)
		}
	}
	// (5) Credential parsed from x-litellm-* headers reached the dispatcher.
	if fake.gotRequest.Credential.ProviderID != domain.ProviderVertex {
		t.Errorf("ProviderID = %q, want vertex_ai", fake.gotRequest.Credential.ProviderID)
	}
}

func TestPlaygroundProxy_PathClassification(t *testing.T) {
	cases := map[string]domain.RequestType{
		"/go/proxy/v1/chat/completions":                domain.RequestTypeChat,
		"/go/proxy/v1/messages":                        domain.RequestTypeMessages,
		"/go/proxy/v1/embeddings":                      domain.RequestTypeEmbeddings,
		"/go/proxy/v1/responses":                       domain.RequestTypeResponses,
		"/go/proxy/v1beta/models/gemini-2.0-flash:run": domain.RequestTypePassthrough,
		"/go/proxy/v1/some/unknown/path":               domain.RequestTypePassthrough,
	}
	for path, want := range cases {
		got, _ := classifyPath(path)
		if got != want {
			t.Errorf("classifyPath(%q) = %q, want %q", path, got, want)
		}
	}
}

func TestPlaygroundProxy_NilDispatcherFallsBackTo501(t *testing.T) {
	probes := health.New("test")
	probes.MarkStarted()
	router := NewRouter(RouterDeps{
		Health:          probes,
		Version:         "test",
		PlaygroundProxy: nil, // simulates a deploy without the gateway wired
	})
	srv := httptest.NewServer(router)
	defer srv.Close()

	body := `{"model":"openai/gpt-5-mini","messages":[]}`
	req, _ := http.NewRequest(http.MethodPost, srv.URL+"/go/proxy/v1/chat/completions", strings.NewReader(body))
	req.Header.Set("x-litellm-model", "openai/gpt-5-mini")
	req.Header.Set("x-litellm-api_key", "sk-test")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("Do: %v", err)
	}
	defer resp.Body.Close()
	respBody, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusInternalServerError {
		t.Errorf("status = %d, want 500 from the fall-back stub", resp.StatusCode)
	}
	var env map[string]any
	_ = json.Unmarshal(respBody, &env)
	if env["error"] == nil {
		t.Errorf("body = %s, want herr-formatted error envelope", respBody)
	}
}

// TestFilterPassthroughHeaders_StripsTheInternalSecret keeps the credential
// the app authenticates this hop with out of the upstream call.
//
// This list is a denylist over everything else, so a new internal header is
// forwarded by default. On a passthrough call the upstream is a model provider
// or a customer-configured endpoint, which makes "forwarded by default" the
// wrong default for a secret of ours. RequireInternalSecret has already
// consumed the header by the time a request reaches here, so nothing
// downstream needs it.
func TestFilterPassthroughHeaders_StripsTheInternalSecret(t *testing.T) {
	in := http.Header{}
	in.Set(InternalSecretHeader, "shared-with-the-app")
	in.Set("Accept", "application/json")

	out := filterPassthroughHeaders(in)

	for name, value := range out {
		if strings.EqualFold(name, InternalSecretHeader) {
			t.Errorf("%s must not be forwarded upstream, got %q", InternalSecretHeader, value)
		}
		if value == "shared-with-the-app" {
			t.Errorf("header %q carries the internal secret upstream", name)
		}
	}
	if out["Accept"] != "application/json" {
		t.Errorf("Accept lost while stripping the secret: %v", out)
	}
}

type fakeCatalog map[string]string

func (c fakeCatalog) OutputTokensParameter(modelID string) (string, bool) {
	param, known := c[modelID]
	return param, known
}

func postChatCompletion(t *testing.T, deps RouterDeps, body string) {
	t.Helper()
	probes := health.New("test")
	probes.MarkStarted()
	deps.Health, deps.Version = probes, "test"
	srv := httptest.NewServer(NewRouter(deps))
	t.Cleanup(srv.Close)

	req, _ := http.NewRequest(http.MethodPost, srv.URL+"/go/proxy/v1/chat/completions", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("x-litellm-model", "openai/gpt-5-mini")
	req.Header.Set("x-litellm-api_key", "sk-test")
	resp, err := http.DefaultClient.Do(req)
	require.NoError(t, err)
	defer resp.Body.Close()
	require.Equal(t, http.StatusOK, resp.StatusCode)
}

func okProxy() *fakeProxy {
	return &fakeProxy{syncResp: &playgroundProxyResponse{
		StatusCode: 200,
		Headers:    http.Header{"Content-Type": []string{"application/json"}},
		Body:       []byte(`{"id":"chatcmpl-1"}`),
	}}
}

// @scenario "A workflow LLM call on a marked model sends max_completion_tokens"
func TestPlaygroundProxy_CatalogMarkRenamesTheLimit(t *testing.T) {
	fake := okProxy()
	catalog := fakeCatalog{"openai/acme-reasoner": "max_completion_tokens"}

	postChatCompletion(t, RouterDeps{PlaygroundProxy: fake, ModelCatalog: catalog},
		`{"model":"openai/acme-reasoner","max_tokens":64,"messages":[]}`)

	assert.NotContains(t, string(fake.gotRequest.Body), `"max_tokens"`)
	assert.Contains(t, string(fake.gotRequest.Body), `"max_completion_tokens":64`)
}

// @scenario "Renaming the limit keeps the tool schema's property order"
func TestPlaygroundProxy_ReasoningOverridesKeepToolSchemaOrder(t *testing.T) {
	fake := okProxy()
	tools := `[{"type":"function","function":{"name":"submit_verdict","parameters":{"type":"object",` +
		`"properties":{"reasoning":{"type":"string","description":"why"},"label":{"type":"string","enum":["pass","fail"]}},` +
		`"required":["reasoning","label"],"additionalProperties":false}}}]`
	messages := `[{"role":"system","content":"judge"},{"role":"user","content":"x"}]`

	postChatCompletion(t, RouterDeps{PlaygroundProxy: fake, ModelCatalog: fakeCatalog{}},
		`{"model":"openai/gpt-5-mini","max_tokens":64,"temperature":0,"messages":`+messages+`,"tools":`+tools+`}`)

	sent := string(fake.gotRequest.Body)
	assert.Contains(t, sent, `"tools":`+tools)
	assert.Contains(t, sent, `"messages":`+messages)
	assert.Less(t, strings.Index(sent, `"reasoning":{`), strings.Index(sent, `"label":{`))
	assert.NotContains(t, sent, `"max_tokens"`)
	assert.Contains(t, sent, `"max_completion_tokens"`)
	assert.Contains(t, sent, `"temperature":1`)
}

func TestPlaygroundProxy_DoublyPrefixedReasoningModelKeepsTheNameRule(t *testing.T) {
	fake := okProxy()

	postChatCompletion(t, RouterDeps{PlaygroundProxy: fake, ModelCatalog: fakeCatalog{}},
		`{"model":"custom/openai/gpt-5","max_tokens":64,"messages":[]}`)

	assert.NotContains(t, string(fake.gotRequest.Body), `"max_tokens"`)
	assert.Contains(t, string(fake.gotRequest.Body), `"max_completion_tokens"`)
}

// A typed route never hands its caller a redirect: the caller's SDK would
// follow it with every header it sent here, the engine credential included.
func TestPlaygroundProxy_TypedRouteNeverReturnsARedirect(t *testing.T) {
	noFollow := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}}
	post := func(t *testing.T, srv *httptest.Server, path string) *http.Response {
		t.Helper()
		body := `{"model":"openai/gpt-5-mini","messages":[{"role":"user","content":"hi"}]}`
		req, _ := http.NewRequest(http.MethodPost, srv.URL+path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("x-litellm-model", "openai/gpt-5-mini")
		req.Header.Set("x-litellm-api_key", "sk-test")
		resp, err := noFollow.Do(req)
		require.NoError(t, err)
		t.Cleanup(func() { _ = resp.Body.Close() })
		return resp
	}

	for _, status := range []int{301, 302, 303, 307, 308} {
		t.Run("upstream answers "+http.StatusText(status), func(t *testing.T) {
			fake := &fakeProxy{syncResp: &playgroundProxyResponse{
				StatusCode: status,
				Headers:    http.Header{"Location": []string{"https://elsewhere.test/v1"}},
			}}
			srv := newProxyTestServer(t, fake)

			resp := post(t, srv, "/go/proxy/v1/chat/completions")

			assert.Equal(t, http.StatusBadGateway, resp.StatusCode)
			assert.Empty(t, resp.Header.Get("Location"))
			body, _ := io.ReadAll(resp.Body)
			assert.Contains(t, string(body), "upstream_redirect")
			assert.NotContains(t, string(body), "elsewhere.test")
		})
	}

	t.Run("a non-redirect answer loses its Location header", func(t *testing.T) {
		fake := &fakeProxy{syncResp: &playgroundProxyResponse{
			StatusCode: http.StatusOK,
			Headers: http.Header{
				"Content-Type": []string{"application/json"},
				"Location":     []string{"https://elsewhere.test/v1"},
			},
			Body: []byte(`{"id":"chatcmpl-1"}`),
		}}
		srv := newProxyTestServer(t, fake)

		resp := post(t, srv, "/go/proxy/v1/chat/completions")

		assert.Equal(t, http.StatusOK, resp.StatusCode)
		assert.Empty(t, resp.Header.Get("Location"))
	})

	t.Run("passthrough keeps the provider's answer verbatim", func(t *testing.T) {
		fake := &fakeProxy{syncResp: &playgroundProxyResponse{
			StatusCode: http.StatusFound,
			Headers:    http.Header{"Location": []string{"https://elsewhere.test/v1"}},
		}}
		srv := newProxyTestServer(t, fake)

		resp := post(t, srv, "/go/proxy/v1beta/models/gemini-2.0-flash:generateContent")

		assert.Equal(t, domain.RequestTypePassthrough, fake.gotRequest.Type)
		assert.Equal(t, http.StatusFound, resp.StatusCode)
		assert.Equal(t, "https://elsewhere.test/v1", resp.Header.Get("Location"))
	})
}
