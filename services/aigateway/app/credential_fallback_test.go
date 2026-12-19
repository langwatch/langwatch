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

type rejection struct{ credentialID, provider string }

type rejectionRecorder struct {
	discardMetrics
	rejected []rejection
}

func (r *rejectionRecorder) RecordCredentialRejected(credentialID, provider string) {
	r.rejected = append(r.rejected, rejection{credentialID, provider})
}

func twoCredentialBundle() *domain.Bundle {
	bundle := testBundle(
		domain.Credential{ID: "cred-stale", ProviderID: domain.ProviderOpenAI, APIKey: "sk-stale"},
		domain.Credential{ID: "cred-fresh", ProviderID: domain.ProviderOpenAI, APIKey: "sk-fresh"},
	)
	bundle.Config.Fallback.MaxAttempts = 2
	return bundle
}

// tokenInvalidated is the raw-forward shape of OpenAI refusing a revoked key.
func tokenInvalidated() *domain.Response {
	return &domain.Response{
		StatusCode: 401,
		Body:       []byte(`{"error":{"message":"Your authentication token has been invalidated.","type":"invalid_request_error","code":"token_invalidated"}}`),
	}
}

// @scenario "A credential the provider rejects falls through to the next one in the chain"
func TestHandleChat_RejectedCredentialFallsThroughToTheNextOne(t *testing.T) {
	var dialed []string
	provider := &mockProvider{
		dispatchFn: func(_ context.Context, _ *domain.Request, cred domain.Credential) (*domain.Response, error) {
			dialed = append(dialed, cred.ID)
			if cred.ID == "cred-stale" {
				return tokenInvalidated(), nil
			}
			return successResponse(), nil
		},
	}
	metrics := &rejectionRecorder{}
	application := New(WithProviders(provider), WithLogger(zap.NewNop()), WithMetrics(metrics))

	result, err := application.HandleChat(context.Background(), twoCredentialBundle(), bytes.NewReader(testBody()), "gpt-4")

	require.NoError(t, err)
	assert.Equal(t, []string{"cred-stale", "cred-fresh"}, dialed)
	assert.Equal(t, 1, result.Meta.FallbackCount)
	assert.Equal(t, []rejection{{"cred-stale", string(domain.ProviderOpenAI)}}, metrics.rejected)
}

// @scenario "Every credential rejected returns the last provider's error"
func TestHandleChat_EveryCredentialRejectedReturnsTheLastError(t *testing.T) {
	var dialed []string
	provider := &mockProvider{
		dispatchFn: func(_ context.Context, _ *domain.Request, cred domain.Credential) (*domain.Response, error) {
			dialed = append(dialed, cred.ID)
			return nil, &domain.UpstreamError{StatusCode: 401, ErrorCode: "invalid_api_key", Message: cred.ID}
		},
	}
	metrics := &rejectionRecorder{}
	application := New(WithProviders(provider), WithLogger(zap.NewNop()), WithMetrics(metrics))

	_, err := application.HandleChat(context.Background(), twoCredentialBundle(), bytes.NewReader(testBody()), "gpt-4")

	require.Error(t, err)
	assert.Equal(t, []string{"cred-stale", "cred-fresh"}, dialed)
	var ue *domain.UpstreamError
	require.ErrorAs(t, err, &ue)
	assert.Equal(t, 401, ue.StatusCode)
	assert.Equal(t, "cred-fresh", ue.Message, "the caller reads the last provider's verdict")
	assert.Len(t, metrics.rejected, 2)
}

// @scenario "A request the client made invalid does not fall through"
func TestHandleChat_ClientValidationErrorDoesNotFallThrough(t *testing.T) {
	var dialed []string
	provider := &mockProvider{
		dispatchFn: func(_ context.Context, _ *domain.Request, cred domain.Credential) (*domain.Response, error) {
			dialed = append(dialed, cred.ID)
			return nil, &domain.UpstreamError{StatusCode: 400, ErrorType: "invalid_request_error", ErrorCode: "invalid_value"}
		},
	}
	metrics := &rejectionRecorder{}
	application := New(WithProviders(provider), WithLogger(zap.NewNop()), WithMetrics(metrics))

	_, err := application.HandleChat(context.Background(), twoCredentialBundle(), bytes.NewReader(testBody()), "gpt-4")

	require.Error(t, err)
	assert.Equal(t, []string{"cred-stale"}, dialed)
	var ue *domain.UpstreamError
	require.ErrorAs(t, err, &ue)
	assert.Equal(t, 400, ue.StatusCode)
	assert.Empty(t, metrics.rejected)
}
