package providers

import (
	"encoding/json"
	"errors"
	"strings"
)

// googleTokenURIs are the token endpoints a Google Cloud service account key names.
var googleTokenURIs = map[string]bool{
	"https://oauth2.googleapis.com/token":        true,
	"https://accounts.google.com/o/oauth2/token": true,
}

// validateVertexServiceAccountKey accepts the service account key JSON the Vertex AI
// provider documents. An empty value is left to the deployment's own Google credentials.
func validateVertexServiceAccountKey(raw string) error {
	if strings.TrimSpace(raw) == "" {
		return nil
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
