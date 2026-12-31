package domain

import (
	"net/http"
	"strings"

	"github.com/tidwall/gjson"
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
// their canonical names. Of two spellings of one name the one saved last counts.
// Nil for every other provider and for a value that is not a JSON object.
func AzureExtraHeaders(cred Credential) http.Header {
	raw := cred.Extra["extra_headers"]
	if cred.ProviderID != ProviderAzure || raw == "" {
		return nil
	}
	saved := gjson.Parse(raw)
	if !gjson.Valid(raw) || !saved.IsObject() {
		return nil
	}
	headers := http.Header{}
	saved.ForEach(func(key, value gjson.Result) bool {
		name, text := http.CanonicalHeaderKey(strings.TrimSpace(key.String())), value.String()
		if value.Type == gjson.String && !azureUnsafeHeaders[name] &&
			httpguts.ValidHeaderFieldName(name) && httpguts.ValidHeaderFieldValue(text) {
			headers.Set(name, text)
		}
		return true
	})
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
