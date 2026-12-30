package providers

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Spec: specs/model-providers/mistral-provider.feature

// @scenario "A Mistral credential without a base URL dials the EU endpoint"
func TestDispatch_MistralWithoutBaseURLDialsEUEndpoint(t *testing.T) {
	var (
		mu       sync.Mutex
		dialed   []string
		proxyHit = make(chan struct{}, 1)
	)
	// Every outbound connection goes through this proxy, so the CONNECT
	// target is the host bifrost dialed. It refuses the tunnel: no request
	// leaves the machine.
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		dialed = append(dialed, r.Host)
		mu.Unlock()
		select {
		case proxyHit <- struct{}{}:
		default:
		}
		http.Error(w, "tunnel refused by test proxy", http.StatusBadGateway)
	}))
	defer proxy.Close()
	t.Setenv("LW_GATEWAY_OUTBOUND_PROXY", proxy.URL)

	router, err := NewBifrostRouter(context.Background(), BifrostOptions{Logger: zap.NewNop(), InitialPoolSize: 10})
	if err != nil {
		t.Fatalf("NewBifrostRouter: %v", err)
	}
	defer router.Close()

	cred := domain.Credential{ID: "mp-mistral-eu", ProviderID: domain.ProviderMistral, APIKey: "mistral-test-key"}
	_, _ = router.Dispatch(context.Background(), &domain.Request{
		Type:     domain.RequestTypeChat,
		Model:    "mistral-5-nano",
		Resolved: &domain.ResolvedModel{ModelID: "mistral-5-nano", ProviderID: domain.ProviderMistral},
		Body:     []byte(`{"model":"mistral-5-nano","messages":[{"role":"user","content":"hi"}]}`),
	}, cred)

	select {
	case <-proxyHit:
	default:
		t.Fatal("the dispatch never reached the outbound proxy")
	}
	mu.Lock()
	defer mu.Unlock()
	for _, host := range dialed {
		if host != "api.eu.mistral.ai:443" {
			t.Fatalf("dialed %q, want only api.eu.mistral.ai:443 (all: %v)", host, dialed)
		}
	}
}

// @scenario "A Mistral credential with a base URL reaches that host instead"
func TestDispatch_MistralBaseURLOverrideReachesThatHost(t *testing.T) {
	const upstreamResponse = `{"id":"cmpl-1","object":"chat.completion","created":1,"model":"mistral-5-nano","choices":[{"index":0,"message":{"role":"assistant","content":"bonjour"},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":2,"total_tokens":5}}`
	var captured struct {
		path, auth, body string
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		captured.path = r.URL.Path
		captured.auth = r.Header.Get("Authorization")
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
		ID:         "mp-mistral-override",
		ProviderID: domain.ProviderMistral,
		APIKey:     "mistral-test-key",
		Extra:      map[string]string{"base_url": srv.URL + "/v1"},
	}
	resp, err := router.Dispatch(context.Background(), &domain.Request{
		Type:     domain.RequestTypeChat,
		Model:    "mistral-5-nano",
		Resolved: &domain.ResolvedModel{ModelID: "mistral-5-nano", ProviderID: domain.ProviderMistral},
		Body:     []byte(`{"model":"mistral-5-nano","messages":[{"role":"user","content":"hi"}]}`),
	}, cred)
	if err != nil {
		t.Fatalf("Dispatch: %v", err)
	}
	if resp.StatusCode != http.StatusOK || !strings.Contains(string(resp.Body), "bonjour") {
		t.Fatalf("status %d body %s", resp.StatusCode, resp.Body)
	}
	if captured.path != "/v1/chat/completions" {
		t.Fatalf("upstream path = %q, want /v1/chat/completions", captured.path)
	}
	if captured.auth != "Bearer mistral-test-key" {
		t.Fatalf("upstream Authorization = %q, want the credential's key", captured.auth)
	}
	if !strings.Contains(captured.body, `"mistral-5-nano"`) {
		t.Fatalf("upstream body lost the model id: %s", captured.body)
	}
}

func TestMapProvider_Mistral(t *testing.T) {
	plain := domain.Credential{ID: "a", ProviderID: domain.ProviderMistral, APIKey: "k"}
	if got := mapProvider(plain); got != bfschemas.Mistral {
		t.Fatalf("mapProvider(no base URL) = %q, want %q", got, bfschemas.Mistral)
	}
	override := domain.Credential{ID: "b", ProviderID: domain.ProviderMistral, APIKey: "k", Extra: map[string]string{"base_url": "https://api.mistral.ai/v1"}}
	if got := mapProvider(override); got != bfschemas.VLLM {
		t.Fatalf("mapProvider(base URL) = %q, want the openai-compatible %q route", got, bfschemas.VLLM)
	}
	key := credentialToBifrostKey(override, bfschemas.VLLM, nil)
	if key.VLLMKeyConfig == nil || key.VLLMKeyConfig.URL.GetValue() != "https://api.mistral.ai" {
		t.Fatalf("override key URL = %+v, want https://api.mistral.ai", key.VLLMKeyConfig)
	}
}

func TestGetConfigForProvider_MistralDefaultsToEUEndpoint(t *testing.T) {
	cfg, err := (&account{}).GetConfigForProvider(bfschemas.Mistral)
	if err != nil {
		t.Fatalf("GetConfigForProvider: %v", err)
	}
	if cfg.NetworkConfig.BaseURL != "https://api.eu.mistral.ai" {
		t.Fatalf("BaseURL = %q, want https://api.eu.mistral.ai", cfg.NetworkConfig.BaseURL)
	}
}
