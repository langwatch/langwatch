package app

import (
	"bytes"
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Spec: specs/ai-gateway/langwatch-models-catalogue.feature. A connected
// install's licence token is not a LangWatch key: its langwatch/<model> chat
// still forwards to the managed slot under the upstream model's own name.
//
// @scenario "A self-hosted install's managed model call is unchanged"
func TestHandleChat_LicenceToken_LangWatchModelStillForwardsToTheManagedSlot(t *testing.T) {
	var attempted []string
	var forwardedModel string
	provider := &mockProvider{
		dispatchFn: func(_ context.Context, req *domain.Request, cred domain.Credential) (*domain.Response, error) {
			attempted = append(attempted, cred.ID)
			if req.Resolved != nil {
				forwardedModel = req.Resolved.ModelID
			}
			return successResponse(), nil
		},
	}
	bundle := testBundle(managedSlot())
	bundle.ConnectServices = []string{domain.ConnectServiceManagedModels}
	application := New(WithProviders(provider), WithModels(spellingModels()), WithLogger(zap.NewNop()))

	_, err := application.HandleChat(context.Background(), bundle,
		bytes.NewReader([]byte(`{"model":"langwatch/gpt-5-mini","messages":[]}`)), "langwatch/gpt-5-mini")

	require.NoError(t, err)
	assert.False(t, bundle.LangWatchModelsOnly)
	assert.Equal(t, []string{"langwatch_managed"}, attempted)
	assert.Equal(t, "gpt-5-mini", forwardedModel, "rated at the gpt-5-mini price as today")
}
