package providers

import (
	"context"
	"net/netip"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

func TestARelayedGoogleSocketFollowsTheEndpointPolicy(t *testing.T) {
	t.Parallel()
	router, err := NewBifrostRouter(context.Background(), BifrostOptions{
		Logger: zap.NewNop(), InitialPoolSize: 10, RequireHTTPSCustomerEndpoints: true,
		lookup: func(context.Context, string) ([]netip.Addr, error) {
			return []netip.Addr{netip.MustParseAddr("8.8.8.8")}, nil
		},
	})
	require.NoError(t, err)
	for endpoint, allowed := range map[string]bool{
		"": true, "https://google.acme.example": true, "http://google.acme.example": false,
	} {
		err := router.CheckVoiceCredential(context.Background(), domain.Credential{
			ProviderID: domain.ProviderGemini, APIKey: "google-key", Extra: map[string]string{"base_url": endpoint},
		})
		if allowed {
			require.NoError(t, err, endpoint)
			continue
		}
		require.Error(t, err, endpoint)
		assert.True(t, herr.IsCode(err, domain.ErrBadRequest), endpoint)
	}
}
