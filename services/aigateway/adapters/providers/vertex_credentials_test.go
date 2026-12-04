package providers

import (
	"encoding/json"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

func vertexCredential(t *testing.T, fields map[string]any, drop ...string) domain.Credential {
	t.Helper()
	key := map[string]any{
		"type":         "service_account",
		"project_id":   "acme-ai",
		"private_key":  "-----BEGIN PRIVATE KEY-----\nMIIB\n-----END PRIVATE KEY-----\n",
		"client_email": "gateway@acme-ai.iam.gserviceaccount.com",
		"token_uri":    "https://oauth2.googleapis.com/token",
	}
	for name, value := range fields {
		key[name] = value
	}
	for _, name := range drop {
		delete(key, name)
	}
	raw, err := json.Marshal(key)
	require.NoError(t, err)
	return domain.Credential{
		ProviderID: domain.ProviderVertex,
		Extra: map[string]string{
			"auth_credentials": string(raw),
			"project_id":       "acme-ai",
			"region":           "us-central1",
		},
	}
}

// @scenario "A Vertex credential that is not a service account key is refused before dispatch"
func TestVertexCredentialMustBeAServiceAccountKey(t *testing.T) {
	t.Parallel()

	for _, test := range []struct {
		name      string
		fields    map[string]any
		drop      string
		wantError bool
	}{
		{name: "service account key"},
		{name: "legacy Google token endpoint", fields: map[string]any{"token_uri": "https://accounts.google.com/o/oauth2/token"}},
		{name: "no token endpoint", drop: "token_uri"},
		{name: "authorized user", fields: map[string]any{"type": "authorized_user"}, wantError: true},
		{name: "external account", fields: map[string]any{"type": "external_account"}, wantError: true},
		{name: "impersonated service account", fields: map[string]any{"type": "impersonated_service_account"}, wantError: true},
		{name: "missing type", drop: "type", wantError: true},
		{name: "other token endpoint", fields: map[string]any{"token_uri": "https://tokens.example.com/token"}, wantError: true},
		{name: "empty token endpoint", fields: map[string]any{"token_uri": ""}, wantError: true},
		{name: "null token endpoint", fields: map[string]any{"token_uri": nil}, wantError: true},
		{name: "OAuth client file", fields: map[string]any{"installed": map[string]any{"client_id": "1"}}, wantError: true},
		{name: "OAuth web client file", fields: map[string]any{"web": map[string]any{"client_id": "1"}}, wantError: true},
	} {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()
			cred := vertexCredential(t, test.fields, test.drop)

			err := validateVertexServiceAccountKey(cred.Extra["auth_credentials"])
			if test.wantError {
				require.Error(t, err)
				return
			}
			require.NoError(t, err)
		})
	}
}

// @scenario "A Vertex credential that is not a service account key is refused before dispatch"
func TestVertexCredentialTokenEndpointIsReadOnce(t *testing.T) {
	t.Parallel()
	raw := `{"type":"service_account","token_uri":"https://tokens.example.com/token","token_uri":null}`

	require.Error(t, validateVertexServiceAccountKey(raw))
}

// @scenario "A Vertex credential that is not a service account key is refused before dispatch"
func TestDispatchRefusesAVertexCredentialThatIsNotAServiceAccountKey(t *testing.T) {
	t.Parallel()
	router := &BifrostRouter{endpointPolicy: newCustomerEndpointPolicy(true, false, nil)}
	cred := vertexCredential(t, map[string]any{"type": "authorized_user"})
	req := &domain.Request{Type: domain.RequestTypeChat, Model: "vertex_ai/gemini-2.5-flash"}

	_, err := router.Dispatch(t.Context(), req, cred)
	require.Error(t, err)
	assert.True(t, herr.IsCode(err, domain.ErrBadRequest))

	_, err = router.DispatchStream(t.Context(), req, cred)
	require.Error(t, err)
	assert.True(t, herr.IsCode(err, domain.ErrBadRequest))
}
