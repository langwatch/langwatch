package app

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/adapters/ratelimit"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Guards specs/ai-gateway/models-safety-rate-limit.feature.

func appWithModelsOrgLimit(t *testing.T, hosted HostedServices, rpm int) *App {
	t.Helper()
	limiter, err := ratelimit.New(ratelimit.Options{})
	require.NoError(t, err)
	return New(
		WithHostedServices(hosted),
		WithModelsOrgLimit(limiter, rpm),
		WithLogger(zap.NewNop()),
	)
}

func modelsKeyBundle(orgID, projectID string) *domain.Bundle {
	b := testBundle()
	b.LangWatchModelsOnly = true
	b.VirtualKeyID = "vk_" + projectID
	b.OrganizationID = orgID
	b.ProjectID = projectID
	return b
}

func piiDetect(ctx context.Context, a *App, b *domain.Bundle) error {
	_, err := a.CallHostedService(ctx, b, HostedCall{
		Operation: domain.HostedModelsPIIDetect,
		Body:      []byte(`{"text":"call me on 555 0100"}`),
	})
	return err
}

// @scenario "calls within the limit are served"
func TestModelsOrgLimit_CallsWithinTheLimit_AreServed(t *testing.T) {
	hosted := &recordingHostedServices{}
	a := appWithModelsOrgLimit(t, hosted, 3)
	b := modelsKeyBundle("org_a", "proj_1")

	for range 3 {
		require.NoError(t, piiDetect(context.Background(), a, b))
	}
	assert.Len(t, hosted.calls, 3)
}

// @scenario "a call over the limit is refused with 429 rate_limited before it reaches the models"
func TestModelsOrgLimit_CallOverTheLimit_IsRefusedBeforeTheModels(t *testing.T) {
	hosted := &recordingHostedServices{}
	a := appWithModelsOrgLimit(t, hosted, 3)
	b := modelsKeyBundle("org_a", "proj_1")
	for range 3 {
		require.NoError(t, piiDetect(context.Background(), a, b))
	}

	err := piiDetect(context.Background(), a, b)

	require.ErrorIs(t, err, domain.ErrRateLimited)
	assert.Contains(t, err.Error(), "3 requests per minute")
	var refusal herr.E
	require.ErrorAs(t, err, &refusal)
	assert.True(t, refusal.Retryable, "the limit refills, so the refusal is safe to retry")
	assert.Empty(t, refusal.Reasons, "the limiter's own error is not the caller's business")
	assert.Len(t, hosted.calls, 3, "the refused call never reaches the models door, so it is not charged")
}

// @scenario "the limit is shared by every project, not counted per key"
func TestModelsOrgLimit_CountsTheOrganisation_NotTheKey(t *testing.T) {
	hosted := &recordingHostedServices{}
	a := appWithModelsOrgLimit(t, hosted, 3)
	first, second := modelsKeyBundle("org_a", "proj_1"), modelsKeyBundle("org_a", "proj_2")
	require.NoError(t, piiDetect(context.Background(), a, first))
	require.NoError(t, piiDetect(context.Background(), a, second))
	require.NoError(t, piiDetect(context.Background(), a, first))

	require.ErrorIs(t, piiDetect(context.Background(), a, second), domain.ErrRateLimited)
	require.NoError(t, piiDetect(context.Background(), a, modelsKeyBundle("org_b", "proj_9")))
}

// @scenario "the limit applies only to LangWatch models calls"
func TestModelsOrgLimit_AtTheLimit_OtherHostedCallsAreServed(t *testing.T) {
	hosted := &recordingHostedServices{}
	a := appWithModelsOrgLimit(t, hosted, 1)
	b := modelsKeyBundle("org_a", "proj_1")
	require.NoError(t, piiDetect(context.Background(), a, b))
	require.ErrorIs(t, piiDetect(context.Background(), a, b), domain.ErrRateLimited)
	virtualKey := testBundle()
	virtualKey.OrganizationID = "org_a"

	_, err := a.CallHostedService(context.Background(), virtualKey, HostedCall{
		Operation: domain.HostedInstantEvalsClassify,
		Body:      []byte(`{"text":"hello"}`),
	})

	require.NoError(t, err)
	assert.Len(t, hosted.calls, 2)
}

// @scenario "a limit of 0 turns the safety limit off"
func TestModelsOrgLimit_Zero_TurnsTheLimitOff(t *testing.T) {
	hosted := &recordingHostedServices{}
	a := appWithModelsOrgLimit(t, hosted, 0)
	b := modelsKeyBundle("org_a", "proj_1")

	for range 10 {
		require.NoError(t, piiDetect(context.Background(), a, b))
	}
	assert.Len(t, hosted.calls, 10)
}
