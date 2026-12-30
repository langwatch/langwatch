package domain

import (
	"encoding/json"
	"net/http"
	"strings"

	"golang.org/x/net/http/httpguts"
)

// azureUnsafeHeaders are the saved header names never sent: they describe the
// connection or the body, which the gateway writes itself.
var azureUnsafeHeaders = map[string]bool{
	"Host": true, "Content-Length": true, "Content-Type": true, "Content-Encoding": true,
	"Accept-Encoding": true, "Connection": true, "Proxy-Connection": true, "Keep-Alive": true,
	"Proxy-Authenticate": true, "Proxy-Authorization": true, "Te": true, "Trailer": true,
	"Transfer-Encoding": true, "Upgrade": true, "Expect": true,
}

// AzureExtraHeaders are the extra headers saved on an Azure credential, under
// their canonical names. Nil for every other provider and for a value that is
// not a JSON object.
func AzureExtraHeaders(cred Credential) http.Header {
	raw := cred.Extra["extra_headers"]
	if cred.ProviderID != ProviderAzure || raw == "" {
		return nil
	}
	var saved map[string]any
	if json.Unmarshal([]byte(raw), &saved) != nil {
		return nil
	}
	headers := http.Header{}
	for name, value := range saved {
		text, ok := value.(string)
		name = http.CanonicalHeaderKey(strings.TrimSpace(name))
		if !ok || azureUnsafeHeaders[name] || !httpguts.ValidHeaderFieldName(name) || !httpguts.ValidHeaderFieldValue(text) {
			continue
		}
		headers.Set(name, text)
	}
	return headers
}

// SetAzureExtraHeaders adds an Azure credential's extra headers to a request
// the gateway sends itself. A header already set stays, and a saved api-key is
// left out: the caller sets the key where the route takes one.
func SetAzureExtraHeaders(header http.Header, cred Credential) {
	for name, values := range AzureExtraHeaders(cred) {
		if name != "Api-Key" && header.Get(name) == "" {
			header[name] = values
		}
	}
}
