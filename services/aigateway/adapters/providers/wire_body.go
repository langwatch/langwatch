package providers

import (
	"bytes"
	"strings"

	"github.com/bytedance/sonic"
	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/tidwall/gjson"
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
	return withoutDerivedAzureName(withoutProviderInternals(body))
}

// withoutDerivedAzureName names Azure on the answer of an own Azure address:
// the provider key derived for it is ours.
func withoutDerivedAzureName(body []byte) []byte {
	if !bytes.Contains(body, []byte(`"`+azureOwnPrefix)) ||
		!strings.HasPrefix(gjson.GetBytes(body, "extra_fields.provider").String(), azureOwnPrefix) {
		return body
	}
	named, err := sjson.SetBytes(body, "extra_fields.provider", string(bfschemas.Azure))
	if err != nil {
		return body
	}
	return named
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
