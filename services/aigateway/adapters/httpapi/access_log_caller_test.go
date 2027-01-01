package httpapi

// Spec: specs/ai-gateway/error-observability.feature

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap"
	"go.uber.org/zap/zaptest/observer"

	"github.com/langwatch/langwatch/pkg/clog"
	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/app"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

type callerAuth struct{ bundle *domain.Bundle }

func (c callerAuth) Resolve(ctx context.Context, _ domain.PresentedKey) (*domain.Bundle, error) {
	if c.bundle == nil {
		return nil, herr.New(ctx, domain.ErrInvalidAPIKey, nil)
	}
	return c.bundle, nil
}

type noModels struct{ app.ProviderRouter }

func (noModels) ListModels(
	context.Context, []domain.Credential,
) ([]domain.Model, []domain.ModelDiscoveryGap, error) {
	return nil, nil, nil
}

const presentedSecret = "vk-lw-secretsecretsecretsecret"

// completedCall sends one call through the router the service serves and answers
// its status and the fields of its access log line.
func completedCall(t *testing.T, bundle *domain.Bundle) (int, map[string]any) {
	t.Helper()
	core, logs := observer.New(zap.InfoLevel)
	router := NewRouter(RouterDeps{
		App:    app.New(app.WithAuth(callerAuth{bundle}), app.WithProviders(noModels{})),
		Logger: zap.NewNop(),
	})
	req := httptest.NewRequest(http.MethodGet, "/v1/models", nil)
	req.Header.Set("Authorization", "Bearer "+presentedSecret)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req.WithContext(clog.Set(req.Context(), zap.New(core))))

	completed := logs.FilterMessage("request_completed").All()
	require.Len(t, completed, 1)
	return rec.Code, completed[0].ContextMap()
}

// @scenario "The access log of a successful request names the virtual key"
func TestAccessLogOfASuccessfulCallNamesTheCaller(t *testing.T) {
	status, fields := completedCall(t, &domain.Bundle{
		VirtualKeyID: "vk_1", ProjectID: "project_1", OrganizationID: "organization_1",
	})

	require.Equal(t, http.StatusOK, status)
	assert.Equal(t, "vk_1", fields["virtual_key_id"])
	assert.Equal(t, "project_1", fields["project_id"])
	assert.Equal(t, "organization_1", fields["organization_id"])
	assert.NotContains(t, fmt.Sprint(fields), presentedSecret, "the key itself is never logged")
}

func TestAccessLogLeavesOutAnIdTheKeyDoesNotHave(t *testing.T) {
	_, fields := completedCall(t, &domain.Bundle{
		VirtualKeyID: "vk_1", OrganizationID: "organization_1",
	})

	assert.Equal(t, "vk_1", fields["virtual_key_id"])
	assert.NotContains(t, fields, "project_id")
}

// @scenario "The access log of a request with an unknown key names nobody"
func TestAccessLogOfARefusedKeyNamesNobody(t *testing.T) {
	status, fields := completedCall(t, nil)

	require.Equal(t, http.StatusUnauthorized, status)
	for _, name := range []string{"virtual_key_id", "project_id", "organization_id"} {
		assert.NotContains(t, fields, name)
	}
}
