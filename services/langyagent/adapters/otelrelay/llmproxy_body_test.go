package otelrelay

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"go.uber.org/zap"
	"go.uber.org/zap/zapcore"
	"go.uber.org/zap/zaptest/observer"

	"github.com/langwatch/langwatch/pkg/clog"
	"github.com/langwatch/langwatch/pkg/herr"
)

// handledReasonCode returns the leading reason: the provider's own
// discriminant, or the status reason when the body carried none. A 401 or 403
// may carry the status reason after it.
func handledReasonCode(t *testing.T, e herr.E) herr.Code {
	t.Helper()
	if len(e.Reasons) == 0 {
		t.Fatalf("reasons = %v, want a handled reason", e.Reasons)
	}
	var reason herr.E
	if !errors.As(e.Reasons[0], &reason) {
		t.Fatalf("reason = %T, want herr.E", e.Reasons[0])
	}
	return reason.Code
}

// @scenario "Provider JSON discriminants become handled error reasons"
func TestProviderErrorCode_KnownJSONDialects(t *testing.T) {
	tests := []struct {
		name string
		body string
		want herr.Code
	}{
		{
			name: "OpenAI code wins over its broad type",
			body: `{"error":{"type":"invalid_request_error","code":"invalid_api_key","message":"secret"}}`,
			want: "invalid_api_key",
		},
		{
			name: "OpenAI or Anthropic error type",
			body: `{"error":{"type":"usage_limit_reached","message":"limit"}}`,
			want: "usage_limit_reached",
		},
		{
			name: "top-level provider code",
			body: `{"code":"ACCOUNT_SUSPENDED","message":"suspended"}`,
			want: "ACCOUNT_SUSPENDED",
		},
		{
			name: "top-level provider type",
			body: `{"type":"overloaded_error","message":"busy"}`,
			want: "overloaded_error",
		},
		{
			name: "nested error code",
			body: `{"error":{"error":{"code":"region_not_enabled","message":"region"}}}`,
			want: "region_not_enabled",
		},
		{
			name: "JSON API errors array",
			body: `{"errors":[{"code":"tenant_suspended","detail":"tenant"}]}`,
			want: "tenant_suspended",
		},
		{
			name: "Gemini's numeric code falls back to its status discriminant",
			body: `{"error":{"code":429,"message":"quota exceeded","status":"RESOURCE_EXHAUSTED"}}`,
			want: "RESOURCE_EXHAUSTED",
		},
		{
			name: "a hard-limit type wins over an unrelated code, regardless of path order",
			body: `{"error":{"type":"usage_limit_reached","code":"rate_limit_exceeded"}}`,
			want: "usage_limit_reached",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := providerErrorCode([]byte(tt.body)); got != tt.want {
				t.Fatalf("providerErrorCode() = %q, want %q", got, tt.want)
			}
		})
	}
}

// @scenario "Every upstream HTTP status maps to a stable reason code"
func TestUpstreamHTTPReasonCode_AllBranches(t *testing.T) {
	tests := []struct {
		status int
		want   herr.Code
	}{
		{http.StatusUnauthorized, "upstream_unauthorized"},
		{http.StatusNotFound, "upstream_not_found"},
		{http.StatusRequestTimeout, "upstream_timeout"},
		{http.StatusConflict, "upstream_conflict"},
		{http.StatusTeapot, "upstream_http_error"},
		{http.StatusUnprocessableEntity, "upstream_unprocessable_entity"},
		{http.StatusTooManyRequests, "upstream_rate_limited"},
		{http.StatusGatewayTimeout, "upstream_timeout"},
		{http.StatusBadRequest, "upstream_bad_request"},
		{http.StatusForbidden, "upstream_forbidden"},
		{http.StatusBadGateway, "upstream_unavailable"},
	}
	for _, tt := range tests {
		t.Run(strconv.Itoa(tt.status), func(t *testing.T) {
			if got := upstreamHTTPReasonCode(tt.status); got != tt.want {
				t.Errorf("upstreamHTTPReasonCode(%d) = %q, want %q", tt.status, got, tt.want)
			}
		})
	}
}

// @scenario "A provider body's shape is classified for safe logging"
func TestProviderBodyKind_Classification(t *testing.T) {
	tests := []struct {
		name        string
		body        string
		contentType string
		want        string
	}{
		{"empty body", "", "application/json", "empty"},
		{"whitespace-only body", "   \n", "application/json", "empty"},
		{"valid json", `{"error":"nope"}`, "application/json", "json"},
		{"html content-type without a doctype", "Sign in required", "text/html", "html"},
		{"body starting with the html tag", "<html><body>nope</body></html>", "text/plain", "html"},
		{"plain text", "internal server error", "text/plain", "text"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := providerBodyKind([]byte(tt.body), tt.contentType); got != tt.want {
				t.Errorf("providerBodyKind() = %q, want %q", got, tt.want)
			}
		})
	}
}

// @scenario "A stream error with no HTTP status still carries a reason"
func TestDecodeProviderErrorBody_NoStatusGetsAStableReason(t *testing.T) {
	e := decodeProviderErrorBody([]byte(`{"detail":"connection reset"}`), 0, "text/event-stream")
	if got := handledReasonCode(t, e); got != "upstream_stream_error" {
		t.Errorf("reason = %q, want upstream_stream_error", got)
	}
	if _, ok := e.Meta["http_status"]; ok {
		t.Error("status-0 capture must not fabricate an http_status")
	}
}

func TestProviderErrorCode_RejectsProseAndMalformedJSON(t *testing.T) {
	secret := "Incorrect API key provided: sk-proj-do-not-record"
	for _, body := range []string{
		`{"error":{"code":"` + secret + `"}}`,
		`{"error":{"message":"` + secret + `"}}`,
		`{"error":{"code":"invalid key with spaces"}}`,
		`{"error":{"code":"unterminated"}`,
	} {
		if got := providerErrorCode([]byte(body)); got != "" {
			t.Errorf("providerErrorCode(%q) = %q, want no discriminant", body, got)
		}
	}
}

func TestProviderErrorCode_LengthBoundIsMaxProviderCodeBytesAlone(t *testing.T) {
	tooLong := `{"code":"` + strings.Repeat("a", maxProviderCodeBytes+1) + `"}`
	if got := providerErrorCode([]byte(tooLong)); got != "" {
		t.Errorf("a %d-byte code must be rejected, got %q", maxProviderCodeBytes+1, got)
	}

	atCap := strings.Repeat("a", maxProviderCodeBytes)
	if got := providerErrorCode([]byte(`{"code":"` + atCap + `"}`)); string(got) != atCap {
		t.Errorf("a %d-byte code must be accepted, got %q", maxProviderCodeBytes, got)
	}
}

// @scenario "Observed upstream response shapes become safe handled errors"
func TestDecodeProviderErrorBody_ObservedProductionShapes(t *testing.T) {
	tests := []struct {
		name        string
		body        []byte
		status      int
		contentType string
		wantCode    herr.Code
		wantKind    string
	}{
		{
			name:        "usage-limit JSON keeps its provider code",
			body:        []byte(`{"error":{"type":"usage_limit_reached","message":"You've hit your usage limit."}}`),
			status:      http.StatusTooManyRequests,
			contentType: "application/json",
			wantCode:    "usage_limit_reached",
			wantKind:    "json",
		},
		{
			name:        "message-only invalid-model JSON gets a stable HTTP reason",
			body:        []byte(`{"detail":"The provided model identifier is invalid."}`),
			status:      http.StatusBadRequest,
			contentType: "application/json",
			wantCode:    "upstream_bad_request",
			wantKind:    "json",
		},
		{
			// The gateway forwards a Bedrock refusal under Bedrock's status and
			// exception name, with no handled-error marker.
			name:        "Bedrock refusal forwarded by the gateway keeps the exception name",
			body:        []byte(`{"error":{"type":"ValidationException","code":"ValidationException","message":"Expected toolResult blocks at messages.2.content for the following Ids: call_b2","meta":{"status":400,"provider":"bedrock"}}}`),
			status:      http.StatusBadRequest,
			contentType: "application/json",
			wantCode:    "ValidationException",
			wantKind:    "json",
		},
		{
			name:        "plain proxy 502",
			body:        []byte("error code: 502"),
			status:      http.StatusBadGateway,
			contentType: "application/json",
			wantCode:    "upstream_unavailable",
			wantKind:    "text",
		},
		{
			name:        "Cloudflare interstitial mislabeled as JSON",
			body:        []byte("<!doctype html><html><head><title>Sign in</title></head></html>"),
			status:      http.StatusForbidden,
			contentType: "application/json",
			wantCode:    "upstream_forbidden",
			wantKind:    "html",
		},
		{
			name:        "binary upstream body",
			body:        []byte{0x1f, 0x8b, 0xff, 0xfe},
			status:      http.StatusBadGateway,
			contentType: "application/json",
			wantCode:    "upstream_unavailable",
			wantKind:    "binary",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			e := decodeProviderErrorBody(tt.body, tt.status, tt.contentType)
			if e.Code != llmUpstreamErrorCode {
				t.Fatalf("code = %q, want %q", e.Code, llmUpstreamErrorCode)
			}
			if got := handledReasonCode(t, e); got != tt.wantCode {
				t.Errorf("reason = %q, want %q", got, tt.wantCode)
			}
			if got := e.Meta["body_kind"]; got != tt.wantKind {
				t.Errorf("body_kind = %v, want %q", got, tt.wantKind)
			}
			if got := e.Meta["http_status"]; got != tt.status {
				t.Errorf("http_status = %v, want %d", got, tt.status)
			}
			if _, ok := e.Meta["message"]; ok {
				t.Error("provider prose must not enter handled-error metadata")
			}
		})
	}
}

// @scenario "Only a marked LangWatch envelope is trusted as a handled error"
func TestDecodeLLMErrorBody_TrustsOnlyMarkedHandledEnvelopes(t *testing.T) {
	t.Run("preserves a marked gateway envelope", func(t *testing.T) {
		body := []byte(`{"error":{"type":"missing_model","code":"missing_model","message":"Choose a model.","meta":{"fault":"customer"}}}`)
		e, typed := decodeLLMErrorBody(body, upstreamResponse{
			handledCode: "missing_model",
			status:      http.StatusBadRequest,
			contentType: "application/json",
		})
		if !typed {
			t.Fatal("gateway herr envelope was not recognized")
		}
		if e.Code != "missing_model" || e.Meta["message"] != "Choose a model." {
			t.Fatalf("decoded envelope = %#v", e)
		}
	})

	t.Run("trusts the marker even when the body will not parse", func(t *testing.T) {
		// A gzip-garbled or transport-truncated body still carries the
		// gateway-minted marker header; the marker is stronger evidence of
		// provenance than a body shape that happens not to parse.
		garbled := []byte{0x1f, 0x8b, 0xff, 0xfe, 0x00, 0x01}
		e, typed := decodeLLMErrorBody(garbled, upstreamResponse{
			handledCode: "missing_model",
			status:      http.StatusBadRequest,
			contentType: "application/json",
		})
		if !typed {
			t.Fatal("a marked response must be trusted even with an unparseable body")
		}
		if e.Code != "missing_model" {
			t.Errorf("code = %q, want missing_model", e.Code)
		}
		if _, ok := e.Meta["message"]; ok {
			t.Error("an unparseable body has no message to carry")
		}
	})

	t.Run("normalizes an unmarked provider lookalike", func(t *testing.T) {
		body := []byte(`{"error":{"type":"invalid_api_key","code":"invalid_api_key","message":"Incorrect API key: sk-proj-do-not-expose"}}`)
		for _, marker := range []string{"", "different_code"} {
			e, typed := decodeLLMErrorBody(body, upstreamResponse{
				handledCode: marker,
				status:      http.StatusUnauthorized,
				contentType: "application/json",
			})
			if typed {
				t.Fatalf("marker %q made provider JSON a trusted gateway envelope", marker)
			}
			if got := handledReasonCode(t, e); got != "invalid_api_key" {
				t.Errorf("reason = %q, want invalid_api_key", got)
			}
			if _, ok := e.Meta["message"]; ok {
				t.Error("untrusted provider prose entered handled metadata")
			}
		}
	})
}

// @scenario "Upstream-relayed prose is scrubbed from marked provider_error envelopes"
func TestLLMProxy_ScrubsUpstreamRelayedProseFromMarkedEnvelopes(t *testing.T) {
	newGateway := func(status int, body string, handledCode string) *httptest.Server {
		return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set(herr.HandledErrorHeader, handledCode)
			w.WriteHeader(status)
			_, _ = io.WriteString(w, body)
		}))
	}

	t.Run("when a marked provider_error envelope carries upstream text", func(t *testing.T) {
		secret := "sk-proj-do-not-record"
		body := `{"error":{"type":"provider_error","code":"provider_error","message":"upstream said: ` + secret + `"}}`
		gateway := newGateway(http.StatusBadGateway, body, "provider_error")
		defer gateway.Close()

		relay := startRelay(t)
		token, _ := relay.Register(WorkerInfo{ConversationID: "c", GatewayBaseURL: gateway.URL, LLMVirtualKey: "vk"})
		relay.SetTurnContext(token, turnContext(), "")

		resp, err := http.Post(relay.LLMBaseURLFor(token)+"/chat/completions", "application/json", strings.NewReader(`{}`))
		if err != nil {
			t.Fatalf("proxied LLM call: %v", err)
		}
		_, _ = io.Copy(io.Discard, resp.Body)
		resp.Body.Close()

		e, ok := relay.LastLLMError(token)
		if !ok {
			t.Fatal("LastLLMError must expose the captured herr")
		}
		if e.Code != "provider_error" {
			t.Fatalf("captured code = %q, want provider_error", e.Code)
		}
		if msg, ok := e.Meta["message"]; ok {
			t.Errorf("upstream-relayed message survived scrub: %v", msg)
		}
		if _, ok := e.Meta["http_status"]; !ok {
			t.Error("http_status must survive the scrub")
		}
	})

	t.Run("when a marked missing_model envelope keeps its message", func(t *testing.T) {
		body := `{"error":{"type":"missing_model","code":"missing_model","message":"Choose a model."}}`
		gateway := newGateway(http.StatusBadRequest, body, "missing_model")
		defer gateway.Close()

		relay := startRelay(t)
		token, _ := relay.Register(WorkerInfo{ConversationID: "c", GatewayBaseURL: gateway.URL, LLMVirtualKey: "vk"})
		relay.SetTurnContext(token, turnContext(), "")

		resp, err := http.Post(relay.LLMBaseURLFor(token)+"/chat/completions", "application/json", strings.NewReader(`{}`))
		if err != nil {
			t.Fatalf("proxied LLM call: %v", err)
		}
		_, _ = io.Copy(io.Discard, resp.Body)
		resp.Body.Close()

		e, ok := relay.LastLLMError(token)
		if !ok {
			t.Fatal("LastLLMError must expose the captured herr")
		}
		if e.Meta["message"] != "Choose a model." {
			t.Errorf("captured message = %v, want the gateway's own copy preserved", e.Meta["message"])
		}
	})
}

// @scenario "Upstream-relayed prose is scrubbed from nested attempt reasons too"
func TestLLMProxy_ScrubsUpstreamRelayedProseAtEveryDepth(t *testing.T) {
	// A chain_exhausted envelope's own sentence is harmless — it says the
	// chain ran out. What each provider actually said, including the key an
	// invalid-credential rejection quotes back at us, is one level down in
	// the per-attempt reasons. Scrubbing only the root keeps exactly the
	// sentences worth scrubbing.
	const firstKey = "sk-proj-NOT-A-REAL-KEY-ONE"
	const secondKey = "sk-ant-NOT-A-REAL-KEY-TWO"
	body := `{"error":{"type":"chain_exhausted","code":"chain_exhausted",` +
		`"message":"every credential in the chain failed",` +
		`"reasons":[` +
		`{"type":"provider_error","code":"provider_error","message":"Incorrect API key provided: ` + firstKey + `",` +
		`"reasons":[{"type":"rate_limited","code":"rate_limited","message":"and again for ` + secondKey + `"}]},` +
		`{"type":"provider_timeout","code":"provider_timeout","message":"upstream took too long"}` +
		`]}}`

	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set(herr.HandledErrorHeader, "chain_exhausted")
		w.WriteHeader(http.StatusBadGateway)
		_, _ = io.WriteString(w, body)
	}))
	defer gateway.Close()

	relay := startRelay(t)
	token, _ := relay.Register(WorkerInfo{ConversationID: "c", GatewayBaseURL: gateway.URL, LLMVirtualKey: "vk"})
	relay.SetTurnContext(token, turnContext(), "")

	resp, err := http.Post(relay.LLMBaseURLFor(token)+"/chat/completions", "application/json", strings.NewReader(`{}`))
	if err != nil {
		t.Fatalf("proxied LLM call: %v", err)
	}
	_, _ = io.Copy(io.Discard, resp.Body)
	resp.Body.Close()

	e, ok := relay.LastLLMError(token)
	if !ok {
		t.Fatal("LastLLMError must expose the captured herr")
	}

	var codes []herr.Code
	var walk func(herr.E, int)
	walk = func(node herr.E, depth int) {
		codes = append(codes, node.Code)
		if msg, ok := node.Meta["message"]; ok {
			t.Errorf("relayed message survived at depth %d under %q: %v", depth, node.Code, msg)
		}
		for _, reason := range node.Reasons {
			if nested, ok := reason.(herr.E); ok {
				walk(nested, depth+1)
			}
		}
	}
	walk(e, 0)

	// The typed chain is the whole reason the envelope is worth keeping, so
	// dropping prose must not cost the codes a client branches on.
	want := []herr.Code{"chain_exhausted", "provider_error", "rate_limited", "provider_timeout"}
	if len(codes) != len(want) {
		t.Fatalf("walked codes = %v, want %v", codes, want)
	}
	for i, code := range want {
		if codes[i] != code {
			t.Errorf("code at %d = %q, want %q", i, codes[i], code)
		}
	}

	// Belt and braces against a future capture path that stringifies the
	// whole error: neither fake key may appear anywhere in it.
	rendered := fmt.Sprintf("%+v", e)
	for _, key := range []string{firstKey, secondKey} {
		if strings.Contains(rendered, key) {
			t.Errorf("captured error still renders %q", key)
		}
	}
}

// @scenario "The gateway's provider header rides into an untyped capture"
func TestLLMProxy_CapturesProviderIdentityOnUntypedFailures(t *testing.T) {
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("X-LangWatch-Provider", "anthropic")
		w.WriteHeader(http.StatusBadGateway)
		_, _ = io.WriteString(w, `{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}`)
	}))
	defer gateway.Close()

	relay := startRelay(t)
	token, _ := relay.Register(WorkerInfo{ConversationID: "c", GatewayBaseURL: gateway.URL, LLMVirtualKey: "vk"})
	relay.SetTurnContext(token, turnContext(), "")

	resp, err := http.Post(relay.LLMBaseURLFor(token)+"/chat/completions", "application/json", strings.NewReader(`{}`))
	if err != nil {
		t.Fatalf("proxied LLM call: %v", err)
	}
	_, _ = io.Copy(io.Discard, resp.Body)
	resp.Body.Close()

	e, ok := relay.LastLLMError(token)
	if !ok {
		t.Fatal("LastLLMError must expose the captured herr")
	}
	if e.Meta["provider"] != "anthropic" {
		t.Errorf("captured provider = %v, want anthropic", e.Meta["provider"])
	}
}

// @scenario "A stripped or mismatched marker on an envelope-shaped body is diagnosable"
func TestLLMProxy_WarnsWhenMarkerLooksStripped(t *testing.T) {
	// The exact herr wire shape (code == type, non-empty message) with NO
	// marker header at all — the mid-rollout failure mode this guards.
	body := `{"error":{"type":"no_provider_configured","code":"no_provider_configured","message":"no model provider configured"}}`
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		_, _ = io.WriteString(w, body)
	}))
	defer gateway.Close()

	core, logs := observer.New(zapcore.DebugLevel)
	relay, err := New(clog.Set(context.Background(), zap.New(core)), Options{})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = relay.Shutdown(ctx)
	})

	token, _ := relay.Register(WorkerInfo{ConversationID: "c", GatewayBaseURL: gateway.URL, LLMVirtualKey: "vk"})
	resp, err := http.Post(relay.LLMBaseURLFor(token)+"/chat/completions", "application/json", strings.NewReader(`{}`))
	if err != nil {
		t.Fatalf("proxied LLM call: %v", err)
	}
	_, _ = io.Copy(io.Discard, resp.Body)
	resp.Body.Close()

	entries := logs.FilterMessage("otelrelay llm handled-error marker missing or mismatched").All()
	if len(entries) != 1 {
		t.Fatalf("marker-mismatch warning logged %d times, want 1", len(entries))
	}
	fields := entries[0].ContextMap()
	if fields["body_code"] != "no_provider_configured" {
		t.Errorf("body_code = %v, want no_provider_configured", fields["body_code"])
	}
	if fields["marker"] != "" {
		t.Errorf("marker = %v, want empty (no header sent)", fields["marker"])
	}
}

// @scenario "A stripped or mismatched marker on an envelope-shaped body is diagnosable"
func TestLLMProxy_DoesNotWarnForOrdinaryProviderBodies(t *testing.T) {
	// Real provider prose (Anthropic's credit-balance body) coincidentally
	// sets type == code sometimes, but never carries a marker at all in a
	// way that should read as "stripped" — there is nothing to strip from a
	// body the gateway never authored. Covered here mainly so the warning
	// does not become log noise on every ordinary provider failure.
	body := `{"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low."}}`
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		_, _ = io.WriteString(w, body)
	}))
	defer gateway.Close()

	core, logs := observer.New(zapcore.DebugLevel)
	relay, err := New(clog.Set(context.Background(), zap.New(core)), Options{})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = relay.Shutdown(ctx)
	})

	token, _ := relay.Register(WorkerInfo{ConversationID: "c", GatewayBaseURL: gateway.URL, LLMVirtualKey: "vk"})
	resp, err := http.Post(relay.LLMBaseURLFor(token)+"/chat/completions", "application/json", strings.NewReader(`{}`))
	if err != nil {
		t.Fatalf("proxied LLM call: %v", err)
	}
	_, _ = io.Copy(io.Discard, resp.Body)
	resp.Body.Close()

	entries := logs.FilterMessage("otelrelay llm handled-error marker missing or mismatched").All()
	if len(entries) != 0 {
		t.Errorf("marker-mismatch warning logged %d times for ordinary provider prose, want 0", len(entries))
	}
}

// @scenario "Untrusted provider prose never enters relay logs"
func TestLLMProxy_LogsOnlyTheHandledClassification(t *testing.T) {
	secret := "sk-proj-do-not-record"
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = io.WriteString(w, `{"error":{"type":"invalid_request_error","code":"invalid_api_key","message":"Incorrect API key provided: `+secret+`"}}`)
	}))
	defer gateway.Close()

	core, logs := observer.New(zapcore.DebugLevel)
	relay, err := New(clog.Set(context.Background(), zap.New(core)), Options{})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = relay.Shutdown(ctx)
	})

	token, _ := relay.Register(WorkerInfo{ConversationID: "c", GatewayBaseURL: gateway.URL, LLMVirtualKey: "vk"})
	resp, err := http.Post(relay.LLMBaseURLFor(token)+"/chat/completions", "application/json", strings.NewReader(`{}`))
	if err != nil {
		t.Fatalf("proxied LLM call: %v", err)
	}
	_, _ = io.Copy(io.Discard, resp.Body)
	_ = resp.Body.Close()

	normalized := logs.FilterMessage("otelrelay llm error normalized as handled upstream error").All()
	if len(normalized) != 1 {
		t.Fatalf("normalization logged %d times, want 1", len(normalized))
	}
	fields := normalized[0].ContextMap()
	if fields["upstream_code"] != "invalid_api_key" || fields["body_kind"] != "json" {
		t.Errorf("safe fields = %#v", fields)
	}
	for _, forbidden := range []string{"upstream_message", "raw_body_snippet", "html_title", "html_excerpt"} {
		if _, ok := fields[forbidden]; ok {
			t.Errorf("unsafe field %q was logged", forbidden)
		}
	}

	// The two checks above only look at the fields the normalization log line
	// is documented to carry. Scan every entry the relay logged for this call
	// — message and every context value — so a secret introduced through a
	// different field or a different log line still fails this test.
	for _, entry := range logs.All() {
		if strings.Contains(entry.Message, secret) {
			t.Errorf("secret leaked in log message %q", entry.Message)
		}
		for key, value := range entry.ContextMap() {
			if strings.Contains(fmt.Sprint(value), secret) {
				t.Errorf("secret leaked in log field %q: %v", key, value)
			}
		}
	}
}

func reasonCodes(e herr.E) []herr.Code {
	codes := make([]herr.Code, 0, len(e.Reasons))
	for _, reason := range e.Reasons {
		if nested, ok := reason.(herr.E); ok {
			codes = append(codes, nested.Code)
		}
	}
	return codes
}

// @scenario "A spent balance or a refused key a provider names only in prose rides as a typed reason"
func TestDecodeProviderErrorBody_NamesTheAccountCause(t *testing.T) {
	tests := []struct {
		name   string
		body   string
		status int
		want   []herr.Code
	}{
		{
			name:   "Anthropic spent balance",
			body:   `{"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API."}}`,
			status: http.StatusBadRequest,
			want:   []herr.Code{"invalid_request_error", ErrProviderOutOfCredit},
		},
		{
			name:   "OpenAI quota",
			body:   `{"error":{"type":"insufficient_quota","code":"insufficient_quota","message":"redacted"}}`,
			status: http.StatusTooManyRequests,
			want:   []herr.Code{"insufficient_quota", ErrProviderOutOfCredit},
		},
		{
			name:   "Gemini invalid key on a 400",
			body:   `{"error":{"code":400,"status":"INVALID_ARGUMENT","message":"redacted","details":[{"reason":"API_KEY_INVALID"}]}}`,
			status: http.StatusBadRequest,
			want:   []herr.Code{"INVALID_ARGUMENT", ErrProviderKeyRejected},
		},
		{
			name:   "Anthropic request-shape refusal names no account cause",
			body:   `{"type":"error","error":{"type":"invalid_request_error","message":"thinking.type.enabled is not supported for this model."}}`,
			status: http.StatusBadRequest,
			want:   []herr.Code{"invalid_request_error"},
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			e := decodeProviderErrorBody([]byte(tc.body), tc.status, "application/json")
			if got := reasonCodes(e); !slices.Equal(got, tc.want) {
				t.Fatalf("reasons = %v, want %v", got, tc.want)
			}
			if _, ok := e.Meta["message"]; ok {
				t.Error("provider prose must not enter handled-error metadata")
			}
		})
	}
}

// @scenario "A refused credential in a dialect the client does not know still reads as a credential to check"
func TestDecodeProviderErrorBody_RefusedCredentialAlsoCarriesTheStatusReason(t *testing.T) {
	tests := []struct {
		name   string
		body   string
		status int
		want   []herr.Code
	}{
		{
			name:   "Bedrock wrong secret",
			body:   `{"error":{"type":"InvalidSignatureException","code":"InvalidSignatureException","message":"redacted"}}`,
			status: http.StatusForbidden,
			want:   []herr.Code{"InvalidSignatureException", "upstream_forbidden"},
		},
		{
			name:   "Bedrock unknown access key",
			body:   `{"error":{"type":"UnrecognizedClientException","code":"UnrecognizedClientException","message":"redacted"}}`,
			status: http.StatusForbidden,
			want:   []herr.Code{"UnrecognizedClientException", "upstream_forbidden"},
		},
		{
			name:   "OpenAI 401 with a broad type and no code",
			body:   `{"error":{"type":"invalid_request_error","code":null,"message":"redacted"}}`,
			status: http.StatusUnauthorized,
			want:   []herr.Code{"invalid_request_error", "upstream_unauthorized"},
		},
		{
			name:   "Gemini 403",
			body:   `{"error":{"code":403,"status":"PERMISSION_DENIED","message":"redacted"}}`,
			status: http.StatusForbidden,
			want:   []herr.Code{"PERMISSION_DENIED", "upstream_forbidden"},
		},
		{
			name:   "a body with no discriminant keeps the status reason once",
			body:   `{"message":"redacted"}`,
			status: http.StatusForbidden,
			want:   []herr.Code{"upstream_forbidden"},
		},
		{
			name:   "any other status carries only the provider's code",
			body:   `{"error":{"type":"ValidationException","code":"ValidationException","message":"redacted"}}`,
			status: http.StatusBadRequest,
			want:   []herr.Code{"ValidationException"},
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			e := decodeProviderErrorBody([]byte(tc.body), tc.status, "application/json")

			if got := reasonCodes(e); !slices.Equal(got, tc.want) {
				t.Fatalf("reasons = %v, want %v", got, tc.want)
			}
		})
	}
}

// @scenario "A missing model behind the gateway's generic provider error still reads as a missing model"
func TestDecodeProviderErrorBody_GatewayGenericEnvelopeKeepsStatusReason(t *testing.T) {
	body := []byte(`{"error":{"type":"provider_error","code":"provider_error","message":"upstream failed"}}`)

	t.Run("when the provider answered 404", func(t *testing.T) {
		e := decodeProviderErrorBody(body, http.StatusNotFound, "application/json")
		got := reasonCodes(e)
		want := []herr.Code{"provider_error", "upstream_not_found"}
		if !slices.Equal(got, want) {
			t.Fatalf("reasons = %v, want %v", got, want)
		}
	})

	t.Run("when the provider answered 401", func(t *testing.T) {
		e := decodeProviderErrorBody(body, http.StatusUnauthorized, "application/json")
		got := reasonCodes(e)
		want := []herr.Code{"provider_error", "upstream_unauthorized"}
		if !slices.Equal(got, want) {
			t.Fatalf("reasons = %v, want %v", got, want)
		}
	})

	t.Run("when a provider's own code rides the body", func(t *testing.T) {
		quota := []byte(`{"error":{"type":"insufficient_quota","code":"insufficient_quota"}}`)
		e := decodeProviderErrorBody(quota, http.StatusNotFound, "application/json")
		if got := reasonCodes(e); len(got) == 0 || got[0] != "insufficient_quota" || slices.Contains(got, "upstream_not_found") {
			t.Fatalf("reasons = %v, want insufficient_quota without a status reason", got)
		}
	})
}

// Bedrock's answer for a model AWS retired, as the gateway forwards it.
const bedrockEndOfLifeMessage = "This model version has reached the end of its life. Please refer to the AWS documentation for more details."

func TestDecodeProviderErrorBody_NamesARetiredModel(t *testing.T) {
	tests := []struct {
		name string
		body string
		want []herr.Code
	}{
		{
			name: "the gateway's generic envelope around Bedrock's message",
			body: `{"error":{"type":"provider_error","code":"provider_error","message":"` + bedrockEndOfLifeMessage + `","meta":{"status":404,"provider":"bedrock"}}}`,
			want: []herr.Code{"provider_error", "upstream_not_found", ErrProviderModelRetired},
		},
		{
			name: "Bedrock's native body",
			body: `{"message":"` + bedrockEndOfLifeMessage + `"}`,
			want: []herr.Code{"upstream_not_found", ErrProviderModelRetired},
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			e := decodeProviderErrorBody([]byte(tc.body), http.StatusNotFound, "application/json")
			if got := reasonCodes(e); !slices.Equal(got, tc.want) {
				t.Fatalf("reasons = %v, want %v", got, tc.want)
			}
			if _, ok := e.Meta["message"]; ok {
				t.Error("provider prose must not enter handled-error metadata")
			}
		})
	}
}
