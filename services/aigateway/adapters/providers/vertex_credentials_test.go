package providers

import (
	"encoding/json"
	"testing"

	bfschemas "github.com/maximhq/bifrost/core/schemas"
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

const studioServiceAccountKey = `{"type":"service_account","project_id":"acme-ai","client_email":"studio@acme-ai.iam.gserviceaccount.com","token_uri":"https://oauth2.googleapis.com/token"}`

// @scenario "Studio and workflow calls to Vertex AI use the provider's saved service account key"
func TestVertexKeyCarriesTheSavedServiceAccountKeyFromEveryRoute(t *testing.T) {
	t.Parallel()

	for _, test := range []struct {
		name string
		cred domain.Credential
	}{
		{name: "control plane", cred: domain.Credential{
			ProviderID: domain.ProviderVertex,
			Extra:      map[string]string{"auth_credentials": studioServiceAccountKey, "project_id": "acme-ai", "region": "us-central1"},
		}},
		{name: "Studio and workflows", cred: domain.Credential{
			ProviderID: domain.ProviderVertex,
			APIKey:     studioServiceAccountKey,
			Extra:      map[string]string{"project_id": "acme-ai", "region": "us-central1"},
		}},
		{name: "go proxy", cred: domain.Credential{
			ProviderID: domain.ProviderVertex,
			Extra:      map[string]string{"vertex_credentials": studioServiceAccountKey, "vertex_project": "acme-ai", "vertex_location": "us-central1"},
		}},
	} {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()

			k := credentialToBifrostKey(test.cred, bfschemas.Vertex, nil)

			require.NotNil(t, k.VertexKeyConfig)
			assert.JSONEq(t, studioServiceAccountKey, k.VertexKeyConfig.AuthCredentials.GetValue())
			assert.Equal(t, "acme-ai", k.VertexKeyConfig.ProjectID.GetValue())
			assert.Equal(t, "us-central1", k.VertexKeyConfig.Region.GetValue())
		})
	}
}

// @scenario "A Vertex provider without a saved key is refused unless the deployment opts in to its own Google credentials"
func TestDispatchRefusesAVertexCredentialWithNoKeyOnEveryRoute(t *testing.T) {
	t.Parallel()
	router := &BifrostRouter{endpointPolicy: newCustomerEndpointPolicy(true, false, nil)}
	req := &domain.Request{Type: domain.RequestTypeChat, Model: "vertex_ai/gemini-2.5-flash"}
	routes := map[string]func(key string) domain.Credential{
		"auth_credentials": func(key string) domain.Credential {
			return domain.Credential{
				ProviderID: domain.ProviderVertex,
				Extra:      map[string]string{"auth_credentials": key, "project_id": "acme-ai", "region": "us-central1"},
			}
		},
		"vertex_credentials": func(key string) domain.Credential {
			return domain.Credential{
				ProviderID: domain.ProviderVertex,
				Extra:      map[string]string{"vertex_credentials": key, "vertex_project": "acme-ai", "vertex_location": "us-central1"},
			}
		},
		"APIKey": func(key string) domain.Credential {
			return domain.Credential{
				ProviderID: domain.ProviderVertex,
				APIKey:     key,
				Extra:      map[string]string{"project_id": "acme-ai", "region": "us-central1"},
			}
		},
	}

	for route, credWith := range routes {
		for name, key := range map[string]string{"empty": "", "blank": "  \n"} {
			t.Run(route+"/"+name, func(t *testing.T) {
				t.Parallel()

				_, err := router.Dispatch(t.Context(), req, credWith(key))
				require.Error(t, err)
				assert.True(t, herr.IsCode(err, domain.ErrBadRequest))

				_, err = router.DispatchStream(t.Context(), req, credWith(key))
				require.Error(t, err)
				assert.True(t, herr.IsCode(err, domain.ErrBadRequest))
			})
		}
	}

	t.Run("no key field at all", func(t *testing.T) {
		t.Parallel()
		cred := domain.Credential{
			ProviderID: domain.ProviderVertex,
			Extra:      map[string]string{"project_id": "acme-ai", "region": "us-central1"},
		}

		_, err := router.Dispatch(t.Context(), req, cred)
		require.Error(t, err)
		assert.True(t, herr.IsCode(err, domain.ErrBadRequest))
	})
}

// @scenario "A Vertex credential that is not a service account key is refused before dispatch"
func TestDispatchRefusesAnExternalAccountVertexKey(t *testing.T) {
	t.Parallel()
	router := &BifrostRouter{endpointPolicy: newCustomerEndpointPolicy(true, false, nil)}
	req := &domain.Request{Type: domain.RequestTypeChat, Model: "vertex_ai/gemini-2.5-flash"}
	sources := map[string]map[string]any{
		"file": {"file": "/var/run/secrets/kubernetes.io/serviceaccount/token"},
		"url":  {"url": "http://169.254.169.254/computeMetadata/v1/instance/service-accounts/default/token"},
	}

	for name, source := range sources {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			raw, err := json.Marshal(map[string]any{
				"type":               "external_account",
				"audience":           "//iam.googleapis.com/projects/1/locations/global/workloadIdentityPools/p/providers/p",
				"subject_token_type": "urn:ietf:params:oauth:token-type:jwt",
				"token_url":          "https://sts.googleapis.com/v1/token",
				"credential_source":  source,
			})
			require.NoError(t, err)
			cred := domain.Credential{
				ProviderID: domain.ProviderVertex,
				Extra:      map[string]string{"auth_credentials": string(raw), "project_id": "acme-ai", "region": "us-central1"},
			}

			_, err = router.Dispatch(t.Context(), req, cred)
			require.Error(t, err)
			assert.True(t, herr.IsCode(err, domain.ErrBadRequest))
		})
	}
}

// @scenario "Studio and workflow calls to Vertex AI use the provider's saved service account key"
func TestDispatchChecksTheVertexKeyFromEveryRoute(t *testing.T) {
	t.Parallel()
	router := &BifrostRouter{endpointPolicy: newCustomerEndpointPolicy(true, false, nil)}
	req := &domain.Request{Type: domain.RequestTypeChat, Model: "vertex_ai/gemini-2.5-flash"}
	routes := map[string]func(key string) domain.Credential{
		"Studio and workflows": func(key string) domain.Credential {
			return domain.Credential{
				ProviderID: domain.ProviderVertex,
				APIKey:     key,
				Extra:      map[string]string{"project_id": "acme-ai", "region": "us-central1"},
			}
		},
		"go proxy": func(key string) domain.Credential {
			return domain.Credential{
				ProviderID: domain.ProviderVertex,
				Extra:      map[string]string{"vertex_credentials": key, "vertex_project": "acme-ai", "vertex_location": "us-central1"},
			}
		},
	}
	keys := map[string]string{
		"authorized user": `{"type":"authorized_user","client_id":"1"}`,
		"key file path":   "/var/secrets/google/service-account.json",
		"JSON string":     `"service_account"`,
		"JSON array":      `[{"type":"service_account"}]`,
	}

	for route, credWith := range routes {
		for name, key := range keys {
			t.Run(route+"/"+name, func(t *testing.T) {
				t.Parallel()

				_, err := router.Dispatch(t.Context(), req, credWith(key))
				require.Error(t, err)
				assert.True(t, herr.IsCode(err, domain.ErrBadRequest))
			})
		}
	}
}

// @scenario "A Vertex provider without a saved key is refused unless the deployment opts in to its own Google credentials"
func TestVertexProviderWithoutASavedKeyIsRefusedUnlessTheDeploymentOptsIn(t *testing.T) {
	t.Parallel()
	routes := map[string]domain.Credential{
		"control plane": {
			ProviderID: domain.ProviderVertex,
			Extra:      map[string]string{"auth_credentials": "", "project_id": "acme-ai", "region": "us-central1"},
		},
		"Studio and workflows": {
			ProviderID: domain.ProviderVertex,
			Extra:      map[string]string{"project_id": "acme-ai", "region": "us-central1"},
		},
		"go proxy": {
			ProviderID: domain.ProviderVertex,
			Extra:      map[string]string{"vertex_project": "acme-ai", "vertex_location": "us-central1"},
		},
	}

	for route, cred := range routes {
		t.Run(route+"/by default", func(t *testing.T) {
			t.Parallel()
			router := &BifrostRouter{endpointPolicy: newCustomerEndpointPolicy(true, false, nil)}

			err := router.validateCredentialEndpoints(t.Context(), cred)

			require.Error(t, err)
			var e herr.E
			require.ErrorAs(t, err, &e)
			assert.Equal(t, domain.ErrBadRequest, e.Code)
			assert.Contains(t, e.Meta["reason"], "save a service account key on the provider")
		})
		t.Run(route+"/deployment opts in", func(t *testing.T) {
			t.Parallel()
			router := &BifrostRouter{
				endpointPolicy:              newCustomerEndpointPolicy(true, false, nil),
				vertexDeploymentCredentials: true,
			}

			require.NoError(t, router.validateCredentialEndpoints(t.Context(), cred))
		})
	}
}

// @scenario "A Vertex provider without a saved key is refused unless the deployment opts in to its own Google credentials"
func TestVertexProviderWithABaseURLNeedsNoKey(t *testing.T) {
	t.Parallel()
	router := &BifrostRouter{endpointPolicy: newCustomerEndpointPolicy(false, false, nil)}
	cred := domain.Credential{
		ProviderID: domain.ProviderVertex,
		Extra:      map[string]string{"project_id": "acme-ai", "region": "us-central1", "base_url": "http://localhost:5590"},
	}

	require.NoError(t, router.validateCredentialEndpoints(t.Context(), cred))
}
