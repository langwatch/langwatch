package providers

import (
	"bytes"

	"github.com/bytedance/sonic"
	"github.com/tidwall/sjson"
)

// providerInternalFields are the extra_fields keys that hold the provider's
// raw exchange and its routing. The response headers name the provider account
// and the routing names our credential, so none of them belongs on a response
// the gateway's caller reads.
var providerInternalFields = []string{
	"raw_request",
	"raw_response",
	"provider_response_headers",
	"routing_info",
}

// publicWireBody marshals a normalized response for the caller, without the
// provider internals. The rest of extra_fields (provider, latency, dropped
// parameters) is part of the envelope and stays.
func publicWireBody(resp any) []byte {
	body, _ := sonic.Marshal(resp)
	return withoutProviderInternals(body)
}

func withoutProviderInternals(body []byte) []byte {
	for _, field := range providerInternalFields {
		if !bytes.Contains(body, []byte(`"`+field+`"`)) {
			continue
		}
		if stripped, err := sjson.DeleteBytes(body, "extra_fields."+field); err == nil {
			body = stripped
		}
	}
	return body
}
