package llmexecutor

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"testing"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/domain"
	"github.com/langwatch/langwatch/services/nlpgo/app"
)

// fakeGateway captures the GatewayRequest that the executor builds, lets
// us assert on every translation step (model id, body, headers, inline
// credentials) without spinning up an HTTP server.
type fakeGateway struct {
	lastReq    app.GatewayRequest
	respBody   []byte
	respStatus int
	respErr    error
}

func (f *fakeGateway) ChatCompletions(ctx context.Context, req app.GatewayRequest) (*app.GatewayResponse, error) {
	f.lastReq = req
	if f.respErr != nil {
		return nil, f.respErr
	}
	return &app.GatewayResponse{
		StatusCode: f.respStatus,
		Body:       f.respBody,
		Headers:    map[string]string{},
	}, nil
}
func (f *fakeGateway) ChatCompletionsStream(ctx context.Context, req app.GatewayRequest) (app.StreamIterator, error) {
	f.lastReq = req
	return nil, errors.New("not used in these tests")
}
func (f *fakeGateway) Messages(ctx context.Context, req app.GatewayRequest) (*app.GatewayResponse, error) {
	return f.ChatCompletions(ctx, req)
}
func (f *fakeGateway) MessagesStream(ctx context.Context, req app.GatewayRequest) (app.StreamIterator, error) {
	return f.ChatCompletionsStream(ctx, req)
}
func (f *fakeGateway) Responses(ctx context.Context, req app.GatewayRequest) (*app.GatewayResponse, error) {
	return f.ChatCompletions(ctx, req)
}
func (f *fakeGateway) ResponsesStream(ctx context.Context, req app.GatewayRequest) (app.StreamIterator, error) {
	return f.ChatCompletionsStream(ctx, req)
}
func (f *fakeGateway) Embeddings(ctx context.Context, req app.GatewayRequest) (*app.GatewayResponse, error) {
	return f.ChatCompletions(ctx, req)
}

// successResponse is a minimal OpenAI-shape chat completion that the
// parser accepts. Tests can override fields per case.
func successResponse(content string) []byte {
	return []byte(`{
		"id":"chatcmpl-1",
		"choices":[{
			"index":0,
			"message":{"role":"assistant","content":"` + content + `"},
			"finish_reason":"stop"
		}],
		"usage":{"prompt_tokens":10,"completion_tokens":2,"total_tokens":12}
	}`)
}

func TestExecute_HappyPathOpenAI(t *testing.T) {
	gw := &fakeGateway{respStatus: 200, respBody: successResponse("hi")}
	exec := New(gw)

	resp, err := exec.Execute(context.Background(), app.LLMRequest{
		Model:    "openai/gpt-5-mini",
		Messages: []app.ChatMessage{{Role: "user", Content: "hello"}},
		LiteLLMParams: map[string]any{
			"api_key": "sk-test",
		},
		ProjectID: "proj_acme",
	})
	if err != nil {
		t.Fatalf("Execute: %v", err)
	}
	if resp.Content != "hi" {
		t.Errorf("expected content hi, got %q", resp.Content)
	}
	if len(resp.Messages) != 1 || resp.Messages[0].Role != "assistant" {
		t.Errorf("expected 1 assistant message, got %#v", resp.Messages)
	}
	if resp.Usage.TotalTokens != 12 {
		t.Errorf("expected total_tokens 12, got %d", resp.Usage.TotalTokens)
	}
}

func TestExecute_AnthropicModelIDDotToDash(t *testing.T) {
	gw := &fakeGateway{respStatus: 200, respBody: successResponse("ok")}
	exec := New(gw)
	_, err := exec.Execute(context.Background(), app.LLMRequest{
		Model:         "anthropic/claude-opus-4.5",
		LiteLLMParams: map[string]any{"api_key": "k"},
	})
	if err != nil {
		t.Fatal(err)
	}
	got := bodyField(t, gw.lastReq.Body, "model")
	if got != "claude-opus-4-5" {
		t.Errorf("expected anthropic dot→dash on bare model, got %q", got)
	}
}

// TestExecute_GeminiPrefixStrippedDoesNotMangleDots is the regression
// test for the iter-21 Gemini bug. The engine's runSignature splits the
// canonical "<provider>/<model>" id into separate Model + Provider
// fields before constructing app.LLMRequest. With only the bare model
// in req.Model, TranslateModelID's empty-provider safety branch fires
// and dot→dashes the id (intended for bare anthropic model names like
// "claude-3.5-sonnet"). For gemini/vertex/etc. that mangling silently
// breaks the upstream call (`gemini-2.5-flash` → `gemini-2-5-flash`,
// 404 from Google). Fix: reconstruct the prefixed id from req.Provider
// before calling TranslateModelID.
func TestExecute_GeminiBareModelWithProviderPreservesDots(t *testing.T) {
	gw := &fakeGateway{respStatus: 200, respBody: successResponse("ok")}
	exec := New(gw)
	_, err := exec.Execute(context.Background(), app.LLMRequest{
		// Mirrors what engine.runSignature emits after splitModel:
		// Model = bare, Provider = separate.
		Model:         "gemini-2.5-flash",
		Provider:      "gemini",
		LiteLLMParams: map[string]any{"api_key": "k"},
	})
	if err != nil {
		t.Fatal(err)
	}
	got := bodyField(t, gw.lastReq.Body, "model")
	if got != "gemini-2.5-flash" {
		t.Errorf("dots must be preserved for gemini; got %q", got)
	}
}

func TestExecute_AnthropicAliasExpansion(t *testing.T) {
	gw := &fakeGateway{respStatus: 200, respBody: successResponse("ok")}
	exec := New(gw)
	_, err := exec.Execute(context.Background(), app.LLMRequest{
		Model:         "anthropic/claude-sonnet-4",
		LiteLLMParams: map[string]any{"api_key": "k"},
	})
	if err != nil {
		t.Fatal(err)
	}
	got := bodyField(t, gw.lastReq.Body, "model")
	if got != "claude-sonnet-4-20250514" {
		t.Errorf("expected anthropic alias expansion (bare), got %q", got)
	}
}

func TestExecute_CustomEmitsBareModelInBody(t *testing.T) {
	// Library pivot: body.model is the bare provider model id; the
	// custom→openai routing now happens via the credential's
	// ProviderID inside the dispatcher adapter, not by rewriting the
	// body. OpenAI-compatible custom endpoints (Together, Mistral,
	// Groq, …) accept bare model names natively.
	gw := &fakeGateway{respStatus: 200, respBody: successResponse("ok")}
	exec := New(gw)
	_, err := exec.Execute(context.Background(), app.LLMRequest{
		Model: "custom/my-llm",
		LiteLLMParams: map[string]any{
			"api_key":  "k",
			"api_base": "https://api.together.xyz/v1",
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	got := bodyField(t, gw.lastReq.Body, "model")
	if got != "my-llm" {
		t.Errorf("expected bare model on the wire, got %q", got)
	}
}

func TestExecute_CustomModelWithSlashUsesRequestProvider(t *testing.T) {
	// The engine strips the "custom/" prefix and stores it on
	// req.Provider — a custom model id containing its own slash
	// ("Qwen/Qwen2.5-32B-Instruct") must not have "Qwen" mis-derived
	// as the provider, and the full id (dots included) must survive
	// onto the wire.
	gw := &fakeGateway{respStatus: 200, respBody: successResponse("ok")}
	exec := New(gw)
	_, err := exec.Execute(context.Background(), app.LLMRequest{
		Model:    "Qwen/Qwen2.5-32B-Instruct",
		Provider: "custom",
		LiteLLMParams: map[string]any{
			"api_base": "http://llm-server:8000/v1",
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	got := bodyField(t, gw.lastReq.Body, "model")
	if got != "Qwen/Qwen2.5-32B-Instruct" {
		t.Errorf("expected full custom model id on the wire, got %q", got)
	}
}

func TestExecute_ReasoningModelOverridesTempAndMaxTokens(t *testing.T) {
	gw := &fakeGateway{respStatus: 200, respBody: successResponse("ok")}
	exec := New(gw)

	temp := 0.2
	maxTok := 1000
	_, err := exec.Execute(context.Background(), app.LLMRequest{
		Model:         "openai/gpt-5-mini",
		Temperature:   &temp,
		MaxTokens:     &maxTok,
		LiteLLMParams: map[string]any{"api_key": "k"},
	})
	if err != nil {
		t.Fatal(err)
	}
	tempV := bodyFloat(t, gw.lastReq.Body, "temperature")
	if tempV != 1.0 {
		t.Errorf("expected reasoning model temperature pinned to 1.0, got %v", tempV)
	}
	// Reasoning models migrate max_tokens → max_completion_tokens
	// (OpenAI's reasoning API rejects max_tokens with HTTP 400).
	if hasField(t, gw.lastReq.Body, "max_tokens") {
		t.Errorf("max_tokens must be absent for reasoning models")
	}
	maxV := bodyFloat(t, gw.lastReq.Body, "max_completion_tokens")
	if maxV < 16000 {
		t.Errorf("expected reasoning model max_completion_tokens floored to 16000, got %v", maxV)
	}
}

// markedCatalog marks the models it lists as taking max_completion_tokens.
type markedCatalog map[string]bool

func (c markedCatalog) OutputTokensParameter(modelID string) (string, bool) {
	if c[modelID] {
		return "max_completion_tokens", true
	}
	return "", false
}

// @scenario "A workflow LLM call on a marked model sends max_completion_tokens"
func TestExecute_CatalogMarkedModelSendsMaxCompletionTokens(t *testing.T) {
	// A model the name rule does not recognize: only the catalog can say.
	gw := &fakeGateway{respStatus: 200, respBody: successResponse("ok")}
	exec := New(gw, WithModelCatalog(markedCatalog{"openai/acme-reasoner": true}))

	maxTok := 900
	_, err := exec.Execute(context.Background(), app.LLMRequest{
		Model:         "openai/acme-reasoner",
		MaxTokens:     &maxTok,
		LiteLLMParams: map[string]any{"api_key": "k"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if hasField(t, gw.lastReq.Body, "max_tokens") {
		t.Errorf("max_tokens must be absent for a catalog-marked model")
	}
	if got := bodyFloat(t, gw.lastReq.Body, "max_completion_tokens"); got != 900 {
		t.Errorf("expected max_completion_tokens 900, got %v", got)
	}
}

// TestExecute_AnthropicReasoningEnabledFloorsMaxTokens pins the
// non-OpenAI half of langwatch_nlp regression ead6141a4. When the
// customer config sets a reasoning field on a non-reasoning-class
// model (e.g. an Anthropic Sonnet with thinkingLevel=high), the
// upstream provider may auto-enable extended thinking with budget_tokens
// that exceed a low max_tokens, producing a 400. The Go path must
// floor max_tokens at reasoningMaxTokensFloor (16000) for ANY model
// when reasoning is requested.
//
// This is the executor-level integration of EnsureReasoningMaxTokens
// (see translator_test.go for the unit-level pin).
func TestExecute_AnthropicReasoningEnabledFloorsMaxTokens(t *testing.T) {
	gw := &fakeGateway{respStatus: 200, respBody: successResponse("ok")}
	exec := New(gw)

	maxTok := 4096
	_, err := exec.Execute(context.Background(), app.LLMRequest{
		Model:           "anthropic/claude-sonnet-4",
		MaxTokens:       &maxTok,
		ReasoningEffort: "high",
		LiteLLMParams:   map[string]any{"api_key": "k"},
	})
	if err != nil {
		t.Fatal(err)
	}
	// Anthropic doesn't get the OpenAI-reasoning rename, so max_tokens
	// stays as max_tokens (not max_completion_tokens) — but the floor
	// applies all the same.
	maxV := bodyFloat(t, gw.lastReq.Body, "max_tokens")
	if maxV < 16000 {
		t.Errorf("expected anthropic max_tokens floored to 16000 when reasoning enabled, got %v", maxV)
	}
}

// TestExecute_NonReasoningRequestPreservesLowMaxTokens guards the
// false-positive direction: a normal Anthropic request without any
// reasoning effort must keep its low max_tokens unchanged.
func TestExecute_NonReasoningRequestPreservesLowMaxTokens(t *testing.T) {
	gw := &fakeGateway{respStatus: 200, respBody: successResponse("ok")}
	exec := New(gw)

	maxTok := 256
	_, err := exec.Execute(context.Background(), app.LLMRequest{
		Model:         "anthropic/claude-sonnet-4",
		MaxTokens:     &maxTok,
		LiteLLMParams: map[string]any{"api_key": "k"},
	})
	if err != nil {
		t.Fatal(err)
	}
	maxV := bodyFloat(t, gw.lastReq.Body, "max_tokens")
	if maxV != 256 {
		t.Errorf("expected non-reasoning max_tokens preserved at 256, got %v", maxV)
	}
}

func TestExecute_AnthropicTemperatureClamped(t *testing.T) {
	gw := &fakeGateway{respStatus: 200, respBody: successResponse("ok")}
	exec := New(gw)

	temp := 1.5
	_, err := exec.Execute(context.Background(), app.LLMRequest{
		Model:         "anthropic/claude-3-5-sonnet-20240620",
		Temperature:   &temp,
		LiteLLMParams: map[string]any{"api_key": "k"},
	})
	if err != nil {
		t.Fatal(err)
	}
	tempV := bodyFloat(t, gw.lastReq.Body, "temperature")
	if tempV != 1.0 {
		t.Errorf("expected anthropic temperature clamped to 1, got %v", tempV)
	}
}

// TestExecute_FiltersEmptyContentMessages pins langwatch_nlp regression
// 1ed2c7fdf ("fix(litellm): fix Anthropic model integration issues") —
// Anthropic strictly rejects messages with empty text content blocks
// ("text content blocks must be non-empty"). Pre-fix the Go path
// forwarded customer-supplied empty messages straight through and the
// gateway returned a 400 when the request hit Claude.
//
// Mirrors Python's _filter_empty_content_messages in template_adapter.py:
// drops messages with nil content, with empty-string content (after
// strip), and (for list-of-blocks content) drops empty text blocks /
// drops the whole message if all blocks were empty. Preserves
// non-text blocks (images, tool calls).
//
// Filter runs unconditionally (not gated on provider): an empty
// message has no information to convey, and OpenAI tolerates the
// removal silently.
func TestExecute_FiltersEmptyContentMessages(t *testing.T) {
	gw := &fakeGateway{respStatus: 200, respBody: successResponse("ok")}
	exec := New(gw)

	_, err := exec.Execute(context.Background(), app.LLMRequest{
		Model: "anthropic/claude-haiku-4-5",
		Messages: []app.ChatMessage{
			{Role: "user", Content: "real message"},
			{Role: "assistant", Content: ""},
			{Role: "user", Content: "   \t\n  "},
			{Role: "system", Content: nil},
			{Role: "user", Content: "another real message"},
		},
		LiteLLMParams: map[string]any{"api_key": "k"},
	})
	if err != nil {
		t.Fatal(err)
	}

	var body struct {
		Messages []map[string]any `json:"messages"`
	}
	if err := json.Unmarshal(gw.lastReq.Body, &body); err != nil {
		t.Fatalf("parse body: %v", err)
	}
	if len(body.Messages) != 2 {
		t.Fatalf("expected 2 messages after empty-content filter, got %d: %+v",
			len(body.Messages), body.Messages)
	}
	if body.Messages[0]["content"] != "real message" {
		t.Errorf("expected first message preserved, got %v", body.Messages[0]["content"])
	}
	if body.Messages[1]["content"] != "another real message" {
		t.Errorf("expected second message preserved, got %v", body.Messages[1]["content"])
	}
}

// TestExecute_FilterPreservesNonTextBlocks guards the second half of
// the regression contract: messages with structured-content lists
// (image blocks, tool calls) MUST survive the filter even when text
// blocks within them are empty. Customer multimodal workflows would
// otherwise silently lose images.
func TestExecute_FilterPreservesNonTextBlocks(t *testing.T) {
	gw := &fakeGateway{respStatus: 200, respBody: successResponse("ok")}
	exec := New(gw)

	imageBlock := map[string]any{
		"type":      "image_url",
		"image_url": map[string]any{"url": "data:image/png;base64,abc"},
	}
	contentList := []any{
		map[string]any{"type": "text", "text": ""},
		imageBlock,
		map[string]any{"type": "text", "text": "describe this"},
	}

	_, err := exec.Execute(context.Background(), app.LLMRequest{
		Model: "anthropic/claude-haiku-4-5",
		Messages: []app.ChatMessage{
			{Role: "user", Content: contentList},
		},
		LiteLLMParams: map[string]any{"api_key": "k"},
	})
	if err != nil {
		t.Fatal(err)
	}

	var body struct {
		Messages []map[string]any `json:"messages"`
	}
	if err := json.Unmarshal(gw.lastReq.Body, &body); err != nil {
		t.Fatalf("parse body: %v", err)
	}
	if len(body.Messages) != 1 {
		t.Fatalf("expected 1 message, got %d", len(body.Messages))
	}
	blocks, ok := body.Messages[0]["content"].([]any)
	if !ok {
		t.Fatalf("expected list content, got %T", body.Messages[0]["content"])
	}
	// Empty text block dropped; image + non-empty text survive.
	if len(blocks) != 2 {
		t.Errorf("expected 2 blocks after filter (image + non-empty text), got %d: %+v",
			len(blocks), blocks)
	}
	// Find the image block — order must be preserved.
	if blocks[0].(map[string]any)["type"] != "image_url" {
		t.Errorf("expected image block to survive, got %+v", blocks[0])
	}
}

// TestExecute_FilterDropsAllEmptyBlocksMessage covers the "all blocks
// empty" case: a structured-list message whose every text block is
// empty must be dropped entirely (rather than forwarded with an empty
// list, which would still 400 Anthropic).
func TestExecute_FilterDropsAllEmptyBlocksMessage(t *testing.T) {
	gw := &fakeGateway{respStatus: 200, respBody: successResponse("ok")}
	exec := New(gw)

	allEmpty := []any{
		map[string]any{"type": "text", "text": ""},
		map[string]any{"type": "text", "text": "  "},
	}

	_, err := exec.Execute(context.Background(), app.LLMRequest{
		Model: "anthropic/claude-haiku-4-5",
		Messages: []app.ChatMessage{
			{Role: "user", Content: "real one"},
			{Role: "assistant", Content: allEmpty},
			{Role: "user", Content: "follow-up"},
		},
		LiteLLMParams: map[string]any{"api_key": "k"},
	})
	if err != nil {
		t.Fatal(err)
	}

	var body struct {
		Messages []map[string]any `json:"messages"`
	}
	if err := json.Unmarshal(gw.lastReq.Body, &body); err != nil {
		t.Fatalf("parse body: %v", err)
	}
	if len(body.Messages) != 2 {
		t.Fatalf("expected 2 messages (all-empty middle dropped), got %d: %+v",
			len(body.Messages), body.Messages)
	}
}

func TestExecute_InlineCredentialsHeaderSetForBedrock(t *testing.T) {
	gw := &fakeGateway{respStatus: 200, respBody: successResponse("ok")}
	exec := New(gw)

	_, err := exec.Execute(context.Background(), app.LLMRequest{
		Model: "bedrock/anthropic.claude-3-sonnet-20240229-v1:0",
		LiteLLMParams: map[string]any{
			"aws_access_key_id":     "AKIA",
			"aws_secret_access_key": "secret",
			"aws_region_name":       "us-east-1",
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	header := gw.lastReq.Headers[headerInlineCredentials]
	raw, _ := base64.StdEncoding.DecodeString(header)
	var parsed map[string]any
	if err := json.Unmarshal(raw, &parsed); err != nil {
		t.Fatalf("inline-creds header malformed: %v", err)
	}
	if parsed["provider"] != "bedrock" {
		t.Errorf("expected provider bedrock in inline-creds, got %v", parsed["provider"])
	}
	bedrock, _ := parsed["bedrock"].(map[string]any)
	if bedrock["aws_access_key_id"] != "AKIA" {
		t.Errorf("expected aws_access_key_id in inline-creds, got %v", bedrock)
	}
}

func TestExecute_OriginHeaderFromContext(t *testing.T) {
	gw := &fakeGateway{respStatus: 200, respBody: successResponse("ok")}
	exec := New(gw)

	ctx := WithOrigin(context.Background(), "evaluation")
	_, err := exec.Execute(ctx, app.LLMRequest{
		Model:         "openai/gpt-5-mini",
		LiteLLMParams: map[string]any{"api_key": "k"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if gw.lastReq.Headers[headerOrigin] != "evaluation" {
		t.Errorf("expected origin header from context, got %q", gw.lastReq.Headers[headerOrigin])
	}
}

func TestExecute_NoOriginInContextLeavesHeaderAbsent(t *testing.T) {
	gw := &fakeGateway{respStatus: 200, respBody: successResponse("ok")}
	exec := New(gw)
	_, err := exec.Execute(context.Background(), app.LLMRequest{
		Model:         "openai/gpt-5-mini",
		LiteLLMParams: map[string]any{"api_key": "k"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, present := gw.lastReq.Headers[headerOrigin]; present {
		t.Errorf("expected origin header absent when context has none")
	}
}

func TestExecute_GatewayNon2xxReturnsTypedError(t *testing.T) {
	gw := &fakeGateway{
		respStatus: 401,
		respBody:   []byte(`{"type":"auth_failed"}`),
	}
	exec := New(gw)
	_, err := exec.Execute(context.Background(), app.LLMRequest{
		Model:         "openai/gpt-5-mini",
		LiteLLMParams: map[string]any{"api_key": "wrong"},
	})
	if err == nil {
		t.Fatalf("expected error on 401")
	}
	herr, ok := err.(*GatewayHTTPError)
	if !ok {
		t.Fatalf("expected *GatewayHTTPError, got %T", err)
	}
	if herr.StatusCode != http.StatusUnauthorized {
		t.Errorf("expected 401, got %d", herr.StatusCode)
	}
	if !strings.Contains(string(herr.Body), "auth_failed") {
		t.Errorf("expected error body forwarded, got %s", herr.Body)
	}
}

// A provider's answer without a body comes back as an error, not a response:
// its status still says whose failure it is. An error of our own has none.
/** @scenario "A model provider's own 500 is filed as the provider being unavailable" */
func TestExecute_KeepsProviderStatusOfAnswerWithoutBody(t *testing.T) {
	for _, tc := range []struct {
		name   string
		err    error
		status int
	}{
		{"provider", domain.WithNoFallback(&domain.UpstreamError{StatusCode: http.StatusInternalServerError}), http.StatusInternalServerError},
		{"ours", herr.New(context.Background(), domain.ErrInternal, nil), 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := New(&fakeGateway{respErr: tc.err}).Execute(context.Background(), app.LLMRequest{
				Model:         "openai/gpt-5-mini",
				Messages:      []app.ChatMessage{{Role: "user", Content: "hi"}},
				LiteLLMParams: map[string]any{"api_key": "sk-test"},
			})
			var answered interface{ HTTPStatusCode() int }
			status := 0
			if errors.As(err, &answered) {
				status = answered.HTTPStatusCode()
			}
			if err == nil || status != tc.status {
				t.Fatalf("status = %d, want %d (err: %v)", status, tc.status, err)
			}
		})
	}
}

func TestExecute_StreamHeaderTrueWhenStreaming(t *testing.T) {
	// Smaller test: just verify buildGatewayRequest emits stream:true
	// for the streaming code path. (Stream end-to-end is covered in the
	// gatewayclient SSE tests.)
	req := app.LLMRequest{
		Model:         "openai/gpt-5-mini",
		LiteLLMParams: map[string]any{"api_key": "k"},
	}
	gwReq, err := (&Executor{}).buildGatewayRequest(context.Background(), req, true)
	if err != nil {
		t.Fatal(err)
	}
	if !bodyBool(t, gwReq.Body, "stream") {
		t.Errorf("expected stream:true in body for streaming call")
	}
}

func TestExecute_NoStreamFieldWhenNotStreaming(t *testing.T) {
	req := app.LLMRequest{
		Model:         "openai/gpt-5-mini",
		LiteLLMParams: map[string]any{"api_key": "k"},
	}
	gwReq, err := (&Executor{}).buildGatewayRequest(context.Background(), req, false)
	if err != nil {
		t.Fatal(err)
	}
	var body map[string]any
	json.Unmarshal(gwReq.Body, &body)
	if _, present := body["stream"]; present {
		t.Errorf("expected stream key absent when not streaming")
	}
}

func TestExecute_ToolCallsForwardedAndResponseToolCallsParsed(t *testing.T) {
	respBody := []byte(`{
		"choices":[{
			"index":0,
			"message":{
				"role":"assistant",
				"content":null,
				"tool_calls":[
					{"id":"call_1","type":"function","function":{"name":"get_weather","arguments":"{\"city\":\"SF\"}"}}
				]
			},
			"finish_reason":"tool_calls"
		}],
		"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}
	}`)
	gw := &fakeGateway{respStatus: 200, respBody: respBody}
	exec := New(gw)

	resp, err := exec.Execute(context.Background(), app.LLMRequest{
		Model: "openai/gpt-5-mini",
		Tools: []app.Tool{
			{Type: "function", Function: map[string]any{"name": "get_weather"}},
		},
		LiteLLMParams: map[string]any{"api_key": "k"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(resp.ToolCalls) != 1 {
		t.Fatalf("expected 1 tool call in response, got %d", len(resp.ToolCalls))
	}
	if resp.ToolCalls[0].ID != "call_1" {
		t.Errorf("expected call_1 id, got %q", resp.ToolCalls[0].ID)
	}
}

// TestExecute_StructuredOutput_BedrockAnthropicRewritesToToolUse pins the
// customer-dogfood fix (2026-05-30): when a signature node sets
// response_format on bedrock + an anthropic-family model, the executor
// must rewrite to a forced tool_use call instead of passing
// response_format through to bifrost. bifrost v1.4.22 routes
// response_format on anthropic-family bedrock models through
// output_config.format which has rolling per-region / per-model-version
// support — when the combination doesn't line up the field is silently
// ignored and the model returns prose, dumping the whole blob into the
// first declared output field via the engine's prose-fallback.
func TestExecute_StructuredOutput_BedrockAnthropicRewritesToToolUse(t *testing.T) {
	// Response side: bifrost returns the model's structured output as a
	// tool_call whose name carries our synthetic prefix. The executor
	// must lift its `arguments` back into Content so the engine sees
	// the JSON object it would have received from a provider that
	// honored response_format natively.
	respBody := []byte(`{
		"choices":[{
			"index":0,
			"message":{
				"role":"assistant",
				"content":null,
				"tool_calls":[
					{"id":"call_1","type":"function","function":{"name":"lw_so_Verifier","arguments":"{\"output\":true,\"reason\":\"yes\"}"}}
				]
			},
			"finish_reason":"tool_calls"
		}],
		"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}
	}`)
	gw := &fakeGateway{respStatus: 200, respBody: respBody}
	exec := New(gw)

	resp, err := exec.Execute(context.Background(), app.LLMRequest{
		Model: "bedrock/us.anthropic.claude-haiku-4-5-20251001-v1:0",
		ResponseFormat: &app.ResponseFormat{
			Type: "json_schema",
			JSONSchema: map[string]any{
				"name":   "Verifier",
				"strict": true,
				"schema": map[string]any{
					"type": "object",
					"properties": map[string]any{
						"output": map[string]any{"type": "boolean"},
						"reason": map[string]any{"type": "string"},
					},
					"required":             []string{"output", "reason"},
					"additionalProperties": false,
				},
			},
		},
		LiteLLMParams: map[string]any{
			"aws_access_key_id":     "AKIA...",
			"aws_secret_access_key": "secret",
			"aws_region_name":       "us-east-1",
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	// Request shape: response_format dropped, tools populated with the
	// synthetic lw_so_<name> tool, tool_choice pinned to it.
	body := gw.lastReq.Body
	if hasField(t, body, "response_format") {
		t.Fatal("response_format must NOT be in body for bedrock+anthropic; expected tool_use rewrite")
	}
	var bodyMap map[string]any
	if err := json.Unmarshal(body, &bodyMap); err != nil {
		t.Fatalf("decode body: %v", err)
	}
	tools, ok := bodyMap["tools"].([]any)
	if !ok || len(tools) != 1 {
		t.Fatalf("expected exactly 1 tool synthesized from response_format, got %v", bodyMap["tools"])
	}
	tool := tools[0].(map[string]any)
	if tool["type"] != "function" {
		t.Errorf("expected synthesized tool.type=function, got %v", tool["type"])
	}
	fn := tool["function"].(map[string]any)
	if fn["name"] != "lw_so_Verifier" {
		t.Errorf("expected tool.function.name=lw_so_Verifier, got %v", fn["name"])
	}
	if fn["parameters"] == nil {
		t.Error("expected tool.function.parameters = response_format.json_schema.schema, got nil")
	}
	if fn["strict"] != true {
		t.Errorf("expected strict=true preserved from response_format.json_schema.strict, got %v", fn["strict"])
	}
	choice, ok := bodyMap["tool_choice"].(map[string]any)
	if !ok {
		t.Fatal("expected tool_choice forcing the synthesized tool, got nil")
	}
	if choice["type"] != "function" {
		t.Errorf("expected tool_choice.type=function, got %v", choice["type"])
	}
	choiceFn := choice["function"].(map[string]any)
	if choiceFn["name"] != "lw_so_Verifier" {
		t.Errorf("expected tool_choice.function.name=lw_so_Verifier, got %v", choiceFn["name"])
	}

	// Response side: Content must contain the lifted tool-call arguments
	// so engine.extractSignatureOutputs parses it as JSON and splits
	// across declared fields.
	if resp.Content != `{"output":true,"reason":"yes"}` {
		t.Errorf("expected Content lifted from tool-call arguments, got %q", resp.Content)
	}
	// Original tool_calls remain on the response for completeness / trace
	// inspection — only Content is mutated.
	if len(resp.ToolCalls) != 1 {
		t.Errorf("expected tool_calls preserved on response, got %d", len(resp.ToolCalls))
	}
}

// TestExecute_StructuredOutput_OpenAILeavesResponseFormatIntact pins
// that the rewrite only fires for bedrock + anthropic-family. Direct
// OpenAI must continue to pass response_format through unchanged
// (it natively supports the OpenAI shape).
func TestExecute_StructuredOutput_OpenAILeavesResponseFormatIntact(t *testing.T) {
	gw := &fakeGateway{respStatus: 200, respBody: successResponse(`ok`)}
	exec := New(gw)

	_, err := exec.Execute(context.Background(), app.LLMRequest{
		Model: "openai/gpt-5-mini",
		ResponseFormat: &app.ResponseFormat{
			Type: "json_schema",
			JSONSchema: map[string]any{
				"name":   "Verifier",
				"schema": map[string]any{"type": "object"},
			},
		},
		LiteLLMParams: map[string]any{"api_key": "k"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !hasField(t, gw.lastReq.Body, "response_format") {
		t.Fatal("response_format must pass through to openai; rewrite should only fire for bedrock+anthropic")
	}
	if hasField(t, gw.lastReq.Body, "tools") {
		t.Fatal("openai path must not synthesize tools from response_format")
	}
}

// TestExecute_StructuredOutput_BedrockNonAnthropicLeavesResponseFormatIntact
// pins that other bedrock model families (Nova, Llama, Mistral) keep
// the response_format pass-through — bifrost's bedrock provider routes
// those through its generic response_format → bf_so_<name> tool path
// which is well-supported.
func TestExecute_StructuredOutput_BedrockNonAnthropicLeavesResponseFormatIntact(t *testing.T) {
	gw := &fakeGateway{respStatus: 200, respBody: successResponse(`ok`)}
	exec := New(gw)

	_, err := exec.Execute(context.Background(), app.LLMRequest{
		Model: "bedrock/amazon.nova-pro-v1:0",
		ResponseFormat: &app.ResponseFormat{
			Type: "json_schema",
			JSONSchema: map[string]any{
				"name":   "Verifier",
				"schema": map[string]any{"type": "object"},
			},
		},
		LiteLLMParams: map[string]any{
			"aws_access_key_id":     "AKIA...",
			"aws_secret_access_key": "secret",
			"aws_region_name":       "us-east-1",
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !hasField(t, gw.lastReq.Body, "response_format") {
		t.Fatal("non-anthropic bedrock must pass response_format through")
	}
	if hasField(t, gw.lastReq.Body, "tools") {
		t.Fatal("non-anthropic bedrock path must not synthesize tools")
	}
}

// TestExecute_StructuredOutput_BedrockAnthropicMalformedSchemaFallsBackToResponseFormat
// pins the documented fallback: when response_format is structurally
// valid (type=json_schema, json_schema!=nil) but the `schema` payload
// itself is not an object (e.g. a stringly-typed schema from a buggy
// upstream), the rewrite must NOT silently emit an invalid tool. Pass
// response_format through unchanged so the malformed payload reaches
// the upstream validator with a recognizable shape.
func TestExecute_StructuredOutput_BedrockAnthropicMalformedSchemaFallsBackToResponseFormat(t *testing.T) {
	gw := &fakeGateway{respStatus: 200, respBody: successResponse(`ok`)}
	exec := New(gw)

	_, err := exec.Execute(context.Background(), app.LLMRequest{
		Model: "bedrock/us.anthropic.claude-haiku-4-5-20251001-v1:0",
		ResponseFormat: &app.ResponseFormat{
			Type: "json_schema",
			JSONSchema: map[string]any{
				"name":   "Verifier",
				"schema": "oops, not an object",
			},
		},
		LiteLLMParams: map[string]any{
			"aws_access_key_id":     "AKIA...",
			"aws_secret_access_key": "secret",
			"aws_region_name":       "us-east-1",
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !hasField(t, gw.lastReq.Body, "response_format") {
		t.Fatal("malformed schema must fall back to response_format pass-through, not get silently rewritten into an invalid tool")
	}
	if hasField(t, gw.lastReq.Body, "tools") {
		t.Fatal("malformed schema must NOT synthesize a tools array; fallback path keeps body unchanged")
	}
	if hasField(t, gw.lastReq.Body, "tool_choice") {
		t.Fatal("malformed schema must NOT synthesize tool_choice; fallback path keeps body unchanged")
	}
}

// TestShouldUseToolUseForStructuredOutput pins the provider/model gate.
// Misclassifying here would either break the customer (anthropic missed)
// or regress other providers (openai/gemini hijacked).
func TestShouldUseToolUseForStructuredOutput(t *testing.T) {
	cases := []struct {
		name     string
		provider string
		model    string
		want     bool
	}{
		// Hit: bedrock + anthropic-family (the customer case).
		{"bedrock us. inference profile", "bedrock", "us.anthropic.claude-haiku-4-5-20251001-v1:0", true},
		{"bedrock eu. inference profile", "bedrock", "eu.anthropic.claude-haiku-4-5-20251001-v1:0", true},
		{"bedrock anthropic.claude-sonnet", "bedrock", "anthropic.claude-3-5-sonnet-20240620-v1:0", true},
		{"bedrock claude alias", "bedrock", "claude-opus-4-5-v1:0", true},
		// Miss: direct anthropic (own response_format works natively).
		{"direct anthropic", "anthropic", "claude-3-5-sonnet-20240620", false},
		// Miss: bedrock non-anthropic (bifrost's bf_so_* tool path works).
		{"bedrock nova", "bedrock", "amazon.nova-pro-v1:0", false},
		{"bedrock llama", "bedrock", "meta.llama3-1-70b-instruct-v1:0", false},
		// Miss: openai/gemini/etc.
		{"openai", "openai", "gpt-5-mini", false},
		{"gemini", "gemini", "gemini-2.5-pro", false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := shouldUseToolUseForStructuredOutput(tc.provider, tc.model)
			if got != tc.want {
				t.Errorf("shouldUseToolUseForStructuredOutput(%q, %q) = %v, want %v",
					tc.provider, tc.model, got, tc.want)
			}
		})
	}
}

func TestExecute_RejectsModelWithoutProvider(t *testing.T) {
	gw := &fakeGateway{}
	exec := New(gw)
	_, err := exec.Execute(context.Background(), app.LLMRequest{
		Model:         "gpt-5-mini",
		LiteLLMParams: map[string]any{"api_key": "k"},
	})
	if err == nil {
		t.Fatalf("expected error for model without provider prefix")
	}
}

// --------------------------------------------------------------------------
// helpers
// --------------------------------------------------------------------------

func bodyField(t *testing.T, body []byte, key string) string {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(body, &m); err != nil {
		t.Fatalf("decode body: %v", err)
	}
	s, _ := m[key].(string)
	return s
}

func hasField(t *testing.T, body []byte, key string) bool {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(body, &m); err != nil {
		t.Fatalf("decode body: %v", err)
	}
	_, present := m[key]
	return present
}

func bodyFloat(t *testing.T, body []byte, key string) float64 {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(body, &m); err != nil {
		t.Fatalf("decode body: %v", err)
	}
	switch v := m[key].(type) {
	case float64:
		return v
	case int:
		return float64(v)
	default:
		t.Fatalf("expected numeric %s, got %T (%v)", key, v, v)
		return 0
	}
}

func bodyBool(t *testing.T, body []byte, key string) bool {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(body, &m); err != nil {
		t.Fatalf("decode body: %v", err)
	}
	b, _ := m[key].(bool)
	return b
}

// TestExecute_PreservesReasoningContentInResponseMessage pins the
// parity claim from langwatch_nlp commit 16f1d4a80 ("add reasoning
// tokens and effort support for LLM models"). Reasoning models
// (DeepSeek's `reasoning_content`, OpenAI's o1/o3/gpt-5 surfaced via
// gateway, plus Anthropic thinking blocks) return the model's
// internal reasoning trace alongside the final answer. The Python
// SDK fix preserved both reasoning_tokens (count) AND reasoning_content
// (text) on the SDK message. Go was already capturing
// usage.reasoning_tokens but dropping the message-level
// reasoning_content. This test pins both halves end-to-end.
func TestExecute_PreservesReasoningContentInResponseMessage(t *testing.T) {
	body := []byte(`{
		"id":"chatcmpl-r",
		"choices":[{
			"index":0,
			"message":{
				"role":"assistant",
				"content":"the answer is 42",
				"reasoning_content":"step 1: thought about it. step 2: arrived at 42."
			},
			"finish_reason":"stop"
		}],
		"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15,"reasoning_tokens":7}
	}`)
	gw := &fakeGateway{respStatus: 200, respBody: body}
	exec := New(gw)

	resp, err := exec.Execute(context.Background(), app.LLMRequest{
		Model:         "openai/gpt-5",
		Messages:      []app.ChatMessage{{Role: "user", Content: "what is the meaning of life?"}},
		LiteLLMParams: map[string]any{"api_key": "sk-test"},
	})
	if err != nil {
		t.Fatalf("Execute: %v", err)
	}
	// Final answer survives in Content (already covered by happy-path
	// tests, asserted here as a sanity sibling).
	if resp.Content != "the answer is 42" {
		t.Errorf("expected content 'the answer is 42', got %q", resp.Content)
	}
	// Reasoning trace survives on the message — the bug was that this
	// field was dropped by the response parser. Without this test, a
	// future re-parse of message.* could silently regress and the
	// trace UI would lose the reasoning column.
	if len(resp.Messages) != 1 {
		t.Fatalf("expected 1 message, got %d", len(resp.Messages))
	}
	if got := resp.Messages[0].ReasoningContent; got != "step 1: thought about it. step 2: arrived at 42." {
		t.Errorf("reasoning_content was dropped or corrupted by the parser: got %q", got)
	}
	// Token count parity (already covered, but cheap to re-pin
	// alongside since both halves of 16f1d4a80 are load-bearing).
	if resp.Usage.ReasoningTokens != 7 {
		t.Errorf("expected reasoning_tokens=7, got %d", resp.Usage.ReasoningTokens)
	}
}

// TestExecute_AbsentReasoningContentLeavesFieldEmpty pins the
// non-regression case: when the model returns no reasoning_content
// (the common case for non-reasoning models), the field must be empty
// rather than carrying a stale or default value.
func TestExecute_AbsentReasoningContentLeavesFieldEmpty(t *testing.T) {
	gw := &fakeGateway{respStatus: 200, respBody: successResponse("plain answer")}
	exec := New(gw)
	resp, err := exec.Execute(context.Background(), app.LLMRequest{
		Model:         "openai/gpt-5-mini",
		Messages:      []app.ChatMessage{{Role: "user", Content: "hi"}},
		LiteLLMParams: map[string]any{"api_key": "sk-test"},
	})
	if err != nil {
		t.Fatalf("Execute: %v", err)
	}
	if resp.Messages[0].ReasoningContent != "" {
		t.Errorf("non-reasoning response leaked reasoning_content: %q", resp.Messages[0].ReasoningContent)
	}
}

// TestGatewayHTTPError_SurfacesProviderMessage pins the upstream-error
// pass-through Studio's Trace Details drawer renders. Pre-fix
// `Error()` returned just "gateway returned non-2xx status %d" — the
// 429 from "rchaves out of OpenAI credits" landed in the trace as a
// bare status code with no signal about cause. Now the OpenAI message
// passes through verbatim ("You exceeded your current quota...") so
// the user can act on it without opening the gateway logs.
func TestGatewayHTTPError_SurfacesProviderMessage(t *testing.T) {
	body := []byte(`{"error":{"message":"You exceeded your current quota, please check your plan and billing details. For more information on this error, read the docs: https://platform.openai.com/docs/guides/error-codes/api-errors.","type":"insufficient_quota","code":"insufficient_quota"}}`)
	err := &GatewayHTTPError{StatusCode: 429, Body: body}
	got := err.Error()
	want := "You exceeded your current quota, please check your plan and billing details. For more information on this error, read the docs: https://platform.openai.com/docs/guides/error-codes/api-errors."
	if got != want {
		t.Errorf("Error() = %q, want %q", got, want)
	}
	// Implements error
	var asErr error = err
	if asErr.Error() != want {
		t.Errorf("error interface mismatch: %q", asErr.Error())
	}
}

// @scenario "A provider rejection names the provider in the user-facing message"
// The body is the exact rejection OpenAI's edge intermittently returns
// for ordinary-sized requests; surfaced bare it reads as a LangWatch
// infrastructure failure (customer report, 2026-06-12).
func TestGatewayHTTPError_PrefixesProviderName(t *testing.T) {
	body := []byte(`{"error":{"message":"Request headers are too large.","type":"invalid_request_error"}}`)
	err := &GatewayHTTPError{StatusCode: 400, Body: body, Provider: "openai"}
	want := "openai: Request headers are too large."
	if got := err.Error(); got != want {
		t.Errorf("Error() = %q, want %q", got, want)
	}
	// Without a provider the message stays a bare verbatim passthrough —
	// callers that cannot attribute must not invent an attribution.
	bare := &GatewayHTTPError{StatusCode: 400, Body: body}
	if got := bare.Error(); got != "Request headers are too large." {
		t.Errorf("unattributed Error() = %q", got)
	}
}

// TestGatewayHTTPError_HandlesAlternativeShapes covers the wire shapes
// real gateways ship beyond the canonical OpenAI envelope:
//   - top-level `message` (some LiteLLM passthroughs)
//   - non-JSON body (raw 5xx HTML, future passthrough endpoints)
//   - empty body (504 from a misbehaving LB)
//   - an aggregator envelope carrying the upstream's own response
//
// In each case the helper must either pull the message out OR fall
// back to the status-code-only string — never panic on bad input.
//
// @scenario "A relayed rejection names the upstream and its reason, never its response"
func TestGatewayHTTPError_HandlesAlternativeShapes(t *testing.T) {
	cases := []struct {
		name string
		body []byte
		code int
		want string
	}{
		{
			name: "top_level_message",
			body: []byte(`{"message":"Rate limit reached for gpt-5-mini"}`),
			code: 429,
			want: "Rate limit reached for gpt-5-mini",
		},
		{
			name: "raw_html_body_falls_back_to_status",
			body: []byte(`<html><body>502 Bad Gateway</body></html>`),
			code: 502,
			want: "gateway returned non-2xx status 502",
		},
		{
			name: "empty_body_falls_back_to_status",
			body: nil,
			code: 504,
			want: "gateway returned non-2xx status 504",
		},
		{
			name: "unrelated_json_falls_back_to_status",
			body: []byte(`{"foo":"bar"}`),
			code: 400,
			want: "gateway returned non-2xx status 400",
		},
		{
			// OpenRouter wraps upstream failures in a generic message and
			// files the upstream's own error response under
			// error.metadata.raw. Without its message "Provider returned
			// error" says nothing actionable.
			name: "aggregator_metadata_raw_message_appended",
			body: []byte(`{"error":{"message":"Provider returned error","code":502,"metadata":{"raw":"{\"error\":{\"message\":\"maximum output tokens exceeded\"}}","provider_name":"Stealth"}}}`),
			code: 502,
			want: "Provider returned error (Stealth: maximum output tokens exceeded)",
		},
		{
			name: "aggregator_metadata_raw_message_without_provider_name",
			body: []byte(`{"error":{"message":"Provider returned error","code":502,"metadata":{"raw":"{\"message\":\"upstream timeout\"}"}}}`),
			code: 502,
			want: "Provider returned error (upstream timeout)",
		},
		{
			// `raw` is the upstream's whole error RESPONSE, so anything
			// that is not a JSON document naming a message is dropped: an
			// HTML page or a plain body can echo request content or a
			// credential back, and truncating it would redact nothing.
			// The provider name still says which upstream failed.
			name: "aggregator_metadata_raw_html_body_is_dropped",
			body: []byte(`{"error":{"message":"Provider returned error","metadata":{"raw":"<html><body>502 Bad Gateway</body></html>","provider_name":"Stealth"}}}`),
			code: 502,
			want: "Provider returned error (Stealth)",
		},
		{
			// A JSON response that names no message is dropped for the
			// same reason: its other fields are not a message.
			name: "aggregator_metadata_raw_without_a_message_field_is_dropped",
			body: []byte(`{"error":{"message":"Provider returned error","metadata":{"raw":"{\"request_id\":\"abc\",\"prompt\":\"the customer's prompt\"}","provider_name":"Stealth"}}}`),
			code: 502,
			want: "Provider returned error (Stealth)",
		},
		{
			// The upstream's message field has no line contract of its
			// own. The surfaced message is one line in an SSE frame and a
			// trace attribute, so a fragment must not add lines.
			name: "aggregator_metadata_raw_message_is_flattened_to_one_line",
			body: []byte(`{"error":{"message":"Provider returned error","metadata":{"raw":"{\"message\":\"  first line\\n\\tsecond line  \"}","provider_name":"Relay\nName"}}}`),
			code: 502,
			want: "Provider returned error (Relay Name: first line second line)",
		},
		{
			name: "openai_invalid_api_key",
			body: []byte(`{"error":{"message":"Incorrect API key provided: sk-***. You can find your API key at https://platform.openai.com/account/api-keys.","type":"invalid_request_error","param":null,"code":"invalid_api_key"}}`),
			code: 401,
			want: "Incorrect API key provided: sk-***. You can find your API key at https://platform.openai.com/account/api-keys.",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := &GatewayHTTPError{StatusCode: tc.code, Body: tc.body}
			got := err.Error()
			if got != tc.want {
				t.Errorf("Error() = %q, want %q", got, tc.want)
			}
		})
	}
}

// TestGatewayHTTPError_BoundsAggregatorRawDetail pins the size ceiling on
// the appended aggregator detail.
//
// Only the upstream's message field is taken out of `error.metadata.raw`,
// but a message field has no length contract either. That string ends up
// in an SSE error frame and a trace attribute, so it is bounded before it
// is appended. The full body is still on GatewayHTTPError.Body for
// server-side reading.
func TestGatewayHTTPError_BoundsAggregatorRawDetail(t *testing.T) {
	raw := strings.Repeat("x", 5_000)
	body := []byte(
		`{"error":{"message":"Provider returned error","metadata":{"raw":"{\"message\":\"` + raw + `\"}"}}}`,
	)

	got := (&GatewayHTTPError{StatusCode: 502, Body: body}).Error()

	want := "Provider returned error (" + strings.Repeat("x", maxAggregatorRawRunes) + "...)"
	if got != want {
		t.Errorf("Error() = %q (len %d), want the detail bounded to %d runes", got, len(got), maxAggregatorRawRunes)
	}
}

// TestGatewayHTTPError_BoundsAggregatorProviderName keeps a vendor label
// from standing in for the detail: `provider_name` comes off the same
// untrusted envelope as `raw`, so it carries its own ceiling.
func TestGatewayHTTPError_BoundsAggregatorProviderName(t *testing.T) {
	name := strings.Repeat("n", 300)
	body := []byte(
		`{"error":{"message":"Provider returned error","metadata":{"raw":"{\"message\":\"upstream timeout\"}","provider_name":"` +
			name + `"}}}`,
	)

	got := (&GatewayHTTPError{StatusCode: 502, Body: body}).Error()

	want := "Provider returned error (" +
		strings.Repeat("n", maxAggregatorProviderNameRunes) +
		"...: upstream timeout)"
	if got != want {
		t.Errorf("Error() = %q, want the provider name bounded to %d runes", got, maxAggregatorProviderNameRunes)
	}
}

// TestExecute_PropagatesProviderMessageOnNon2xx is the integration
// pin: a gateway response with a 429 + OpenAI insufficient-quota body
// must surface the human-readable message to the engine, which the
// engine wraps in NodeError.Message → SSE → Studio drawer. Pre-fix
// "rchaves out of OpenAI credits" rendered as "gateway returned
// non-2xx status 429" with no signal about cause; post-fix the user
// sees OpenAI's actionable text.
func TestExecute_PropagatesProviderMessageOnNon2xx(t *testing.T) {
	body := []byte(`{"error":{"message":"You exceeded your current quota","type":"insufficient_quota"}}`)
	gw := &fakeGateway{respStatus: 429, respBody: body}
	exec := New(gw)
	_, err := exec.Execute(context.Background(), app.LLMRequest{
		Model:         "openai/gpt-5-mini",
		Messages:      []app.ChatMessage{{Role: "user", Content: "hi"}},
		LiteLLMParams: map[string]any{"api_key": "sk-test"},
	})
	if err == nil {
		t.Fatal("expected error from 429 response")
	}
	var httpErr *GatewayHTTPError
	if !errors.As(err, &httpErr) {
		t.Fatalf("error chain missing GatewayHTTPError: %v", err)
	}
	if !strings.Contains(err.Error(), "You exceeded your current quota") {
		t.Errorf("error message missing provider message: %q", err.Error())
	}
	if strings.Contains(err.Error(), "non-2xx status 429") {
		t.Errorf("error message still wraps with 'non-2xx status' when provider message is present: %q", err.Error())
	}
}

// @scenario "The runner reads cache-read and cache-write counts from every gateway usage shape"
func TestParseChatCompletionResponse_CachedTokens(t *testing.T) {
	tests := []struct {
		name      string
		usage     string
		wantRead  int
		wantWrite int
	}{
		{"gateway read and write", `{"prompt_tokens":10000,"completion_tokens":5,"total_tokens":10005,"prompt_tokens_details":{"cached_read_tokens":9000,"cached_write_tokens":500,"cached_tokens":9000,"cache_write_tokens":500}}`, 9000, 500},
		{"openai cached and written tokens", `{"prompt_tokens":10000,"completion_tokens":5,"total_tokens":10005,"prompt_tokens_details":{"cached_tokens":4000,"cache_write_tokens":5000}}`, 4000, 5000},
		{"openai cached_tokens only", `{"prompt_tokens":10000,"completion_tokens":5,"total_tokens":10005,"prompt_tokens_details":{"cached_tokens":9000}}`, 9000, 0},
		{"anthropic top-level counts", `{"prompt_tokens":10000,"completion_tokens":5,"total_tokens":10005,"cache_read_input_tokens":7000,"cache_creation_input_tokens":300}`, 7000, 300},
		{"no cache", `{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}`, 0, 0},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			body := []byte(`{"choices":[{"message":{"role":"assistant","content":"ok"},"finish_reason":"stop"}],"usage":` + tc.usage + `}`)
			resp, err := parseChatCompletionResponse(body, 1)
			if err != nil {
				t.Fatalf("parse: %v", err)
			}
			if resp.Usage.CacheReadInputTokens != tc.wantRead || resp.Usage.CacheCreationInputTokens != tc.wantWrite {
				t.Errorf("cache read/write = %d/%d, want %d/%d", resp.Usage.CacheReadInputTokens, resp.Usage.CacheCreationInputTokens, tc.wantRead, tc.wantWrite)
			}
			if resp.Usage.PromptTokens == 0 {
				t.Errorf("prompt tokens must stay the gateway's inclusive count")
			}
		})
	}
}
