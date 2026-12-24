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

// withOwnParams words the parameters the way Mistral reads them: under its own
// names, and nothing it refuses. What is dropped is reported on the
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

// mistralRenamedParams are the OpenAI parameters Mistral has under another name.
var mistralRenamedParams = [][2]string{{"seed", "random_seed"}, {"max_completion_tokens", "max_tokens"}}

// mistralParams renames what Mistral has under its own name and takes out what
// it refuses. A body with neither comes back as it was.
func mistralParams(wire []byte) (body []byte, err error) {
	body = wire
	for _, param := range mistralRenamedParams {
		if body, err = renamedParam(body, param[0], param[1]); err != nil {
			return nil, err
		}
	}
	for _, name := range mistralDroppedParams {
		if body, err = sjson.DeleteBytes(body, name); err != nil {
			return nil, err
		}
	}
	return body, nil
}

// renamedParam moves a number to its new name, unless the caller set that too.
func renamedParam(body []byte, from, to string) ([]byte, error) {
	value := gjson.GetBytes(body, from)
	if !value.Exists() {
		return body, nil
	}
	body, err := sjson.DeleteBytes(body, from)
	if err != nil || value.Type != gjson.Number || gjson.GetBytes(body, to).Type == gjson.Number {
		return body, err
	}
	return sjson.SetRawBytes(body, to, []byte(value.Raw))
}
