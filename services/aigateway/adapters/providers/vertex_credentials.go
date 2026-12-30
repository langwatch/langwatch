package providers

import (
	"encoding/json"
	"errors"
	"regexp"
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
		ProjectID:     strings.TrimSpace(credExtra(cred, "project_id", "vertex_project")),
		ProjectNumber: strings.TrimSpace(cred.Extra["project_number"]),
		Region:        strings.TrimSpace(credExtra(cred, "region", "vertex_location")),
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

// The formats of a Google Cloud location and project. The control plane checks the same
// ones on save (model-provider-credential.ts).
var (
	googleLocation = regexp.MustCompile(`^[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$`)
	googleProject  = regexp.MustCompile(`^[A-Za-z0-9](?:[A-Za-z0-9.:-]*[A-Za-z0-9])?$`)
)

// validateVertexPlace checks the region and project a Vertex credential names.
func validateVertexPlace(fields vertexKeyFields) error {
	if fields.Region != "" && !googleLocation.MatchString(fields.Region) {
		return errors.New("vertex region is not a Google Cloud location")
	}
	for _, project := range []string{fields.ProjectID, fields.ProjectNumber} {
		if project != "" && !googleProject.MatchString(project) {
			return errors.New("vertex project is not a Google Cloud project")
		}
	}
	return nil
}

// validateVertexCredential checks the region, the project and the key a Vertex credential
// signs in to Google with.
// Every credential comes from a tenant, so one with no key is refused: bifrost would
// otherwise sign in with the gateway's own Google credentials. A base URL override
// never reaches Google, so there only a key the credential does carry is checked.
func validateVertexCredential(cred domain.Credential) error {
	fields := vertexKeyFieldsOf(cred)
	if err := validateVertexPlace(fields); err != nil {
		return err
	}
	key := fields.AuthCredentials
	if strings.TrimSpace(key) == "" && mapProvider(cred) != bfschemas.Vertex {
		return nil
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
