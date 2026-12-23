package providers

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"testing"

	bfproviderutils "github.com/maximhq/bifrost/core/providers/utils"
	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"
	"go.uber.org/zap"
	"go.uber.org/zap/zapcore"
	"go.uber.org/zap/zaptest/observer"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Regression: Bifrost's providers/utils EnrichError stores raw provider
// response bytes as json.RawMessage. json.RawMessage is `type RawMessage []byte`
// but Go's type switch does NOT match []byte for RawMessage — they are
// distinct named types. An explicit case is required, otherwise the raw
// bytes fall through to sonic.Marshal which double-encodes or fails,
// and codex / opencode 504s mask the upstream OpenAI error shape.
func TestExtractRawResponseBytes_RawMessage(t *testing.T) {
	jsonBytes := []byte(`{"error":{"message":"oops","code":"rate_limit"}}`)
	raw := json.RawMessage(jsonBytes)

	got, ok := extractRawResponseBytes(raw)
	if !ok {
		t.Fatalf("extractRawResponseBytes returned ok=false for non-empty json.RawMessage")
	}
	if !bytes.Equal(got, jsonBytes) {
		t.Fatalf("byte mismatch: got %q, want %q", got, jsonBytes)
	}
}

func TestExtractRawResponseBytes_EmptyRawMessage(t *testing.T) {
	raw := json.RawMessage(nil)
	if _, ok := extractRawResponseBytes(raw); ok {
		t.Fatalf("empty json.RawMessage should return ok=false")
	}
}

func TestRawResponseFromBifrostError_UnmarshalFailure(t *testing.T) {
	status := 502
	berr := &bfschemas.BifrostError{
		StatusCode: &status,
		Error: &bfschemas.ErrorField{
			Message: "failed to unmarshal response from provider API",
		},
		ExtraFields: bfschemas.BifrostErrorExtraFields{
			// Shape populated by providerUtils.EnrichError on raw-forward paths
			// when BifrostContextKeySendBackRawResponse=true.
			RawResponse: json.RawMessage(`{"id":"resp_abc","object":"response"}`),
		},
	}

	raw, ok := rawResponseFromBifrostError(berr, domain.RequestTypeResponses)
	if !ok {
		t.Fatalf("rawResponseFromBifrostError returned ok=false despite populated RawResponse")
	}
	if raw.status != status {
		t.Fatalf("status mismatch: got %d, want %d", raw.status, status)
	}
	if string(raw.body) != `{"id":"resp_abc","object":"response"}` {
		t.Fatalf("body mismatch: got %q", raw.body)
	}
}

// TestEnsureStreamIncludeUsage covers the stream_options.include_usage
// auto-injection path (spec: streaming.feature → "Streaming usage capture").
// OpenAI streams only emit a final usage chunk when the request body
// carries this flag, so without it the gateway sees tokens=0 and the
// trace's cost-enrichment has nothing to fold.
func TestEnsureStreamIncludeUsage(t *testing.T) {
	cases := []struct {
		name        string
		in          string
		wantInclude bool // true = body must have stream_options.include_usage=true
		wantChanged bool // true = body bytes must differ from input
		assertExtra func(t *testing.T, out []byte)
	}{
		{
			name:        "stream true, no stream_options → injected",
			in:          `{"model":"gpt-5-mini","stream":true,"messages":[{"role":"user","content":"hi"}]}`,
			wantInclude: true,
			wantChanged: true,
		},
		{
			name:        "stream true, caller include_usage=true → unchanged",
			in:          `{"model":"gpt-5-mini","stream":true,"stream_options":{"include_usage":true},"messages":[{"role":"user","content":"hi"}]}`,
			wantInclude: true,
			wantChanged: false,
		},
		{
			name:        "stream true, caller include_usage=false → left alone",
			in:          `{"model":"gpt-5-mini","stream":true,"stream_options":{"include_usage":false},"messages":[{"role":"user","content":"hi"}]}`,
			wantInclude: false,
			wantChanged: false,
			assertExtra: func(t *testing.T, out []byte) {
				t.Helper()
				if gjson.GetBytes(out, "stream_options.include_usage").Bool() {
					t.Fatalf("caller opted OUT of usage; gateway must not overwrite")
				}
			},
		},
		{
			name:        "stream false → not mutated",
			in:          `{"model":"gpt-5-mini","stream":false,"messages":[{"role":"user","content":"hi"}]}`,
			wantInclude: false,
			wantChanged: false,
			assertExtra: func(t *testing.T, out []byte) {
				t.Helper()
				if gjson.GetBytes(out, "stream_options").Exists() {
					t.Fatalf("stream=false must not grow a stream_options field")
				}
			},
		},
		{
			name:        "stream absent → not mutated",
			in:          `{"model":"gpt-5-mini","messages":[{"role":"user","content":"hi"}]}`,
			wantInclude: false,
			wantChanged: false,
			assertExtra: func(t *testing.T, out []byte) {
				t.Helper()
				if gjson.GetBytes(out, "stream_options").Exists() {
					t.Fatalf("no stream flag must not grow a stream_options field")
				}
			},
		},
		{
			name:        "empty body → returned as-is",
			in:          ``,
			wantInclude: false,
			wantChanged: false,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			in := []byte(tc.in)
			out := ensureStreamIncludeUsage(in)

			if tc.wantChanged && bytes.Equal(out, in) {
				t.Fatalf("expected body to be rewritten, but bytes are identical:\n%s", string(out))
			}
			if !tc.wantChanged && !bytes.Equal(out, in) {
				t.Fatalf("expected body to be unchanged, got:\nin=%s\nout=%s", string(in), string(out))
			}
			if tc.wantInclude && !gjson.GetBytes(out, "stream_options.include_usage").Bool() {
				t.Fatalf("expected stream_options.include_usage=true on output:\n%s", string(out))
			}
			if tc.assertExtra != nil {
				tc.assertExtra(t, out)
			}
		})
	}
}

// TestEnsureStreamIncludeUsage_PreservesMessages guards the
// "byte-equivalent except for the injected key" contract on the BDD spec.
// The injection must NOT re-order messages, drop other keys, or change
// number formatting on existing fields — those would invalidate OpenAI's
// prompt-prefix auto-cache between two otherwise-identical calls.
func TestEnsureStreamIncludeUsage_PreservesMessages(t *testing.T) {
	in := []byte(`{"model":"gpt-5-mini","stream":true,"temperature":0.7,"messages":[{"role":"system","content":"be concise"},{"role":"user","content":"hi"}],"max_completion_tokens":16}`)
	out := ensureStreamIncludeUsage(in)

	// Everything except the injected key should round-trip.
	for _, path := range []string{
		"model",
		"stream",
		"temperature",
		"messages",
		"max_completion_tokens",
	} {
		gotIn := gjson.GetBytes(in, path).Raw
		gotOut := gjson.GetBytes(out, path).Raw
		if gotIn != gotOut {
			t.Fatalf("field %q mutated: in=%q out=%q", path, gotIn, gotOut)
		}
	}

	if !gjson.GetBytes(out, "stream_options.include_usage").Bool() {
		t.Fatalf("expected stream_options.include_usage=true on output")
	}
}

func intPtr(i int) *int { return &i }

// A terminal upstream status (4xx) must surface as a *domain.UpstreamError
// carrying the provider's real status + native body verbatim, so the HTTP
// layer forwards it instead of masking it as a retryable 502. Regression for
// the credit-depleted-key retry storm: Anthropic returns 400 "credit balance
// too low", the streaming path classified it 502, and claude-code retried 10x.
func TestErrFromBifrost_TerminalStatusForwardsVerbatim(t *testing.T) {
	rawBody := []byte(`{"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low"}}`)
	berr := &bfschemas.BifrostError{
		StatusCode: intPtr(400),
		Error:      &bfschemas.ErrorField{Message: "Your credit balance is too low"},
		ExtraFields: bfschemas.BifrostErrorExtraFields{
			RawResponse: json.RawMessage(rawBody),
		},
	}

	// Upstream sends its terminal signal + a noise header; only the
	// retry-signaling headers should ride through, with canonical casing.
	respHeaders := map[string]string{
		"x-should-retry": "false",
		"retry-after":    "30",
		"content-length": "97",
	}

	err := errFromBifrost(context.Background(), berr, respHeaders)
	ue, ok := err.(*domain.UpstreamError)
	if !ok {
		t.Fatalf("expected *domain.UpstreamError, got %T", err)
	}
	if ue.StatusCode != http.StatusBadRequest {
		t.Fatalf("status: want 400, got %d", ue.StatusCode)
	}
	if !bytes.Equal(ue.Body, rawBody) {
		t.Fatalf("body not forwarded verbatim:\n want %s\n got  %s", rawBody, ue.Body)
	}
	if ue.Headers["x-should-retry"] != "false" {
		t.Fatalf("x-should-retry not forwarded: %v", ue.Headers)
	}
	if ue.Headers["Retry-After"] != "30" {
		t.Fatalf("Retry-After not forwarded (canonical key): %v", ue.Headers)
	}
	if _, ok := ue.Headers["content-length"]; ok {
		t.Fatalf("non-retry header content-length must be dropped: %v", ue.Headers)
	}
}

// When Bifrost did not capture the provider's raw body, the upstream status is
// still preserved on the UpstreamError (the HTTP layer then emits a minimal
// envelope carrying that status + message) — never collapsed to 502.
func TestErrFromBifrost_StatusWithoutRawBody(t *testing.T) {
	berr := &bfschemas.BifrostError{
		StatusCode: intPtr(402),
		Error:      &bfschemas.ErrorField{Message: "payment required"},
	}
	err := errFromBifrost(context.Background(), berr, nil)
	ue, ok := err.(*domain.UpstreamError)
	if !ok {
		t.Fatalf("expected *domain.UpstreamError, got %T", err)
	}
	if ue.StatusCode != http.StatusPaymentRequired {
		t.Fatalf("status: want 402, got %d", ue.StatusCode)
	}
	if len(ue.Body) != 0 {
		t.Fatalf("expected empty body, got %s", ue.Body)
	}
}

// A zero status means no upstream HTTP response, so there is nothing to
// forward and the error is classified instead. It does NOT mean "timeout":
// Bifrost stamps a genuine timeout with 504 and request_timed_out, and a
// transport failure with its own network-error message. Reading a zero status
// as a timeout is what put every credential and configuration failure on a
// retryable 504 (see bifrost_error.go).
func TestErrFromBifrost_NoStatusFallsBackToClassify(t *testing.T) {
	berr := &bfschemas.BifrostError{
		IsBifrostError: false,
		Error:          &bfschemas.ErrorField{Message: bfNetworkErrorMessage + " (dial tcp: connection refused)"},
	}
	err := errFromBifrost(context.Background(), berr, nil)
	if _, ok := err.(*domain.UpstreamError); ok {
		t.Fatalf("transport failure must not become an UpstreamError")
	}
	if !herr.IsCode(err, domain.ErrProviderConnectionFailed) {
		t.Fatalf("expected provider_connection_failed, got %v", err)
	}
}

// A stream that never connected carries a 502 of Bifrost's own making.
func TestErrFromBifrost_StreamThatNeverConnected(t *testing.T) {
	berr := bfproviderutils.NewBifrostUpstreamConnectionError(bfschemas.ErrProviderDoRequest, errors.New("dial tcp: connection refused"))
	require.Equal(t, http.StatusBadGateway, *berr.StatusCode)

	err := errFromBifrost(context.Background(), berr, nil)

	assert.True(t, herr.IsCode(err, domain.ErrProviderConnectionFailed), "got %v", err)
}

// A stream that breaks off after the model ran still reports what it used.
func TestStreamError_KeepsBilledUsage(t *testing.T) {
	it := &bifrostStreamIterator{}
	more := it.take(&bfschemas.BifrostStreamChunk{BifrostError: &bfschemas.BifrostError{
		Error:       &bfschemas.ErrorField{Message: "timed out"},
		ExtraFields: bfschemas.BifrostErrorExtraFields{BilledUsage: &bfschemas.BifrostLLMUsage{PromptTokens: 30, CompletionTokens: 4, TotalTokens: 34}},
	}})

	assert.False(t, more)
	assert.Equal(t, domain.Usage{PromptTokens: 30, CompletionTokens: 4, TotalTokens: 34}, it.Usage())
}

// Bifrost sums cache reads/writes into PromptTokens; the cache breakdown lives
// on PromptTokensDetails. extractUsage must carry it onto domain.Usage so the
// span can report the fresh input separately and the cost can price each
// bucket once (the cached-follow-up mis-cost bug).
func TestExtractUsage_CacheTokens(t *testing.T) {
	resp := &bfschemas.BifrostChatResponse{
		Usage: &bfschemas.BifrostLLMUsage{
			PromptTokens:     37651,
			CompletionTokens: 12,
			TotalTokens:      37663,
			PromptTokensDetails: &bfschemas.ChatPromptTokensDetails{
				CachedReadTokens:  37127,
				CachedWriteTokens: 14,
			},
		},
	}
	u := extractUsage(resp)
	if u.CacheReadTokens != 37127 {
		t.Fatalf("CacheReadTokens: want 37127, got %d", u.CacheReadTokens)
	}
	if u.CacheCreationTokens != 14 {
		t.Fatalf("CacheCreationTokens: want 14, got %d", u.CacheCreationTokens)
	}
	if u.PromptTokens != 37651 {
		t.Fatalf("PromptTokens must stay the provider total (incl cache): got %d", u.PromptTokens)
	}
}

// No PromptTokensDetails block (provider/request without caching) -> cache
// counts stay zero, never negative or panicking on the nil pointer.
func TestExtractUsage_NoCacheDetails(t *testing.T) {
	resp := &bfschemas.BifrostChatResponse{
		Usage: &bfschemas.BifrostLLMUsage{PromptTokens: 510, CompletionTokens: 12, TotalTokens: 522},
	}
	u := extractUsage(resp)
	if u.CacheReadTokens != 0 || u.CacheCreationTokens != 0 {
		t.Fatalf("expected zero cache tokens, got read=%d write=%d", u.CacheReadTokens, u.CacheCreationTokens)
	}
}

// The Responses API carries the same breakdown under InputTokensDetails.
func TestExtractResponsesUsage_CacheTokens(t *testing.T) {
	resp := &bfschemas.BifrostResponsesResponse{
		Usage: &bfschemas.ResponsesResponseUsage{
			InputTokens:  37651,
			OutputTokens: 12,
			TotalTokens:  37663,
			InputTokensDetails: &bfschemas.ResponsesResponseInputTokens{
				CachedReadTokens:  37127,
				CachedWriteTokens: 14,
			},
		},
	}
	u := extractResponsesUsage(resp)
	if u.CacheReadTokens != 37127 || u.CacheCreationTokens != 14 {
		t.Fatalf("cache tokens: want read=37127 write=14, got read=%d write=%d", u.CacheReadTokens, u.CacheCreationTokens)
	}
}

// Gemini folds cachedContentTokenCount into promptTokenCount; the passthrough
// usage parser must surface it as CacheReadTokens so the Gemini span splits
// out the fresh input too.
func TestParseGeminiPassthroughUsage_CacheRead(t *testing.T) {
	body := []byte(`data: {"candidates":[],"usageMetadata":{"promptTokenCount":37651,"candidatesTokenCount":12,"totalTokenCount":37663,"cachedContentTokenCount":37127}}`)
	u, ok := parseGeminiPassthroughUsage(body)
	if !ok {
		t.Fatalf("expected usageMetadata to parse")
	}
	if u.CacheReadTokens != 37127 {
		t.Fatalf("CacheReadTokens: want 37127, got %d", u.CacheReadTokens)
	}
	if u.PromptTokens != 37651 {
		t.Fatalf("PromptTokens: want 37651, got %d", u.PromptTokens)
	}
}

// Gemini reports thinking tokens outside candidatesTokenCount and bills them
// at the output rate. Reading candidatesTokenCount alone billed a 47-token
// answer for a 243-token turn and reported no reasoning at all.
func TestParseGeminiPassthroughUsage_ThinkingTokens(t *testing.T) {
	body := []byte(`{"candidates":[],"usageMetadata":{"promptTokenCount":25,` +
		`"candidatesTokenCount":47,"thoughtsTokenCount":196,"totalTokenCount":268}}`)
	u, ok := parseGeminiPassthroughUsage(body)
	if !ok {
		t.Fatalf("expected usageMetadata to parse")
	}
	if u.ReasoningTokens != 196 {
		t.Fatalf("ReasoningTokens: want 196, got %d", u.ReasoningTokens)
	}
	if u.CompletionTokens != 243 {
		t.Fatalf("CompletionTokens: want 243 (47 visible + 196 thinking), got %d", u.CompletionTokens)
	}
	if u.PromptTokens+u.CompletionTokens != u.TotalTokens {
		t.Fatalf("totals disagree: %d + %d != %d", u.PromptTokens, u.CompletionTokens, u.TotalTokens)
	}
}

// A model that did not think reports no thoughtsTokenCount, and the
// completion total stays exactly what the provider said.
func TestParseGeminiPassthroughUsage_NoThinking(t *testing.T) {
	body := []byte(`{"usageMetadata":{"promptTokenCount":10,"candidatesTokenCount":4,"totalTokenCount":14}}`)
	u, ok := parseGeminiPassthroughUsage(body)
	if !ok {
		t.Fatalf("expected usageMetadata to parse")
	}
	if u.ReasoningTokens != 0 {
		t.Fatalf("ReasoningTokens: want 0, got %d", u.ReasoningTokens)
	}
	if u.CompletionTokens != 4 {
		t.Fatalf("CompletionTokens: want 4, got %d", u.CompletionTokens)
	}
}

// Regression: opencode (Vercel AI SDK Anthropic provider) Zod-rejected
// the OpenAI-shape `delta.choices` chunks Bifrost's ChatCompletionStream
// emitted for /v1/messages with `No matching discriminator on 'type'`,
// because Anthropic's wire protocol uses content_block_delta /
// message_start / message_delta / message_stop event shapes. Fix routes
// /v1/messages streaming through PassthroughStream so the provider's
// native SSE frames reach the client unchanged; usage telemetry is
// extracted via parseAnthropicPassthroughUsage from those raw bytes.
func TestParseAnthropicPassthroughUsage_MessageStartCarriesPromptAndCacheTokens(t *testing.T) {
	body := []byte("event: message_start\n" +
		`data: {"type":"message_start","message":{"id":"msg_x","type":"message",` +
		`"role":"assistant","content":[],"model":"claude-haiku-4-5","stop_reason":null,` +
		`"usage":{"input_tokens":462,"cache_creation_input_tokens":34434,` +
		`"cache_read_input_tokens":23759,"output_tokens":1}}}` + "\n\n")
	u, ok := parseAnthropicPassthroughUsage(body)
	if !ok {
		t.Fatalf("expected message_start usage to parse")
	}
	if u.PromptTokens != 462 {
		t.Fatalf("PromptTokens: want 462, got %d", u.PromptTokens)
	}
	// Cache tokens kept distinct — a silent swap would inflate billed
	// input by ~12× since cache_creation costs ~1.25× input and
	// cache_read costs ~0.1× input. Same regression guard sergey
	// codified at the receiver-side fold extractor in 81012a19e.
	if u.CacheCreationTokens != 34434 {
		t.Fatalf("CacheCreationTokens: want 34434, got %d", u.CacheCreationTokens)
	}
	if u.CacheReadTokens != 23759 {
		t.Fatalf("CacheReadTokens: want 23759, got %d", u.CacheReadTokens)
	}
	if u.CacheCreationTokens == u.CacheReadTokens {
		t.Fatalf("cache_creation must stay distinct from cache_read")
	}
}

// Anthropic bills an hour-long cache entry at twice the input rate and a
// five-minute one at 1.25x, and states which is which only in its own
// `usage.cache_creation` breakdown. Reading the flat total alone prices an
// hour-long write about a third under the bill.
func TestParseAnthropicPassthroughUsage_MessageStartCarriesCacheWriteLifetime(t *testing.T) {
	body := []byte("event: message_start\n" +
		`data: {"type":"message_start","message":{"id":"msg_x","type":"message",` +
		`"role":"assistant","content":[],"model":"claude-opus-5","stop_reason":null,` +
		`"usage":{"input_tokens":2,"cache_creation_input_tokens":17854,` +
		`"cache_read_input_tokens":18443,` +
		`"cache_creation":{"ephemeral_5m_input_tokens":0,"ephemeral_1h_input_tokens":17854},` +
		`"output_tokens":1}}}` + "\n\n")
	u, ok := parseAnthropicPassthroughUsage(body)
	if !ok {
		t.Fatalf("expected message_start usage to parse")
	}
	if u.CacheCreationTokens != 17854 {
		t.Fatalf("CacheCreationTokens: want 17854, got %d", u.CacheCreationTokens)
	}
	if u.CacheCreation1hTokens != 17854 {
		t.Fatalf("CacheCreation1hTokens: want 17854, got %d", u.CacheCreation1hTokens)
	}
}

// A request that never asked for the extended TTL gets no breakdown at all,
// and its writes must price short-lived rather than guess.
func TestParseAnthropicPassthroughUsage_NoBreakdownLeavesLifetimeUnknown(t *testing.T) {
	body := []byte("event: message_start\n" +
		`data: {"type":"message_start","message":{"id":"msg_x","type":"message",` +
		`"role":"assistant","content":[],"model":"claude-opus-5","stop_reason":null,` +
		`"usage":{"input_tokens":2,"cache_creation_input_tokens":17854,` +
		`"cache_read_input_tokens":18443,"output_tokens":1}}}` + "\n\n")
	u, ok := parseAnthropicPassthroughUsage(body)
	if !ok {
		t.Fatalf("expected message_start usage to parse")
	}
	if u.CacheCreation1hTokens != 0 {
		t.Fatalf("CacheCreation1hTokens: want 0, got %d", u.CacheCreation1hTokens)
	}
}

// The non-streaming /v1/messages lane returns the provider's body verbatim
// but takes its usage from Bifrost's normalized struct, which has one flat
// cache-write count. The lifetime has to come back off those same bytes.
func TestAnthropicCacheCreation1h_ReadsTheBreakdownOffTheResponseBody(t *testing.T) {
	body := []byte(`{"id":"msg_x","type":"message","role":"assistant","content":[],` +
		`"model":"claude-opus-5","usage":{"input_tokens":2,` +
		`"cache_creation_input_tokens":17854,"cache_read_input_tokens":18443,` +
		`"cache_creation":{"ephemeral_5m_input_tokens":0,"ephemeral_1h_input_tokens":17854},` +
		`"output_tokens":210}}`)
	if got := anthropicCacheCreation1h(body); got != 17854 {
		t.Fatalf("CacheCreation1hTokens: want 17854, got %d", got)
	}
	if got := anthropicCacheCreation1h(nil); got != 0 {
		t.Fatalf("empty body: want 0, got %d", got)
	}
	if got := anthropicCacheCreation1h([]byte(`{"usage":{"input_tokens":2}}`)); got != 0 {
		t.Fatalf("no breakdown: want 0, got %d", got)
	}
}

func TestParseAnthropicPassthroughUsage_MessageDeltaUpdatesCompletionTokens(t *testing.T) {
	body := []byte("event: message_delta\n" +
		`data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},` +
		`"usage":{"output_tokens":42}}` + "\n\n")
	u, ok := parseAnthropicPassthroughUsage(body)
	if !ok {
		t.Fatalf("expected message_delta usage to parse")
	}
	if u.CompletionTokens != 42 {
		t.Fatalf("CompletionTokens: want 42, got %d", u.CompletionTokens)
	}
	// message_delta carries no input-side counters; the iterator's
	// merge logic keeps the last-seen message_start values for those.
	if u.PromptTokens != 0 {
		t.Fatalf("PromptTokens: want 0 (only message_start carries it), got %d", u.PromptTokens)
	}
}

func TestParseAnthropicPassthroughUsage_IgnoresUnrelatedEvents(t *testing.T) {
	body := []byte("event: content_block_delta\n" +
		`data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"PONG"}}` + "\n\n")
	_, ok := parseAnthropicPassthroughUsage(body)
	if ok {
		t.Fatalf("content_block_delta carries no usage; parser must return (Usage{}, false)")
	}
}

// given a Bedrock credential carrying the litellm aws_* key names (the shape
// the gatewayproxy /go/proxy route produces, vs the canonical names the
// dispatcheradapter produces)
// when the credential is mapped to a Bifrost key
// then the AWS credentials land on the BedrockKeyConfig, so the normal
// (non-VPCE) Bedrock path is not left with empty credentials on that route.
func TestCredentialToBifrostKey_BedrockHonorsAWSStyleKeys(t *testing.T) {
	cred := domain.Credential{
		ID:         "c",
		ProviderID: domain.ProviderBedrock,
		Extra: map[string]string{
			"aws_access_key_id":     "AKIA-x",
			"aws_secret_access_key": "secret-x",
			"aws_session_token":     "session-x",
			"aws_region_name":       "us-east-1",
		},
	}
	k := credentialToBifrostKey(cred, bfschemas.Bedrock, nil)
	if k.BedrockKeyConfig == nil {
		t.Fatal("BedrockKeyConfig is nil")
	}
	if k.BedrockKeyConfig.AccessKey.Val != "AKIA-x" {
		t.Errorf("AccessKey = %q, want AKIA-x", k.BedrockKeyConfig.AccessKey.Val)
	}
	if k.BedrockKeyConfig.SecretKey.Val != "secret-x" {
		t.Errorf("SecretKey = %q, want secret-x", k.BedrockKeyConfig.SecretKey.Val)
	}
	if k.BedrockKeyConfig.SessionToken == nil || k.BedrockKeyConfig.SessionToken.Val != "session-x" {
		t.Errorf("SessionToken not honored: %+v", k.BedrockKeyConfig.SessionToken)
	}
	if k.BedrockKeyConfig.Region == nil || k.BedrockKeyConfig.Region.Val != "us-east-1" {
		t.Errorf("Region not honored: %+v", k.BedrockKeyConfig.Region)
	}
}

// mapProvider routes customer-hosted OpenAI-compatible endpoints (provider
// "custom", or "openai" with a base-URL override) through Bifrost's vLLM
// provider, which carries the URL per-key. Without this, base URLs are
// silently dropped and traffic goes to api.openai.com.
//
// Spec: specs/ai-gateway/custom-provider-base-url.feature
func TestMapProvider_CustomAndBaseURLOverrides(t *testing.T) {
	cases := []struct {
		name string
		cred domain.Credential
		want bfschemas.ModelProvider
	}{
		{"custom provider maps to vllm", domain.Credential{ProviderID: domain.ProviderCustom}, bfschemas.VLLM},
		{"openai with base_url maps to vllm", domain.Credential{
			ProviderID: domain.ProviderOpenAI,
			Extra:      map[string]string{"base_url": "http://llm-server:8000/v1"},
		}, bfschemas.VLLM},
		{"openai with litellm-style api_base maps to vllm", domain.Credential{
			ProviderID: domain.ProviderOpenAI,
			Extra:      map[string]string{"api_base": "http://llm-server:8000/v1"},
		}, bfschemas.VLLM},
		{"openai without base_url keeps openai", domain.Credential{ProviderID: domain.ProviderOpenAI}, bfschemas.OpenAI},
		{"anthropic is unaffected", domain.Credential{ProviderID: domain.ProviderAnthropic}, bfschemas.Anthropic},
		{"xai is bifrost-native", domain.Credential{ProviderID: domain.ProviderXAI}, bfschemas.XAI},
		{"groq is bifrost-native", domain.Credential{ProviderID: domain.ProviderGroq}, bfschemas.Groq},
		{"cerebras is bifrost-native", domain.Credential{ProviderID: domain.ProviderCerebras}, bfschemas.Cerebras},
		{"deepseek maps to vllm (openai-compat)", domain.Credential{ProviderID: domain.ProviderDeepSeek}, bfschemas.VLLM},
		{"doubleword maps to vllm (openai-compat)", domain.Credential{ProviderID: domain.ProviderDoubleword}, bfschemas.VLLM},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := mapProvider(tc.cred); got != tc.want {
				t.Fatalf("mapProvider(%v) = %q, want %q", tc.cred.ProviderID, got, tc.want)
			}
		})
	}
}

// credentialToBifrostKey must carry the endpoint on VLLMKeyConfig.URL
// because Bifrost's vLLM provider has no provider-level URL fallback, so a key
// without it fails dispatch. An empty API key stays allowed: self-hosted
// servers commonly run unauthenticated.
//
// Spec: specs/ai-gateway/custom-provider-base-url.feature
func TestCredentialToBifrostKey_VLLM(t *testing.T) {
	cred := domain.Credential{
		ID:         "mp-1",
		ProviderID: domain.ProviderCustom,
		Extra:      map[string]string{"base_url": "http://llm-server:8000/v1"},
	}
	key := credentialToBifrostKey(cred, bfschemas.VLLM, nil)

	if key.VLLMKeyConfig == nil {
		t.Fatal("VLLMKeyConfig is nil: vLLM keys require a per-key URL")
	}
	// Bifrost's vLLM provider appends "/v1/chat/completions" itself, so
	// the conventional "/v1" suffix must be stripped or requests land on
	// ".../v1/v1/chat/completions" (404).
	if got := key.VLLMKeyConfig.URL.Val; got != "http://llm-server:8000" {
		t.Fatalf("VLLMKeyConfig.URL = %q, want base URL without /v1 suffix", got)
	}
	if key.Value.Val != "" {
		t.Fatalf("key.Value = %q, want empty for unauthenticated server", key.Value.Val)
	}
}

// DeepSeek rides the vLLM (openai-compat) path but is a hosted API —
// customers configure only an API key, so the key must default to
// DeepSeek's public endpoint instead of dispatching with an empty URL.
func TestCredentialToBifrostKey_DeepSeekDefaultsBaseURL(t *testing.T) {
	key := credentialToBifrostKey(domain.Credential{
		ID:         "mp-ds",
		ProviderID: domain.ProviderDeepSeek,
		APIKey:     "sk-ds",
	}, bfschemas.VLLM, nil)

	if key.VLLMKeyConfig == nil {
		t.Fatal("VLLMKeyConfig is nil: vLLM keys require a per-key URL")
	}
	if got := key.VLLMKeyConfig.URL.Val; got != "https://api.deepseek.com" {
		t.Fatalf("VLLMKeyConfig.URL = %q, want DeepSeek public endpoint", got)
	}
	if key.Value.Val != "sk-ds" {
		t.Fatalf("key.Value = %q, want api key", key.Value.Val)
	}
}

// Doubleword is hosted like DeepSeek: the key carries only an API key, so
// the vLLM key must default to Doubleword's public endpoint, with the /v1
// left off because Bifrost's vLLM provider appends it.
//
// @scenario "The gateway sends Doubleword traffic to Doubleword's public endpoint"
func TestCredentialToBifrostKey_DoublewordDefaultsBaseURL(t *testing.T) {
	key := credentialToBifrostKey(domain.Credential{
		ID:         "mp-dw",
		ProviderID: domain.ProviderDoubleword,
		APIKey:     "sk-dw",
	}, bfschemas.VLLM, nil)

	if key.VLLMKeyConfig == nil {
		t.Fatal("VLLMKeyConfig is nil: vLLM keys require a per-key URL")
	}
	if got := key.VLLMKeyConfig.URL.Val; got != "https://api.doubleword.ai" {
		t.Fatalf("VLLMKeyConfig.URL = %q, want Doubleword public endpoint", got)
	}
	if key.Value.Val != "sk-dw" {
		t.Fatalf("key.Value = %q, want api key", key.Value.Val)
	}
}

// A base URL on the credential still wins over the hosted default, so a
// Doubleword key bound to another region reaches that region.
//
// @scenario "A configured base URL still wins over the public endpoint"
func TestCredentialToBifrostKey_DoublewordKeepsExplicitBaseURL(t *testing.T) {
	key := credentialToBifrostKey(domain.Credential{
		ID:         "mp-dw-region",
		ProviderID: domain.ProviderDoubleword,
		APIKey:     "sk-dw",
		Extra:      map[string]string{"base_url": "https://api.eu.doubleword.ai/v1"},
	}, bfschemas.VLLM, nil)

	if got := key.VLLMKeyConfig.URL.Val; got != "https://api.eu.doubleword.ai" {
		t.Fatalf("VLLMKeyConfig.URL = %q, want the configured endpoint", got)
	}
}

// Azure's resource endpoint must reach Bifrost's AzureKeyConfig.Endpoint.
// The /go/proxy path (gatewayproxy.ParseCredentialFromHeaders) carries the
// customer's Azure endpoint under Extra["api_base"] — the litellm-era name
// that TestParseCredentialFromHeaders_Azure_PicksUpAllKnobs pins — while the
// control-plane VK path (config.materialiser.ts / config_wire.go) uses
// "endpoint". This branch reads only "endpoint" today, so every Azure
// scenario/playground call dispatched via /go/proxy hands Bifrost an empty
// endpoint and Bifrost returns provider_timeout "endpoint not set" (#5760).
// The Azure branch must accept BOTH names, mirroring credBaseURL for vLLM.
//
// Spec: specs/ai-gateway/azure-endpoint-from-api-base.feature
func TestCredentialToBifrostKey_Azure_EndpointFromApiBase(t *testing.T) {
	cred := domain.Credential{
		ID:            "mp-azure",
		ProviderID:    domain.ProviderAzure,
		APIKey:        "az-key",
		Extra:         map[string]string{"api_base": "https://acme.openai.azure.com"},
		DeploymentMap: map[string]string{"gpt-5-mini": "gpt-5-mini"},
	}
	key := credentialToBifrostKey(cred, bfschemas.Azure, nil)

	if key.AzureKeyConfig == nil {
		t.Fatal("AzureKeyConfig is nil: Azure keys require an endpoint config")
	}
	if got := key.AzureKeyConfig.Endpoint.Val; got != "https://acme.openai.azure.com" {
		t.Fatalf("AzureKeyConfig.Endpoint = %q, want the api_base endpoint "+
			"(#5760: /go/proxy Azure sends the endpoint as api_base, not endpoint)", got)
	}
}

// bifrost v1.5 removed the per-key AzureKeyConfig.APIVersion field: the Azure
// provider now injects its own api-version (DefaultAzureAPIVersion for classic
// /deployments/ routes, "preview" for the responses API) and only when the
// query is absent, so the empty-`?api-version=` shape #5760 guarded against is
// structurally unreachable. The adapter therefore emits no api-version at all;
// the caller-supplied api_version override is no longer forwarded (see the
// bifrost/core v1.5.17 bump, GO-2026-6320). What remains adapter-owned for
// Azure is the endpoint (dual-named endpoint/api_base) and the model->deployment
// map, which v1.5 moved onto Key.Aliases and resolves via Aliases.Resolve.
func TestCredentialToBifrostKey_Azure_EndpointAndDeploymentsMapToKey(t *testing.T) {
	cred := domain.Credential{
		ID:            "mp-azure",
		ProviderID:    domain.ProviderAzure,
		APIKey:        "az-key",
		Extra:         map[string]string{"api_base": "https://acme.openai.azure.com"},
		DeploymentMap: map[string]string{"gpt-5-mini": "gpt5mini-deploy"},
	}
	key := credentialToBifrostKey(cred, bfschemas.Azure, nil)

	if key.AzureKeyConfig == nil {
		t.Fatal("AzureKeyConfig is nil: Azure keys require an endpoint config")
	}
	if got := key.AzureKeyConfig.Endpoint.Val; got != "https://acme.openai.azure.com" {
		t.Fatalf("AzureKeyConfig.Endpoint = %q, want the api_base endpoint (#5760)", got)
	}
	if got := key.Aliases.Resolve("gpt-5-mini"); got != "gpt5mini-deploy" {
		t.Fatalf("Aliases.Resolve(gpt-5-mini) = %q, want the mapped deployment; "+
			"v1.5 resolves model->deployment via Key.Aliases", got)
	}
}

// A caller-supplied api_version (still sent by the control plane, see
// config_wire.go) is dropped by bifrost v1.5 (no per-key api-version field),
// but must not panic and must not block the rest of the key build — and the
// drop must be observable via a warning log, so a customer's pinned version
// silently ignored is at least visible in logs.
func TestCredentialToBifrostKey_Azure_APIVersionOverrideWarnsAndIsDropped(t *testing.T) {
	core, logs := observer.New(zapcore.WarnLevel)
	logger := zap.New(core)

	cred := domain.Credential{
		ID:         "mp-azure",
		ProviderID: domain.ProviderAzure,
		APIKey:     "az-key",
		Extra: map[string]string{
			"api_base":    "https://acme.openai.azure.com",
			"api_version": "2023-05-15",
		},
	}
	key := credentialToBifrostKey(cred, bfschemas.Azure, logger)

	if key.AzureKeyConfig == nil {
		t.Fatal("AzureKeyConfig is nil: Azure keys require an endpoint config")
	}
	if got := key.AzureKeyConfig.Endpoint.Val; got != "https://acme.openai.azure.com" {
		t.Fatalf("AzureKeyConfig.Endpoint = %q, want the api_base endpoint even with api_version set", got)
	}

	entries := logs.FilterMessage("azure api_version override is ignored: bifrost sets api-version itself").All()
	if len(entries) != 1 {
		t.Fatalf("want 1 warning about the dropped api_version override, got %d", len(entries))
	}
	if got := entries[0].ContextMap()["api_version"]; got != "2023-05-15" {
		t.Fatalf("warning api_version field = %v, want 2023-05-15", got)
	}
}

func TestNormalizeOpenAICompatBaseURL(t *testing.T) {
	cases := map[string]string{
		"http://h:8000/v1":  "http://h:8000",
		"http://h:8000/v1/": "http://h:8000",
		"http://h:8000":     "http://h:8000",
		"http://h:8000/":    "http://h:8000",
		"":                  "",
	}
	for in, want := range cases {
		if got := normalizeOpenAICompatBaseURL(in); got != want {
			t.Errorf("normalizeOpenAICompatBaseURL(%q) = %q, want %q", in, got, want)
		}
	}
}

// isOpenAICompatibleProvider gates two behaviors the custom/vLLM path both
// depend on: buildChatRequest raw-forwards the body byte-for-byte (so vendor
// sampling params survive) and DispatchStream injects
// stream_options.include_usage (so streamed token usage still reaches
// billing/traces). VLLM, Bifrost's generic OpenAI-compatible adapter and
// the destination for provider "custom" and "openai"+base_url, must be
// recognized here alongside OpenAI and Azure.
//
// Spec: specs/ai-gateway/custom-provider-base-url.feature
func TestIsOpenAICompatibleProvider(t *testing.T) {
	for _, p := range []bfschemas.ModelProvider{bfschemas.OpenAI, bfschemas.Azure, bfschemas.VLLM} {
		if !isOpenAICompatibleProvider(p) {
			t.Errorf("isOpenAICompatibleProvider(%q) = false, want true", p)
		}
	}
	for _, p := range []bfschemas.ModelProvider{bfschemas.Anthropic, bfschemas.Gemini, bfschemas.Bedrock} {
		if isOpenAICompatibleProvider(p) {
			t.Errorf("isOpenAICompatibleProvider(%q) = true, want false", p)
		}
	}
}

// A custom / self-hosted vLLM provider (bfschemas.VLLM) raw-forwards the
// inbound chat body byte-for-byte, exactly like OpenAI/Azure, never through
// the structured parse that would drop vendor sampling params. This is the
// gateway-side guarantee that top_k / repetition_penalty /
// chat_template_kwargs / guided_json reach the customer's endpoint unchanged.
//
// Spec: specs/ai-gateway/custom-provider-base-url.feature
func TestBuildChatRequest_VLLMRawForwardsBody(t *testing.T) {
	body := []byte(`{"model":"Qwen/Qwen2.5-32B-Instruct","messages":[{"role":"user","content":"hi"}],"top_k":5,"repetition_penalty":1.1,"chat_template_kwargs":{"enable_thinking":false}}`)
	req := &domain.Request{Type: domain.RequestTypeChat, Body: body}

	bfReq, _, err := buildChatRequest(context.Background(), req, bfschemas.VLLM, "Qwen/Qwen2.5-32B-Instruct")
	if err != nil {
		t.Fatalf("buildChatRequest returned error: %v", err)
	}
	if !bytes.Equal(bfReq.RawRequestBody, body) {
		t.Fatalf("VLLM must raw-forward the inbound body byte-for-byte;\n got: %s\nwant: %s", bfReq.RawRequestBody, body)
	}
	if len(bfReq.Input) != 0 {
		t.Fatalf("raw-forward must not populate Input via structured parse, got %d messages", len(bfReq.Input))
	}
}
