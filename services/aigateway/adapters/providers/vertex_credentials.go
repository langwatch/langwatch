package providers

import (
	"encoding/json"
	"errors"
	"strings"

	bfschemas "github.com/maximhq/bifrost/core/schemas"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// vertexKeyFields is a Vertex credential read under each name a route sends it by:
// the control plane's names, the litellm names /go/proxy forwards, and the key slot
// Studio and workflows fill. Every reader goes through it so they see the same key.
type vertexKeyFields struct {
	ProjectID       string
	ProjectNumber   string
	Region          string
	AuthCredentials string
}

func vertexKeyFieldsOf(cred domain.Credential) vertexKeyFields {
	fields := vertexKeyFields{
		ProjectID:     credExtra(cred, "project_id", "vertex_project"),
		ProjectNumber: cred.Extra["project_number"],
		Region:        credExtra(cred, "region", "vertex_location"),
	}
	for _, key := range []string{cred.Extra["auth_credentials"], cred.Extra["vertex_credentials"], cred.APIKey} {
		if strings.TrimSpace(key) != "" {
			fields.AuthCredentials = key
			break
		}
	}
	return fields
}

// googleTokenURIs are the token endpoints a Google Cloud service account key names.
var googleTokenURIs = map[string]bool{
	"https://oauth2.googleapis.com/token":        true,
	"https://accounts.google.com/o/oauth2/token": true,
}

// validateVertexCredential checks the key a Vertex credential signs in to Google with. One
// with no key is refused and asked for one, unless the deployment opted in to its own Google
// credentials. A base URL override never reaches Google, so there only a key it carries is checked.
func (r *BifrostRouter) validateVertexCredential(cred domain.Credential) error {
	key := vertexKeyFieldsOf(cred).AuthCredentials
	if strings.TrimSpace(key) == "" {
		if mapProvider(cred) != bfschemas.Vertex || r.vertexDeploymentCredentials {
			return nil
		}
		return errors.New("vertex provider has no service account key: save a service account key on the provider")
	}
	return validateVertexServiceAccountKey(key)
}

// validateVertexServiceAccountKey accepts the service account key JSON the Vertex AI
// provider documents, and nothing else, an empty value included.
func validateVertexServiceAccountKey(raw string) error {
	if strings.TrimSpace(raw) == "" {
		return errors.New("vertex credentials need a service account key in JSON")
	}
	var key struct {
		Type      string          `json:"type"`
		TokenURI  json.RawMessage `json:"token_uri"`
		Installed json.RawMessage `json:"installed"`
		Web       json.RawMessage `json:"web"`
	}
	if err := json.Unmarshal([]byte(raw), &key); err != nil {
		return errors.New("vertex credentials must be a service account key in JSON")
	}
	if key.Type != "service_account" || key.Installed != nil || key.Web != nil {
		return errors.New(`vertex credentials must be a service account key ("type": "service_account")`)
	}
	if key.TokenURI != nil && !isGoogleTokenURI(key.TokenURI) {
		return errors.New("vertex service account key must use Google's token endpoint")
	}
	return nil
}

// isGoogleTokenURI reports whether a token_uri that is present names a Google endpoint.
func isGoogleTokenURI(raw json.RawMessage) bool {
	var uri string
	return json.Unmarshal(raw, &uri) == nil && googleTokenURIs[uri]
}
