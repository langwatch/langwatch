package providers

import (
	"bytes"
	"context"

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
	if body, err = mistralParams(wire); err != nil {
		return nil, false, mistralBadRequest(ctx, err.Error())
	}
	return body, !bytes.Equal(body, wire), nil
}

// mistralParams renames the seed and takes out what Mistral refuses. A body
// without them comes back as it was.
func mistralParams(wire []byte) (body []byte, err error) {
	seed, body := gjson.GetBytes(wire, "seed"), wire
	for _, name := range append([]string{"seed"}, mistralDroppedParams...) {
		if !gjson.GetBytes(body, name).Exists() {
			continue
		}
		if body, err = sjson.DeleteBytes(body, name); err != nil {
			return nil, err
		}
	}
	if seed.Type != gjson.Number || gjson.GetBytes(body, "random_seed").Exists() {
		return body, nil
	}
	return sjson.SetRawBytes(body, "random_seed", []byte(seed.Raw))
}
