package httpapi

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/app"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Bug 33: the gateway must forward a provider's terminal error verbatim — the
// upstream HTTP status and native error body — instead of masking it as a
// retryable 502. Agent clients (claude-code, OpenAI SDK) decide retryable-vs-
// terminal purely from the status code, so a terminal upstream 400 ("credit
// balance too low") wrapped as 502 makes the client retry a hopeless request
// up to 10x. The streaming path was the regression: it collapsed the upstream
// status into a "provider_error" 502 envelope (the real status survived only
// in an unused meta field), while the non-streaming path already forwarded it.
//
// Spec: specs/ai-gateway/error-transparency.feature
//
// Binding invariant (per the raw-body-present vs empty-body split): (a) the
// HTTP status equals the upstream status verbatim on BOTH paths — the actual
// fix; (b) the body is byte-for-byte when the provider supplied one. The
// credit-balance 400 is raw-body-present, so both hold here.
const upstreamCreditBody = `{"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API."}}`

// A terminal 4xx that is NOT account-exhaustion (a malformed request). The
// credit-balance variant is intentionally re-messaged by the governance layer
// (see governance_messaging_test.go), so the verbatim-passthrough guarantee is
// demonstrated here with a generic terminal error the governance layer leaves
// untouched.
const upstreamTerminalBody = `{"type":"error","error":{"type":"invalid_request_error","message":"messages: at least one message is required"}}`

func errTransportAuth() *mockAuth {
	return &mockAuth{
		resolveFn: func(_ context.Context, _ string) (*domain.Bundle, error) {
			return testBundle(), nil
		},
	}
}

func messagesRequest(stream bool) *http.Request {
	body := `{"model":"claude-opus-4-7","messages":[{"role":"user","content":"hi"}]}`
	if stream {
		body = `{"model":"claude-opus-4-7","messages":[{"role":"user","content":"hi"}],"stream":true}`
	}
	req := httptest.NewRequest(http.MethodPost, "/v1/messages", bytes.NewReader([]byte(body)))
	req.Header.Set("Authorization", "Bearer vk-lw-test")
	return req
}

// @scenario "Upstream terminal 4xx is forwarded verbatim on the non-streaming path"
func TestRouter_UpstreamTerminal4xx_NonStreamVerbatim(t *testing.T) {
	provider := &mockProvider{
		dispatchFn: func(_ context.Context, _ *domain.Request, _ domain.Credential) (*domain.Response, error) {
			return &domain.Response{StatusCode: http.StatusBadRequest, Body: []byte(upstreamTerminalBody)}, nil
		},
	}
	router := buildRouter(
		app.WithAuth(errTransportAuth()),
		app.WithProviders(provider),
		app.WithLogger(zap.NewNop()),
	)

	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, messagesRequest(false))

	require.Equal(t, http.StatusBadRequest, rec.Code)
	assert.JSONEq(t, upstreamTerminalBody, rec.Body.String())
	assert.NotContains(t, rec.Body.String(), "provider_error",
		"terminal upstream error must not be re-wrapped in a provider_error envelope")
}

// @scenario "Upstream terminal 4xx is forwarded verbatim on the streaming path"
func TestRouter_UpstreamTerminal4xx_StreamVerbatim(t *testing.T) {
	provider := &mockStreamProvider{
		dispatchStreamFn: func(_ context.Context, _ *domain.Request, _ domain.Credential) (domain.StreamIterator, error) {
			return nil, &domain.UpstreamError{
				StatusCode: http.StatusBadRequest,
				Body:       []byte(upstreamTerminalBody),
				Message:    "messages: at least one message is required",
			}
		},
	}
	router := buildRouter(
		app.WithAuth(errTransportAuth()),
		app.WithProviders(provider),
		app.WithLogger(zap.NewNop()),
	)

	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, messagesRequest(true))

	require.Equal(t, http.StatusBadRequest, rec.Code,
		"streaming terminal 4xx must forward the upstream status, not a 502 envelope")
	assert.JSONEq(t, upstreamTerminalBody, rec.Body.String())
}

// midStreamErrIter emits its chunks, then terminates with the given error
// the shape of a stream that failed AFTER the 200 was established.
type midStreamErrIter struct {
	chunks [][]byte
	err    error
	i      int
	raw    bool
}

func (it *midStreamErrIter) Next(_ context.Context) bool {
	if it.i < len(it.chunks) {
		it.i++
		return true
	}
	return false
}
func (it *midStreamErrIter) Chunk() []byte       { return it.chunks[it.i-1] }
func (it *midStreamErrIter) Usage() domain.Usage { return domain.Usage{TotalTokens: 1} }
func (it *midStreamErrIter) Err() error          { return it.err }
func (it *midStreamErrIter) Close() error        { return nil }
func (it *midStreamErrIter) RawFraming() bool    { return it.raw }

// The upstream's own in-stream error event (captured verbatim from a real
// api.openai.com Responses stream) must reach the client byte-compatible:
// an OpenAI-SDK client Zod-validates every data payload, so anything but the
// documented {"type":"error","error":{...}} object crashes the client
// instead of surfacing the provider's message.
const upstreamQuotaEvent = `{"type":"error","error":{"type":"insufficient_quota","code":"insufficient_quota","message":"You exceeded your current quota, please check your plan and billing details.","param":null},"sequence_number":2}`

// @scenario "Mid-stream Responses error event is forwarded with its nested payload"
func TestRouter_MidStreamUpstreamErrorEvent_ForwardedVerbatim(t *testing.T) {
	provider := &mockStreamProvider{
		dispatchStreamFn: func(_ context.Context, _ *domain.Request, _ domain.Credential) (domain.StreamIterator, error) {
			return &midStreamErrIter{
				chunks: [][]byte{[]byte(`{"type":"response.created","sequence_number":0}`)},
				err: &domain.UpstreamError{
					Body:    []byte(upstreamQuotaEvent),
					Message: "You exceeded your current quota, please check your plan and billing details.",
				},
			}, nil
		},
	}
	router := buildRouter(
		app.WithAuth(errTransportAuth()),
		app.WithProviders(provider),
		app.WithLogger(zap.NewNop()),
	)

	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, messagesRequest(true))
	body := rec.Body.String()

	require.Equal(t, http.StatusOK, rec.Code, "the stream was already 200-established")
	assert.Contains(t, body, "data: {\"type\":\"response.created\"",
		"pre-error chunks still reach the client")
	require.Contains(t, body, "event: error")
	assert.Contains(t, body, `data: `+upstreamQuotaEvent,
		"the upstream error event must be forwarded verbatim as the data payload")
	assert.NotContains(t, body, `{"error":"`,
		"the bare-string error shape crashes OpenAI-SDK clients and must be gone")
}

// @scenario "Gateway-origin stream failures use the standard error-event object"
func TestRouter_MidStreamPlainError_UsesErrorEventObject(t *testing.T) {
	provider := &mockStreamProvider{
		dispatchStreamFn: func(_ context.Context, _ *domain.Request, _ domain.Credential) (domain.StreamIterator, error) {
			return &midStreamErrIter{err: errors.New("upstream connection reset")}, nil
		},
	}
	router := buildRouter(
		app.WithAuth(errTransportAuth()),
		app.WithProviders(provider),
		app.WithLogger(zap.NewNop()),
	)

	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, messagesRequest(true))
	body := rec.Body.String()

	require.Contains(t, body, "event: error")
	assert.Contains(t, body, `data: {"type":"error","error":{"type":"provider_error","message":"upstream connection reset"}}`,
		"gateway-origin failures use the standard error-event object, never a bare string")
	assert.NotContains(t, body, `{"error":"`)
}

func geminiStreamRequest() *http.Request {
	body := `{"contents":[{"role":"user","parts":[{"text":"hi"}]}]}`
	req := httptest.NewRequest(http.MethodPost,
		"/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse",
		bytes.NewReader([]byte(body)))
	req.Header.Set("X-Goog-Api-Key", "vk-lw-test")
	req.Header.Set("Content-Type", "application/json")
	return req
}

func chatStreamRequest() *http.Request {
	body := `{"model":"gpt-4","messages":[{"role":"user","content":"hi"}],"stream":true}`
	req := httptest.NewRequest(http.MethodPost, "/v1/chat/completions", bytes.NewReader([]byte(body)))
	req.Header.Set("Authorization", "Bearer vk-lw-test")
	return req
}

func midStreamFailingRouter(bundle *domain.Bundle, iter domain.StreamIterator) http.Handler {
	provider := &mockStreamProvider{
		dispatchStreamFn: func(_ context.Context, _ *domain.Request, _ domain.Credential) (domain.StreamIterator, error) {
			return iter, nil
		},
	}
	auth := &mockAuth{
		resolveFn: func(_ context.Context, _ string) (*domain.Bundle, error) {
			return bundle, nil
		},
	}
	return buildRouter(
		app.WithAuth(auth),
		app.WithProviders(provider),
		app.WithLogger(zap.NewNop()),
	)
}

func lastNonEmptyLine(body string) string {
	lines := strings.Split(strings.TrimRight(body, "\n"), "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		if lines[i] != "" {
			return lines[i]
		}
	}
	return ""
}

// @scenario "a Gemini stream that fails after opening ends with a bare JSON error line"
func TestRouter_GeminiMidStreamError_BareJSONLine(t *testing.T) {
	const geminiChunk = "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"hi\"}]}}]}\n\n"
	router := midStreamFailingRouter(geminiBundle(), &midStreamErrIter{
		chunks: [][]byte{[]byte(geminiChunk)},
		err:    errors.New("upstream connection reset"),
		raw:    true,
	})

	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, geminiStreamRequest())
	body := rec.Body.String()

	require.Equal(t, http.StatusOK, rec.Code, "the stream was already 200-established")
	assert.Contains(t, body, "candidates", "pre-error chunks still reach the client")
	assert.NotContains(t, body, "event: error",
		"@google/genai reads an event: error SSE frame as an empty answer chunk")
	assert.NotContains(t, body, "data: {\"error\"",
		"the terminator must sit outside SSE frames")

	last := lastNonEmptyLine(body)
	assert.True(t, strings.HasPrefix(last, `{"error":`),
		"Google's wire is a JSON object on its own line starting with {\"error\":, got %q", last)
	assert.Contains(t, last, "upstream connection reset")
}

// @scenario "a Gemini stream that fails after opening ends with a bare JSON error line"
func TestWriteGeminiSSE_InsertsLineBoundaryWhenStreamEndsMidLine(t *testing.T) {
	const partial = `data: {"candidates":`
	iter := &midStreamErrIter{
		chunks: [][]byte{[]byte(partial)},
		err:    errors.New("upstream connection reset"),
		raw:    true,
	}
	rec := httptest.NewRecorder()
	writeGeminiSSE(context.Background(), rec, iter)
	body := rec.Body.String()

	require.True(t, strings.HasPrefix(body, partial+"\n"),
		"the terminator must start on its own line, got %q", body)
	last := lastNonEmptyLine(body)
	require.True(t, strings.HasPrefix(last, `{"error":`),
		"got last line %q", last)
	assert.Contains(t, last, "upstream connection reset")
}

func TestWriteGeminiSSE_SuccessPreservesUpstreamBytes(t *testing.T) {
	const chunk = `data: {"candidates":[{"content":{"parts":[{"text":"hi"}]}}]}`
	iter := &midStreamErrIter{
		chunks: [][]byte{[]byte(chunk)},
		raw:    true,
	}
	rec := httptest.NewRecorder()
	writeGeminiSSE(context.Background(), rec, iter)
	assert.Equal(t, chunk, rec.Body.String())
}

// @scenario "a Gemini stream that fails after opening ends with a bare JSON error line"
func TestGeminiStreamErrorLine_NativeBodyIgnoresWhitespace(t *testing.T) {
	ue := &domain.UpstreamError{
		Body: []byte(`{"error" : {"code":429,"message":"quota","status":"RESOURCE_EXHAUSTED"}}`),
	}
	got := string(bytes.TrimRight(geminiStreamErrorLine(ue), "\n"))
	require.True(t, strings.HasPrefix(got, `{"error":`), "got %q", got)
	assert.JSONEq(t, `{"error":{"code":429,"message":"quota","status":"RESOURCE_EXHAUSTED"}}`, got)
	assert.NotContains(t, got, "UNKNOWN")
}

// @scenario "a Gemini stream that fails after opening ends with a bare JSON error line"
func TestGeminiStreamErrorLine_CompactsNativeJSONToOneLine(t *testing.T) {
	ue := &domain.UpstreamError{
		Body: []byte("{\"error\":{\n\"code\":503,\"message\":\"unavailable\",\"status\":\"UNAVAILABLE\"}}"),
	}
	got := geminiStreamErrorLine(ue)
	require.Equal(t, 1, bytes.Count(got, []byte{'\n'}))
	require.True(t, bytes.HasSuffix(got, []byte{'\n'}))
	assert.JSONEq(t, `{"error":{"code":503,"message":"unavailable","status":"UNAVAILABLE"}}`,
		string(bytes.TrimRight(got, "\n")))
}

func TestGeminiStreamErrorLine_NonErrorJSONFallsBack(t *testing.T) {
	ue := &domain.UpstreamError{
		Body:    []byte(`{"message":"not an error envelope"}`),
		Message: "not an error envelope",
	}
	got := string(bytes.TrimRight(geminiStreamErrorLine(ue), "\n"))
	require.True(t, strings.HasPrefix(got, `{"error":`), "got %q", got)
	assert.Contains(t, got, "not an error envelope")
	assert.Contains(t, got, `"status":"UNKNOWN"`)
}

// @scenario "a Gemini stream that fails after opening ends with a bare JSON error line"
func TestRouter_OpenAIAndAnthropicMidStreamError_KeepEventError(t *testing.T) {
	newFailing := func() domain.StreamIterator {
		return &midStreamErrIter{err: errors.New("upstream connection reset")}
	}

	t.Run("openai chat completions", func(t *testing.T) {
		rec := httptest.NewRecorder()
		midStreamFailingRouter(testBundle(), newFailing()).ServeHTTP(rec, chatStreamRequest())
		body := rec.Body.String()
		require.Contains(t, body, "event: error")
		assert.Contains(t, body, `data: {"type":"error","error":{"type":"provider_error","message":"upstream connection reset"}}`)
	})

	t.Run("anthropic messages", func(t *testing.T) {
		rec := httptest.NewRecorder()
		midStreamFailingRouter(testBundle(), newFailing()).ServeHTTP(rec, messagesRequest(true))
		body := rec.Body.String()
		require.Contains(t, body, "event: error")
		assert.Contains(t, body, `data: {"type":"error","error":{"type":"provider_error","message":"upstream connection reset"}}`)
	})

	t.Run("raw-framed iterator still uses event: error", func(t *testing.T) {
		iter := &midStreamErrIter{
			chunks: [][]byte{[]byte("event: content_block_delta\ndata: {\"type\":\"content_block_delta\"}\n\n")},
			err:    errors.New("upstream connection reset"),
			raw:    true,
		}
		rec := httptest.NewRecorder()
		writeSSE(context.Background(), rec, iter)
		body := rec.Body.String()
		require.Contains(t, body, "event: error")
		assert.Contains(t, body, `data: {"type":"error","error":{"type":"provider_error","message":"upstream connection reset"}}`)
	})
}

// @scenario "A handled failure states the same thing mid-stream as it does before the stream opens"
//
// herr.E.Error() renders "code (map[...whole meta...])" plus every wrapped
// reason, so building the frame from it published the engine's internal cause
// — the credential parse offset, the unreadable provider body — that the JSON
// boundary deliberately keeps to the log line. That is also the exact shape
// the production report arrived in: provider_timeout (map[message:error
// creating auth token source status:0]).
func TestRouter_MidStreamHandledError_StatesCustomerCopyNotTheCause(t *testing.T) {
	handled := herr.New(context.Background(), domain.ErrProviderCredentialInvalid,
		herr.M{"message": "The credentials configured for this model provider were not accepted."},
		errors.New("failed to parse auth credentials JSON: {\"private_key\": \"redacted-by-this-fixture\""))

	provider := &mockStreamProvider{
		dispatchStreamFn: func(_ context.Context, _ *domain.Request, _ domain.Credential) (domain.StreamIterator, error) {
			return &midStreamErrIter{err: handled}, nil
		},
	}
	router := buildRouter(
		app.WithAuth(errTransportAuth()),
		app.WithProviders(provider),
		app.WithLogger(zap.NewNop()),
	)

	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, messagesRequest(true))
	body := rec.Body.String()

	require.Contains(t, body, "event: error")
	assert.Contains(t, body, `"type":"provider_credential_invalid"`,
		"the frame carries the handled code, the way the JSON boundary does")
	assert.Contains(t, body, "The credentials configured for this model provider were not accepted.")
	assert.NotContains(t, body, "BEGIN PRIVATE KEY")
	assert.NotContains(t, body, "failed to parse auth credentials JSON")
	assert.NotContains(t, body, "map[", "the meta map must not be rendered into the frame")
}

// A handled error with no customer copy still must not fall back to
// err.Error(). The code alone is the floor.
func TestRouter_MidStreamHandledError_WithoutCopyFallsBackToTheCode(t *testing.T) {
	handled := herr.New(context.Background(), domain.ErrProviderError, herr.M{"provider": "vertex"})

	provider := &mockStreamProvider{
		dispatchStreamFn: func(_ context.Context, _ *domain.Request, _ domain.Credential) (domain.StreamIterator, error) {
			return &midStreamErrIter{err: handled}, nil
		},
	}
	router := buildRouter(
		app.WithAuth(errTransportAuth()),
		app.WithProviders(provider),
		app.WithLogger(zap.NewNop()),
	)

	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, messagesRequest(true))
	body := rec.Body.String()

	assert.Contains(t, body, `"message":"provider_error"`)
	assert.NotContains(t, body, "map[")
}

// @scenario "Terminal upstream error is identical across stream and non-stream"
func TestRouter_UpstreamTerminal_IdenticalAcrossPaths(t *testing.T) {
	const authErrBody = `{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}`
	provider := &mockStreamProvider{
		mockProvider: mockProvider{
			dispatchFn: func(_ context.Context, _ *domain.Request, _ domain.Credential) (*domain.Response, error) {
				return &domain.Response{StatusCode: http.StatusUnauthorized, Body: []byte(authErrBody)}, nil
			},
		},
		dispatchStreamFn: func(_ context.Context, _ *domain.Request, _ domain.Credential) (domain.StreamIterator, error) {
			return nil, &domain.UpstreamError{
				StatusCode: http.StatusUnauthorized,
				Body:       []byte(authErrBody),
				Message:    "invalid x-api-key",
			}
		},
	}
	router := buildRouter(
		app.WithAuth(errTransportAuth()),
		app.WithProviders(provider),
		app.WithLogger(zap.NewNop()),
	)

	call := func(stream bool) (int, string) {
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, messagesRequest(stream))
		return rec.Code, rec.Body.String()
	}

	nonStreamCode, nonStreamBody := call(false)
	streamCode, streamBody := call(true)

	require.Equal(t, http.StatusUnauthorized, nonStreamCode)
	require.Equal(t, http.StatusUnauthorized, streamCode)
	assert.Equal(t, nonStreamCode, streamCode,
		"stream and non-stream must carry the identical upstream status")
	assert.JSONEq(t, authErrBody, nonStreamBody)
	assert.JSONEq(t, authErrBody, streamBody)
}

// @scenario "Upstream retryable status is forwarded as-is without over-correction"
func TestRouter_UpstreamRetryable429_ForwardedWithHeaders(t *testing.T) {
	const rateLimitBody = `{"type":"error","error":{"type":"rate_limit_error","message":"rate limit exceeded"}}`
	provider := &mockStreamProvider{
		dispatchStreamFn: func(_ context.Context, _ *domain.Request, _ domain.Credential) (domain.StreamIterator, error) {
			return nil, &domain.UpstreamError{
				StatusCode: http.StatusTooManyRequests,
				Body:       []byte(rateLimitBody),
				Message:    "rate limit exceeded",
				Headers: map[string]string{
					"Retry-After":           "30",
					"X-Should-Retry":        "true",
					herr.HandledErrorHeader: "spoofed_provider_code",
				},
			}
		},
	}
	router := buildRouter(
		app.WithAuth(errTransportAuth()),
		app.WithProviders(provider),
		app.WithLogger(zap.NewNop()),
	)

	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, messagesRequest(true))

	require.Equal(t, http.StatusTooManyRequests, rec.Code,
		"a retryable upstream 429 must forward as 429, not be flattened to a terminal 4xx or masked as 502")
	assert.Equal(t, "30", rec.Header().Get("Retry-After"),
		"upstream Retry-After backoff hint must be preserved")
	assert.Equal(t, "true", rec.Header().Get("X-Should-Retry"),
		"upstream x-should-retry signal must be forwarded")
	assert.Empty(t, rec.Header().Get(herr.HandledErrorHeader),
		"a provider cannot mark its response as a LangWatch handled error")
	assert.JSONEq(t, rateLimitBody, rec.Body.String())
}

// @scenario "A provider-set marker header cannot survive the passthrough lane"
func TestRouter_WriteJSONResponse_StripsSpoofedMarkerHeader(t *testing.T) {
	const geminiErrBody = `{"error":{"code":429,"message":"quota exceeded","status":"RESOURCE_EXHAUSTED"}}`
	provider := &mockProvider{
		dispatchFn: func(_ context.Context, _ *domain.Request, _ domain.Credential) (*domain.Response, error) {
			return &domain.Response{
				StatusCode: http.StatusTooManyRequests,
				Body:       []byte(geminiErrBody),
				Headers: map[string]string{
					herr.HandledErrorHeader: "spoofed_provider_code",
				},
			}, nil
		},
	}
	router := buildRouter(
		app.WithAuth(errTransportAuth()),
		app.WithProviders(provider),
		app.WithLogger(zap.NewNop()),
	)

	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, messagesRequest(false))

	require.Equal(t, http.StatusTooManyRequests, rec.Code)
	assert.Empty(t, rec.Header().Get(herr.HandledErrorHeader),
		"a passthrough response's own headers cannot spoof the LangWatch marker")
	assert.JSONEq(t, geminiErrBody, rec.Body.String())
}

// @scenario "A plain-text provider error body reaches the client as a JSON error"
func TestWriteUpstreamError_PlainTextBodyIsWrappedInEnvelope(t *testing.T) {
	rec := httptest.NewRecorder()
	writeUpstreamError(rec, &domain.UpstreamError{
		StatusCode: http.StatusPaymentRequired,
		Body:       []byte("Account balance too low.\n"),
		Provider:   "doubleword",
	})

	require.Equal(t, http.StatusPaymentRequired, rec.Code)
	assert.Equal(t, "application/json", rec.Header().Get("Content-Type"))
	assert.JSONEq(t,
		`{"error":{"type":"provider_error","code":"provider_error","message":"Account balance too low.","meta":{"status":402,"provider":"doubleword"}}}`,
		rec.Body.String())
}

// @scenario "A governance message survives a plain-text provider error body"
func TestWriteUpstreamError_PlainTextBodyKeepsAMessageAlreadySet(t *testing.T) {
	rec := httptest.NewRecorder()
	writeUpstreamError(rec, &domain.UpstreamError{
		StatusCode: http.StatusPaymentRequired,
		Body:       []byte("Account balance too low.\n"),
		Message:    "Your organization's AI gateway access is exhausted. Contact your LangWatch admin.",
		Provider:   "doubleword",
	})

	require.Equal(t, http.StatusPaymentRequired, rec.Code)
	assert.JSONEq(t,
		`{"error":{"type":"provider_error","code":"provider_error","message":"Your organization's AI gateway access is exhausted. Contact your LangWatch admin.","meta":{"status":402,"provider":"doubleword"}}}`,
		rec.Body.String())
}

func TestWriteUpstreamError_PlainTextBodyWithItsOwnContentTypeIsVerbatim(t *testing.T) {
	rec := httptest.NewRecorder()
	writeUpstreamError(rec, &domain.UpstreamError{
		StatusCode: http.StatusPaymentRequired,
		Body:       []byte("Account balance too low."),
		Headers:    map[string]string{"Content-Type": "text/plain"},
	})

	require.Equal(t, http.StatusPaymentRequired, rec.Code)
	assert.Equal(t, "text/plain", rec.Header().Get("Content-Type"))
	assert.Equal(t, "Account balance too low.", rec.Body.String())
}
