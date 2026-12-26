package providers

import (
	"bytes"
	"context"
	"net/url"
	"strings"

	"github.com/tidwall/gjson"
	"github.com/tidwall/sjson"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// mistralDroppedParams are the OpenAI parameters Mistral refuses and has no
// counterpart for, in the order they are reported.
var mistralDroppedParams = []string{"logit_bias", "user"}

// mistralDrops names the parameters of a body that a Mistral credential leaves
// out, for the response envelope.
func mistralDrops(cred domain.Credential, body []byte) []string {
	if cred.ProviderID != domain.ProviderMistral {
		return nil
	}
	var dropped []string
	for _, name := range mistralDroppedParams {
		if value := gjson.GetBytes(body, name); value.Exists() && value.Type != gjson.Null {
			dropped = append(dropped, name)
		}
	}
	return dropped
}

// withOwnParams words the parameters the way Mistral reads them: the seed under
// its own name, and nothing it refuses. What is dropped is reported on the
// response header and the span, or refused when the caller asked for that.
func (c mistralChat) withOwnParams(ctx context.Context, wire []byte) (body []byte, changed bool, err error) {
	dropped := mistralDrops(c.cred, c.asked)
	if len(dropped) > 0 && !dropTuningParamsEnabled(c.asked) {
		return nil, false, classifyRequestBuildError(ctx, refusedStrictMode(dropped[0], "mistral", "its API has no such parameter"))
	}
	recordParamsDropped(ctx, dropped)
	if body, err = mistralParams(wire); err == nil && namesMistralAPI(credBaseURL(c.cred)) {
		body, err = withMistralLimit(body)
	}
	if err != nil {
		return nil, false, mistralBadRequest(ctx, err.Error())
	}
	return body, !bytes.Equal(body, wire), nil
}

// namesMistralAPI is true for a base URL on one of Mistral's own hosts, such as
// api.mistral.ai, also written with the trailing dot of a full DNS name. Any
// other server gets the caller's output limit as sent.
func namesMistralAPI(baseURL string) bool {
	parsed, err := url.Parse(baseURL)
	if err != nil {
		return false
	}
	host := strings.TrimSuffix(strings.ToLower(parsed.Hostname()), ".")
	return strings.HasSuffix("."+host, ".mistral.ai")
}

// withMistralLimit sends OpenAI's output limit under the only name Mistral
// knows. It wins over a max_tokens in the same body, as it does without a base
// URL.
func withMistralLimit(wire []byte) (body []byte, err error) {
	limit := gjson.GetBytes(wire, "max_completion_tokens")
	if !limit.Exists() {
		return wire, nil
	}
	if body, err = sjson.DeleteBytes(wire, "max_completion_tokens"); err != nil || limit.Type == gjson.Null {
		return body, err
	}
	return sjson.SetRawBytes(body, "max_tokens", []byte(limit.Raw))
}

// mistralParams gives the seed Mistral's name for it and takes out what Mistral
// refuses. A body with neither comes back as it was.
func mistralParams(wire []byte) (body []byte, err error) {
	seed := gjson.GetBytes(wire, "seed")
	body = wire
	for _, name := range append([]string{"seed"}, mistralDroppedParams...) {
		if body, err = sjson.DeleteBytes(body, name); err != nil {
			return nil, err
		}
	}
	if seed.Type != gjson.Number || gjson.GetBytes(body, "random_seed").Exists() {
		return body, nil
	}
	return sjson.SetRawBytes(body, "random_seed", []byte(seed.Raw))
}
