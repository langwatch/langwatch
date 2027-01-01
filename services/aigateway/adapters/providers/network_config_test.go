package providers

import (
	"context"
	"testing"
	"time"

	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap"
)

// @scenario "Upstream requests get a 14 minute timeout for every provider"
func TestGetConfigForProviderSetsFourteenMinuteRequestTimeout(t *testing.T) {
	a := &account{}
	// 14*60 is intentionally an independent literal, not the exported
	// constant: this pins the BEHAVIOR (14 minutes) so a fat-fingered
	// constant fails here instead of self-verifying.
	for _, provider := range []bfschemas.ModelProvider{bfschemas.OpenAI, bfschemas.Anthropic, bfschemas.Bedrock} {
		cfg, err := a.GetConfigForProvider(provider)
		require.NoError(t, err)
		assert.Equal(t, 14*60, cfg.NetworkConfig.DefaultRequestTimeoutInSeconds,
			"provider %s must get the gateway-wide 14m timeout, not bifrost's 30s default", provider)
	}
}

// @scenario "Streaming responses tolerate long gaps between chunks"
func TestGetConfigForProviderAlignsStreamIdleTimeout(t *testing.T) {
	a := &account{}
	cfg, err := a.GetConfigForProvider(bfschemas.OpenAI)
	require.NoError(t, err)
	assert.Equal(t, 14*60, cfg.NetworkConfig.StreamIdleTimeoutInSeconds,
		"per-chunk idle timeout must match the request ceiling; the 60s default kills reasoning-model streams that think before the first token")
	// CheckAndSetDefaults must still fill the knobs we don't pin.
	assert.NotZero(t, cfg.ConcurrencyAndBufferSize.Concurrency)
	assert.NotZero(t, cfg.NetworkConfig.RetryBackoffInitial)
}

// @scenario "Direct embedding requests share the same ceiling"
func TestVoyageClientSharesTimeoutCeiling(t *testing.T) {
	// The contract here is the relationship: the direct Voyage client uses
	// the same ceiling as the routed providers. The absolute 14m value is
	// pinned by the request-timeout tests above with independent literals.
	assert.Equal(t, ProviderRequestTimeoutSeconds*time.Second, newVoyageClient(customerEndpointPolicy{}).Timeout)
}

// @scenario "A provider on a private address is dispatched to only when the egress policy admits its host"
func TestEveryProviderConnectsThroughTheEgressPolicy(t *testing.T) {
	cases := []struct {
		name      string
		opts      BifrostOptions
		wantAllow bool
	}{
		{name: "guard off", opts: BifrostOptions{BlockLocalHTTPCalls: false}, wantAllow: true},
		{name: "guard on, host allowlisted", opts: BifrostOptions{BlockLocalHTTPCalls: true, AllowedEndpointHosts: []string{"llm-proxy.internal"}}, wantAllow: true},
		{name: "guard on without allowlist", opts: BifrostOptions{BlockLocalHTTPCalls: true}, wantAllow: false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			tc.opts.Logger = zap.NewNop()
			router, err := NewBifrostRouter(context.Background(), tc.opts)
			require.NoError(t, err)
			t.Cleanup(router.Close)

			a := &account{egressProxy: router.egressProxy}
			for _, provider := range []bfschemas.ModelProvider{bfschemas.VLLM, bfschemas.OpenAI, bfschemas.Anthropic} {
				cfg, err := a.GetConfigForProvider(provider)
				require.NoError(t, err)
				require.NotNil(t, cfg.ProxyConfig, "provider %s must dial through the egress proxy", provider)
				assert.Equal(t, router.egressProxy.URL(), cfg.ProxyConfig.URL.GetValue(), "provider %s", provider)
			}
			err = router.endpointPolicy.egress.CheckDial("10.0.0.5:443", "llm-proxy.internal")
			if tc.wantAllow {
				assert.NoError(t, err)
			} else {
				assert.Error(t, err)
			}
		})
	}
}
