package providers

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/services/aigateway/domain"
	"github.com/tidwall/gjson"
)

// An Anthropic credential with a base-URL override must not dispatch to
// api.anthropic.com. Bifrost's Anthropic key has no per-key URL slot and
// provider config is resolved by provider key alone, so the gateway derives
// a per-endpoint custom provider key (base provider Anthropic) whose config
// carries the URL. Deterministic derivation matters: bifrost caches one
// worker pool per provider key, so the same endpoint must always map to the
// same key.
//
// Spec: specs/ai-gateway/custom-provider-base-url.feature
func TestMapProvider_AnthropicBaseURLDerivesCompatProvider(t *testing.T) {
	withURL := domain.Credential{
		ProviderID: domain.ProviderAnthropic,
		APIKey:     "sk-ant",
		Extra:      map[string]string{"base_url": "http://vllm:8000"},
	}

	got := mapProvider(withURL)
	if got == bfschemas.Anthropic {
		t.Fatal("anthropic cred with base_url must not map to the stock Anthropic provider")
	}
	if !strings.HasPrefix(string(got), anthropicCompatPrefix) {
		t.Fatalf("provider key = %q, want prefix %q", got, anthropicCompatPrefix)
	}

	if again := mapProvider(withURL); again != got {
		t.Fatalf("same endpoint must derive the same provider key: %q != %q", again, got)
	}

	otherURL := withURL
	otherURL.Extra = map[string]string{"base_url": "http://other:9000"}
	if other := mapProvider(otherURL); other == got {
		t.Fatalf("different endpoints must not share a provider key: both %q", got)
	}

	litellmStyle := withURL
	litellmStyle.Extra = map[string]string{"api_base": "http://vllm:8000"}
	if alias := mapProvider(litellmStyle); alias != got {
		t.Fatalf("api_base alias must derive the same key as base_url: %q != %q", alias, got)
	}

	noURL := domain.Credential{ProviderID: domain.ProviderAnthropic, APIKey: "sk-ant"}
	if plain := mapProvider(noURL); plain != bfschemas.Anthropic {
		t.Fatalf("anthropic cred without base_url = %q, want stock Anthropic", plain)
	}
}

// GetConfigForProvider is where bifrost picks up the endpoint: the derived
// key must resolve to a config with base provider Anthropic and the
// normalized base URL, on top of the gateway-wide network settings.
//
// Spec: specs/ai-gateway/custom-provider-base-url.feature
func TestGetConfigForProvider_AnthropicCompatCarriesBaseURL(t *testing.T) {
	reg := newAnthropicCompatRegistry(anthropicCompatMaxEndpoints)
	provider := reg.register(domain.Credential{
		ProviderID: domain.ProviderAnthropic,
		APIKey:     "sk-ant",
		// Conventional "/v1" suffix: Bifrost's Anthropic provider appends
		// the full "/v1/messages" path itself, so the suffix must be
		// stripped or requests land on ".../v1/v1/messages".
		Extra: map[string]string{"base_url": "http://vllm:8000/v1"},
	})

	cfg, err := (&account{anthropicCompat: reg}).GetConfigForProvider(provider)
	if err != nil {
		t.Fatalf("GetConfigForProvider(%q) error: %v", provider, err)
	}
	if cfg.CustomProviderConfig == nil {
		t.Fatal("CustomProviderConfig is nil: bifrost cannot resolve the base provider type without it")
	}
	if cfg.CustomProviderConfig.BaseProviderType != bfschemas.Anthropic {
		t.Fatalf("BaseProviderType = %q, want Anthropic", cfg.CustomProviderConfig.BaseProviderType)
	}
	if cfg.CustomProviderConfig.IsKeyLess {
		t.Fatal("IsKeyLess = true for a credential with an API key; bifrost would skip key selection and drop the key")
	}
	if cfg.NetworkConfig.BaseURL != "http://vllm:8000" {
		t.Fatalf("NetworkConfig.BaseURL = %q, want normalized URL without /v1 suffix", cfg.NetworkConfig.BaseURL)
	}
	if cfg.NetworkConfig.DefaultRequestTimeoutInSeconds != 14*60 {
		t.Fatalf("DefaultRequestTimeoutInSeconds = %d, want the gateway-wide 14m ceiling", cfg.NetworkConfig.DefaultRequestTimeoutInSeconds)
	}
	// The gateway sizes these pools itself. Leaving them at zero would let
	// bifrost's CheckAndSetDefaults fill in 1000 workers per endpoint.
	if cfg.ConcurrencyAndBufferSize.Concurrency != anthropicCompatConcurrency {
		t.Fatalf("Concurrency = %d, want the gateway's per-endpoint pool size %d", cfg.ConcurrencyAndBufferSize.Concurrency, anthropicCompatConcurrency)
	}
	if cfg.ConcurrencyAndBufferSize.BufferSize != anthropicCompatBufferSize {
		t.Fatalf("BufferSize = %d, want the gateway's per-endpoint queue size %d", cfg.ConcurrencyAndBufferSize.BufferSize, anthropicCompatBufferSize)
	}
}

// Self-hosted Anthropic-compatible servers commonly run unauthenticated.
// Bifrost's key selection filters out empty-value keys for base provider
// Anthropic and fails the dispatch, so a credential without an API key must
// produce a keyless custom provider (key selection skipped entirely) — and
// a distinct provider key, since keyless-ness lives on the provider config.
//
// Spec: specs/ai-gateway/custom-provider-base-url.feature
func TestGetConfigForProvider_AnthropicCompatKeylessWhenNoAPIKey(t *testing.T) {
	withKey := domain.Credential{
		ProviderID: domain.ProviderAnthropic,
		APIKey:     "sk-ant",
		Extra:      map[string]string{"base_url": "http://vllm:8000"},
	}
	withoutKey := withKey
	withoutKey.APIKey = ""

	reg := newAnthropicCompatRegistry(anthropicCompatMaxEndpoints)
	keyedProvider := reg.register(withKey)
	keylessProvider := reg.register(withoutKey)
	if keyedProvider == keylessProvider {
		t.Fatal("keyed and keyless creds for the same endpoint must not share a provider key: the keyless flag lives on the provider config")
	}

	cfg, err := (&account{anthropicCompat: reg}).GetConfigForProvider(keylessProvider)
	if err != nil {
		t.Fatalf("GetConfigForProvider(%q) error: %v", keylessProvider, err)
	}
	if cfg.CustomProviderConfig == nil || !cfg.CustomProviderConfig.IsKeyLess {
		t.Fatal("credential without an API key must produce IsKeyLess=true, or bifrost's key selection rejects the empty key")
	}
}

// A compat-prefixed provider key that was never registered has no endpoint
// to dial — surfacing a config error beats silently dispatching to
// api.anthropic.com. Holds for an empty registry and for an account built
// without one.
func TestGetConfigForProvider_UnregisteredAnthropicCompatKeyErrors(t *testing.T) {
	unknown := bfschemas.ModelProvider(anthropicCompatPrefix + "deadbeefdeadbeef")

	reg := newAnthropicCompatRegistry(anthropicCompatMaxEndpoints)
	if _, err := (&account{anthropicCompat: reg}).GetConfigForProvider(unknown); err == nil {
		t.Fatal("unregistered compat provider key must error, not fall through to a URL-less config")
	}
	if _, err := (&account{}).GetConfigForProvider(unknown); err == nil {
		t.Fatal("account without a registry must error for compat keys, not panic or fall through")
	}
}

// The registry is what keeps endpoint rotation from leaking bifrost worker
// pools: it must stay at its capacity, evict the least-recently-dispatched
// endpoint first (a dispatch refreshes recency), report every eviction so
// the provider behind the key can be torn down, and accept an evicted
// endpoint back as if it were new.
//
// Spec: specs/ai-gateway/custom-provider-base-url.feature
func TestAnthropicCompatRegistry_EvictsLeastRecentlyDispatchedBeyondCap(t *testing.T) {
	credFor := func(url string) domain.Credential {
		return domain.Credential{
			ProviderID: domain.ProviderAnthropic,
			APIKey:     "sk-ant",
			Extra:      map[string]string{"base_url": url},
		}
	}

	var evicted []bfschemas.ModelProvider
	reg := newAnthropicCompatRegistry(2)
	reg.onEvict = func(key bfschemas.ModelProvider) { evicted = append(evicted, key) }

	keyA := reg.register(credFor("http://a:8000"))
	keyB := reg.register(credFor("http://b:8000"))
	if len(evicted) != 0 {
		t.Fatalf("no eviction expected at capacity, got %v", evicted)
	}

	// Dispatching to A again must refresh its recency: the next overflow
	// evicts B, not A.
	reg.register(credFor("http://a:8000"))
	keyC := reg.register(credFor("http://c:8000"))
	if len(evicted) != 1 || evicted[0] != keyB {
		t.Fatalf("evicted = %v, want exactly [%q] (least recently dispatched)", evicted, keyB)
	}
	if _, ok := reg.lookup(string(keyB)); ok {
		t.Fatal("evicted endpoint must not resolve")
	}
	for _, key := range []bfschemas.ModelProvider{keyA, keyC} {
		if _, ok := reg.lookup(string(key)); !ok {
			t.Fatalf("retained endpoint %q must still resolve", key)
		}
	}

	// An evicted endpoint re-registers cleanly, displacing the now-oldest.
	if again := reg.register(credFor("http://b:8000")); again != keyB {
		t.Fatalf("re-registered endpoint derived %q, want the original key %q", again, keyB)
	}
	if len(evicted) != 2 || evicted[1] != keyA {
		t.Fatalf("evicted = %v, want [%q %q]", evicted, keyB, keyA)
	}
}

// End-to-end through a real bifrost instance: the derived provider key must
// make bifrost lazily create an Anthropic-based custom provider pointed at
// the credential's endpoint, and the /v1/messages raw-forward path must
// deliver the inbound body there unchanged and hand back the server's native
// response bytes. This is the proof the registry → GetConfigForProvider →
// provider-creation chain actually holds together, which the config-shape
// tests above cannot give.
//
// Spec: specs/ai-gateway/custom-provider-base-url.feature
func TestDispatch_MessagesReachesAnthropicCompatEndpoint(t *testing.T) {
	const inboundBody = `{"model":"claude-sonnet-5","max_tokens":32,"messages":[{"role":"user","content":"hi"}]}`
	const upstreamResponse = `{"id":"msg_test","type":"message","role":"assistant","model":"claude-sonnet-5","content":[{"type":"text","text":"hello from vllm"}],"stop_reason":"end_turn","usage":{"input_tokens":3,"output_tokens":5}}`

	var captured struct {
		path   string
		apiKey string
		body   string
		hit    bool
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		captured.hit = true
		captured.path = r.URL.Path
		captured.apiKey = r.Header.Get("x-api-key")
		captured.body = string(body)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(upstreamResponse))
	}))
	defer srv.Close()

	router, err := NewBifrostRouter(context.Background(), BifrostOptions{Logger: zap.NewNop(), InitialPoolSize: 10})
	if err != nil {
		t.Fatalf("NewBifrostRouter: %v", err)
	}
	defer router.Close()

	cred := domain.Credential{
		ID:         "mp-ant-compat",
		ProviderID: domain.ProviderAnthropic,
		APIKey:     "sk-local",
		Extra:      map[string]string{"base_url": srv.URL},
	}
	resp, err := router.Dispatch(context.Background(), &domain.Request{
		Type:  domain.RequestTypeMessages,
		Model: "claude-sonnet-5",
		Body:  []byte(inboundBody),
	}, cred)
	if err != nil {
		t.Fatalf("Dispatch returned error: %v", err)
	}

	if !captured.hit {
		t.Fatal("test server was never hit — the base URL override did not take effect")
	}
	if captured.path != "/v1/messages" {
		t.Fatalf("upstream path = %q, want /v1/messages", captured.path)
	}
	if captured.apiKey != "sk-local" {
		t.Fatalf("upstream x-api-key = %q, want the credential's API key", captured.apiKey)
	}
	if captured.body != inboundBody {
		t.Fatalf("upstream body was not forwarded unchanged:\n got: %s\nwant: %s", captured.body, inboundBody)
	}
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", resp.StatusCode)
	}
	if string(resp.Body) != upstreamResponse {
		t.Fatalf("response body was not the server's native bytes:\n got: %s\nwant: %s", resp.Body, upstreamResponse)
	}
}

// A non-streaming /v1/messages body with a computer_20250124 tool used to
// skip the beta-header probe that ChatCompletion runs, so the upstream
// request left without anthropic-beta. The raw lane must still keep
// output_config.effort, which the ChatCompletion raw-body path strips on
// Claude 5.5 models it does not recognize.
func TestDispatch_MessagesRawInfersComputerUseBetaAndKeepsEffort(t *testing.T) {
	const model = "claude-sonnet-5-5"
	const inboundBody = `{"model":"` + model + `","max_tokens":32,"thinking":{"type":"adaptive"},"output_config":{"effort":"high"},"messages":[{"role":"user","content":"hi"}],"tools":[{"type":"computer_20250124","name":"computer","display_width_px":1024,"display_height_px":768}]}`
	const upstreamResponse = `{"id":"msg_test","type":"message","role":"assistant","model":"` + model + `","content":[{"type":"text","text":"ok"}],"stop_reason":"end_turn","usage":{"input_tokens":3,"output_tokens":1}}`

	var captured struct {
		beta string
		body []byte
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		captured.beta = r.Header.Get("anthropic-beta")
		captured.body, _ = io.ReadAll(r.Body)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(upstreamResponse))
	}))
	defer srv.Close()

	router, err := NewBifrostRouter(context.Background(), BifrostOptions{Logger: zap.NewNop(), InitialPoolSize: 10})
	if err != nil {
		t.Fatalf("NewBifrostRouter: %v", err)
	}
	defer router.Close()

	_, err = router.Dispatch(context.Background(), &domain.Request{
		Type:  domain.RequestTypeMessages,
		Model: model,
		Body:  []byte(inboundBody),
	}, domain.Credential{
		ID:         "mp-ant-beta",
		ProviderID: domain.ProviderAnthropic,
		APIKey:     "sk-local",
		Extra:      map[string]string{"base_url": srv.URL},
	})
	if err != nil {
		t.Fatalf("Dispatch returned error: %v", err)
	}
	if captured.beta != "computer-use-2025-01-24" {
		t.Fatalf("anthropic-beta = %q, want computer-use-2025-01-24", captured.beta)
	}
	if got := gjson.GetBytes(captured.body, "output_config.effort").String(); got != "high" {
		t.Fatalf("output_config.effort = %q, want high (body %s)", got, captured.body)
	}
	if got := gjson.GetBytes(captured.body, "tools.0.type").String(); got != "computer_20250124" {
		t.Fatalf("tools.0.type = %q, want computer_20250124", got)
	}
}

// Streaming sibling of the dispatch test above, keyless: DispatchStream
// must reach the configured endpoint's /v1/messages, send no x-api-key
// (unauthenticated self-hosted server), and forward the server's native
// Anthropic SSE frames byte-for-byte — Anthropic SDK clients Zod-validate
// every event and reject any reshaped chunk.
//
// Spec: specs/ai-gateway/custom-provider-base-url.feature
func TestDispatchStream_MessagesStreamsFromKeylessAnthropicCompatEndpoint(t *testing.T) {
	const sseBody = "event: message_start\n" +
		`data: {"type":"message_start","message":{"id":"msg_1","type":"message","role":"assistant","content":[],"model":"qwen3-14b","usage":{"input_tokens":3,"output_tokens":0}}}` + "\n\n" +
		"event: content_block_delta\n" +
		`data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"hi"},"index":0}` + "\n\n" +
		"event: message_stop\n" +
		`data: {"type":"message_stop"}` + "\n\n"

	var captured struct {
		path      string
		apiKey    string
		hasAPIKey bool
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		captured.path = r.URL.Path
		captured.apiKey = r.Header.Get("x-api-key")
		_, captured.hasAPIKey = r.Header["X-Api-Key"]
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = w.Write([]byte(sseBody))
	}))
	defer srv.Close()

	router, err := NewBifrostRouter(context.Background(), BifrostOptions{Logger: zap.NewNop(), InitialPoolSize: 10})
	if err != nil {
		t.Fatalf("NewBifrostRouter: %v", err)
	}
	defer router.Close()

	iter, err := router.DispatchStream(context.Background(), &domain.Request{
		Type:  domain.RequestTypeMessages,
		Model: "claude-sonnet-5",
		Body:  []byte(`{"model":"claude-sonnet-5","max_tokens":16,"stream":true,"messages":[{"role":"user","content":"hi"}]}`),
	}, domain.Credential{
		ID:         "mp-ant-keyless",
		ProviderID: domain.ProviderAnthropic,
		// No APIKey: unauthenticated self-hosted server.
		Extra: map[string]string{"base_url": srv.URL},
	})
	if err != nil {
		t.Fatalf("DispatchStream returned error: %v", err)
	}
	defer func() { _ = iter.Close() }()

	var received []byte
	for iter.Next(context.Background()) {
		received = append(received, iter.Chunk()...)
	}
	if iterErr := iter.Err(); iterErr != nil {
		t.Fatalf("stream iterator error: %v", iterErr)
	}

	if captured.path != "/v1/messages" {
		t.Fatalf("upstream path = %q, want /v1/messages", captured.path)
	}
	if captured.hasAPIKey || captured.apiKey != "" {
		t.Fatalf("x-api-key = %q sent for a keyless credential, want no header", captured.apiKey)
	}
	if string(received) != sseBody {
		t.Fatalf("SSE frames were not forwarded byte-for-byte:\n got: %q\nwant: %q", received, sseBody)
	}
}

// Endpoint rotation end-to-end: when an endpoint ages out of the bounded
// registry, the bifrost provider behind it (worker pool + queue) must be
// torn down — that is the resource-leak fix — and a later dispatch to the
// same endpoint must transparently re-register it and succeed. Exercises
// the full evict → RemoveProvider → lazy re-creation cycle against a real
// bifrost instance.
//
// Spec: specs/ai-gateway/custom-provider-base-url.feature
func TestDispatch_EvictedAnthropicCompatEndpointRecoversOnNextDispatch(t *testing.T) {
	const upstreamResponse = `{"id":"msg_test","type":"message","role":"assistant","model":"claude-sonnet-5","content":[{"type":"text","text":"ok"}],"stop_reason":"end_turn","usage":{"input_tokens":3,"output_tokens":1}}`

	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(upstreamResponse))
	}))
	defer srv.Close()

	router, err := NewBifrostRouter(context.Background(), BifrostOptions{Logger: zap.NewNop(), InitialPoolSize: 10})
	if err != nil {
		t.Fatalf("NewBifrostRouter: %v", err)
	}
	defer router.Close()

	cred := domain.Credential{
		ID:         "mp-ant-rotate",
		ProviderID: domain.ProviderAnthropic,
		APIKey:     "sk-local",
		Extra:      map[string]string{"base_url": srv.URL},
	}
	req := &domain.Request{
		Type:  domain.RequestTypeMessages,
		Model: "claude-sonnet-5",
		Body:  []byte(`{"model":"claude-sonnet-5","max_tokens":8,"messages":[{"role":"user","content":"hi"}]}`),
	}
	if _, err := router.Dispatch(context.Background(), req, cred); err != nil {
		t.Fatalf("initial Dispatch returned error: %v", err)
	}
	if got := hits.Load(); got != 1 {
		t.Fatalf("upstream hits after initial dispatch = %d, want 1", got)
	}
	key := anthropicCompatProviderKey(cred)

	// Rotate through enough other endpoints to push this one past the
	// registry capacity: it becomes the least-recently-dispatched entry
	// and gets evicted on the final insert.
	for i := 0; i < anthropicCompatMaxEndpoints; i++ {
		router.anthropicCompat.register(domain.Credential{
			ProviderID: domain.ProviderAnthropic,
			APIKey:     "sk-rotated",
			Extra:      map[string]string{"base_url": fmt.Sprintf("http://rotated-%d:8000", i)},
		})
	}
	if _, ok := router.anthropicCompat.lookup(string(key)); ok {
		t.Fatal("endpoint should have been evicted after rotating past the registry capacity")
	}

	// Teardown is asynchronous (RemoveProvider drains in-flight work);
	// wait until the provider behind the evicted key is gone. With the
	// registry entry evicted, GetProviderByKey cannot lazily re-create it.
	deadline := time.Now().Add(10 * time.Second)
	for router.bf.GetProviderByKey(key) != nil {
		if time.Now().After(deadline) {
			t.Fatal("bifrost provider behind the evicted endpoint was never torn down")
		}
		time.Sleep(10 * time.Millisecond)
	}

	// Dispatching to the evicted endpoint again must re-register it and
	// lazily re-create the provider — rotation must never strand an
	// endpoint that comes back into use.
	if _, err := router.Dispatch(context.Background(), req, cred); err != nil {
		t.Fatalf("Dispatch after eviction returned error: %v", err)
	}
	if got := hits.Load(); got != 2 {
		t.Fatalf("upstream hits after re-dispatch = %d, want 2", got)
	}
}

// Eviction schedules the provider teardown on its own goroutine, so a
// dispatch to the same endpoint can land between the eviction and the
// teardown running. Tearing the provider down then closes the queue that
// dispatch is about to use and bifrost answers those requests with "provider
// is shutting down", so a re-registered endpoint must cancel its own pending
// teardown.
//
// Spec: specs/ai-gateway/custom-provider-base-url.feature
func TestAnthropicCompatRegistry_ReRegisteredEndpointCancelsPendingTeardown(t *testing.T) {
	credFor := func(url string) domain.Credential {
		return domain.Credential{
			ProviderID: domain.ProviderAnthropic,
			APIKey:     "sk-ant",
			Extra:      map[string]string{"base_url": url},
		}
	}

	var evicted []bfschemas.ModelProvider
	reg := newAnthropicCompatRegistry(1)
	reg.onEvict = func(key bfschemas.ModelProvider) { evicted = append(evicted, key) }

	keyA := reg.register(credFor("http://a:8000"))
	reg.register(credFor("http://b:8000"))
	if len(evicted) != 1 || evicted[0] != keyA {
		t.Fatalf("evicted = %v, want [%q]", evicted, keyA)
	}

	// A dispatch beats the teardown goroutine to the endpoint.
	if again := reg.register(credFor("http://a:8000")); again != keyA {
		t.Fatalf("re-registered endpoint derived %q, want %q", again, keyA)
	}

	var released []bfschemas.ModelProvider
	record := func(key bfschemas.ModelProvider) { released = append(released, key) }
	reg.releaseEvicted(keyA, record)
	if len(released) != 0 {
		t.Fatalf("released = %v, want none: the endpoint is live again and its provider is serving the dispatch that re-registered it", released)
	}

	// An endpoint that stays evicted is still torn down.
	stale := evicted[len(evicted)-1]
	if stale == keyA {
		t.Fatalf("re-registration should have evicted the other endpoint, got %q", stale)
	}
	reg.releaseEvicted(stale, record)
	if len(released) != 1 || released[0] != stale {
		t.Fatalf("released = %v, want [%q]", released, stale)
	}
}

// Unlike the OpenAI-compat path, where every customer endpoint shares the one
// VLLM provider, each compat endpoint gets its own bifrost worker pool. On
// bifrost's own defaults that is 1000 goroutines per endpoint, so at the
// registry's capacity customer configuration alone would add ~32k goroutines
// to the process. The gateway sizes these pools itself; this is the guard
// that a config change cannot silently restore the defaults.
//
// Spec: specs/ai-gateway/custom-provider-base-url.feature
func TestDispatch_AnthropicCompatEndpointPoolIsBounded(t *testing.T) {
	const upstreamResponse = `{"id":"msg_test","type":"message","role":"assistant","model":"claude-sonnet-5","content":[{"type":"text","text":"ok"}],"stop_reason":"end_turn","usage":{"input_tokens":3,"output_tokens":1}}`

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(upstreamResponse))
	}))
	defer srv.Close()

	router, err := NewBifrostRouter(context.Background(), BifrostOptions{Logger: zap.NewNop(), InitialPoolSize: 10})
	if err != nil {
		t.Fatalf("NewBifrostRouter: %v", err)
	}
	defer router.Close()

	before := runtime.NumGoroutine()
	if _, err := router.Dispatch(context.Background(), &domain.Request{
		Type:  domain.RequestTypeMessages,
		Model: "claude-sonnet-5",
		Body:  []byte(`{"model":"claude-sonnet-5","max_tokens":8,"messages":[{"role":"user","content":"hi"}]}`),
	}, domain.Credential{
		ID:         "mp-ant-pool",
		ProviderID: domain.ProviderAnthropic,
		APIKey:     "sk-local",
		Extra:      map[string]string{"base_url": srv.URL},
	}); err != nil {
		t.Fatalf("Dispatch returned error: %v", err)
	}

	// Generous headroom over the pool size: the check that matters is that
	// this stays nowhere near bifrost's 1000-worker default, and a tight
	// bound would only make the test flaky against unrelated goroutines the
	// process happens to start while this one runs.
	const ceiling = anthropicCompatConcurrency + 256
	if grew := runtime.NumGoroutine() - before; grew > ceiling {
		t.Fatalf("first dispatch to a compat endpoint grew the process by %d goroutines, want at most %d", grew, ceiling)
	}
}

// The derived custom provider key reaches credentialToBifrostKey as-is; it
// must take the plain-API-key path (x-api-key header), not grow a
// VLLMKeyConfig — the endpoint URL rides on the provider config, not the key.
func TestCredentialToBifrostKey_AnthropicCompatUsesPlainAPIKey(t *testing.T) {
	cred := domain.Credential{
		ID:         "mp-ant",
		ProviderID: domain.ProviderAnthropic,
		APIKey:     "sk-ant",
		Extra:      map[string]string{"base_url": "http://vllm:8000"},
	}
	key := credentialToBifrostKey(cred, mapProvider(cred), nil)

	if key.Value.Val != "sk-ant" {
		t.Fatalf("key.Value = %q, want the credential's API key", key.Value.Val)
	}
	if key.VLLMKeyConfig != nil {
		t.Fatal("VLLMKeyConfig must stay nil: the endpoint rides on the provider config, not the key")
	}
}
