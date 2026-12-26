package providers

import (
	"sort"
	"strings"

	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// responsesPolicyField is one Responses field as the caller wrote it, with the
// chat parameter whose policy row decides it.
type responsesPolicyField struct {
	name  string
	param string
	value gjson.Result
}

// applyResponsesPolicy decides a converted Responses body by chat's own table
// (paramPolicyTable), so both routes refuse and drop the same fields. It clears
// what it drops from the request and returns the dropped names.
func applyResponsesPolicy(call translatedResponses, bfReq *bfschemas.BifrostResponsesRequest) ([]string, error) {
	target := responsesPolicyTarget(call)
	lane, ok := policyLaneFor(target.provider)
	if !ok || bfReq.Params == nil {
		return nil, nil
	}
	p := bfReq.Params
	params := &bfschemas.ChatParameters{Temperature: p.Temperature, TopP: p.TopP, ServiceTier: p.ServiceTier}
	rc := ruleCtx{
		body: call.req.Body, params: params, lane: lane, model: target.model, deployed: target.deployed,
		provider: call.provider, label: translatedLabel(call), strict: !dropTuningParamsEnabled(call.req.Body),
	}
	var result paramPolicyResult
	for _, field := range responsesPolicyFields(call.req.Body, lane) {
		rc.value, rc.shownAs = field.value, field.name
		verdict := responsesVerdict(rc, field.param)
		if verdict.refusal != nil {
			return nil, verdict.refusal
		}
		verdict.applyDrop(&result, params, field.name)
	}
	p.TopP, p.ServiceTier = params.TopP, params.ServiceTier
	if lane == laneBedrock {
		if refusal := applyBedrockResponsesMappings(rc, call.cred, p); refusal != nil {
			return nil, refusal
		}
	}
	sort.Strings(result.dropped)
	return result.dropped, nil
}

// applyBedrockResponsesMappings takes out what Converse has no word for:
// a tool choice of "none", as chat does (see bedrock_tool_choice.go), and a
// reasoning object that asks for no depth, such as a summary alone.
func applyBedrockResponsesMappings(rc ruleCtx, cred domain.Credential, p *bfschemas.ResponsesParameters) *paramRefusalError {
	if p.Reasoning != nil && p.Reasoning.Effort == nil && p.Reasoning.MaxTokens == nil {
		p.Reasoning = nil
	}
	if p.ToolChoice == nil || p.ToolChoice.ResponsesToolChoiceStr == nil || *p.ToolChoice.ResponsesToolChoiceStr != "none" {
		return nil
	}
	if !holdsToolCalls(rc.body) {
		p.ToolChoice, p.Tools = nil, nil
		return nil
	}
	if own := bedrockNoneChoice(rc.deployedModel()); own != nil {
		p.ToolChoice, p.ExtraParams = nil, withBedrockToolChoice(p.ExtraParams, own)
		return nil
	}
	if asksForSchema(p) && bedrockRuntimeEndpoint(cred) == "" {
		return nil // only the schema tool is sent, see schema_tool.go
	}
	return refusedFunctionally("tool_choice", rc.laneLabel(), "the conversation holds tool calls, and this model could then call a tool all the same")
}

// responsesPolicyTarget is the row's lane and model. Claude on Azure or Vertex
// is converted as Anthropic is, and a Bedrock deployment name that says nothing
// about its model gives way to the id it stands for.
func responsesPolicyTarget(call translatedResponses) policyTarget {
	deployed := bedrockModelID(call.model, call.cred)
	target := policyTarget{provider: call.provider, model: call.model, deployed: deployed}
	switch call.cred.ProviderID {
	case domain.ProviderGemini:
		target.provider = bfschemas.Gemini
	case domain.ProviderAzure, domain.ProviderVertex:
		if bfschemas.IsAnthropicModel(call.model) || bfschemas.IsAnthropicModel(deployed) {
			target.provider = bfschemas.Anthropic
		}
	case domain.ProviderBedrock:
		if !bedrockModelSupportsReasoning(call.model) && !bedrockMantleModel(call.model) {
			target.model = deployed
		}
	default:
	}
	return target
}

// responsesPolicyFields lists the body's fields that chat's table decides, under
// the row each belongs to. Fields refused before this step, fields the
// conversion carries, and values that ask for nothing are left out.
func responsesPolicyFields(body []byte, lane policyLane) []responsesPolicyField {
	var fields []responsesPolicyField
	add := func(name, param string, value gjson.Result) {
		if value.Exists() && value.Type != gjson.Null {
			fields = append(fields, responsesPolicyField{name: name, param: param, value: value})
		}
	}
	gjson.ParseBytes(body).ForEach(func(key, value gjson.Result) bool {
		switch name := key.String(); {
		case name == "text":
			add("text.format", "response_format", value.Get("format"))
			add("text.verbosity", "verbosity", value.Get("verbosity"))
		case name == "reasoning":
			add("reasoning.effort", "reasoning_effort", value.Get("effort"))
		case !responsesCarriedFields[name] && !asksForNothing(name, value) && (name != "user" || lane != laneAnthropic):
			add(name, name, value)
		}
		return true
	})
	return fields
}

// responsesMappedParams are the parameters a converted request carries when
// their row lets them through. Chat carries more, such as stop and max_tokens.
var responsesMappedParams = map[string]bool{
	"temperature": true, "top_p": true, "tools": true, "tool_choice": true,
	"response_format": true, "reasoning_effort": true, "service_tier": true,
}

// responsesVerdict is chat's verdict on a parameter, unless chat would carry it
// and the conversion does not.
func responsesVerdict(rc ruleCtx, param string) paramVerdict {
	verdict := classifyParam(rc, param)
	if verdict.refusal == nil && !verdict.drop && !responsesMappedParams[param] {
		return lostOnResponses(rc)
	}
	return verdict
}

// lostOnResponses is the verdict on a chat field the conversion leaves out.
func lostOnResponses(rc ruleCtx) paramVerdict {
	if rc.strict {
		return paramVerdict{refusal: refusedStrictMode(rc.shownAs, rc.laneLabel(), "it has no place in a Responses request")}
	}
	return paramVerdict{drop: true}
}

// responsesCarriedFields are converted for every provider or refused by
// refusedOnTranslatedLane, so the chat table has no say in them.
var responsesCarriedFields = map[string]bool{
	"input": true, "instructions": true, "max_output_tokens": true, "include": true, "top_logprobs": true,
	"previous_response_id": true, "conversation": true, "background": true, "max_tool_calls": true, "prompt": true,
	"model": true, "stream": true, "stream_options": true, "drop_tuning_params": true, "fallbacks": true,
}

// asksForNothing reports a value that names what a converted answer does anyway.
func asksForNothing(name string, value gjson.Result) bool {
	switch name {
	case "store":
		return value.Type == gjson.False
	case "parallel_tool_calls":
		return value.Type == gjson.True
	case "truncation":
		return value.String() == "disabled"
	case "n":
		return value.Int() == 1
	default:
		return false
	}
}

// asksForLogProbs reports whether an include list asks for log probabilities.
func asksForLogProbs(include []string) bool {
	for _, item := range include {
		if strings.HasSuffix(item, ".logprobs") {
			return true
		}
	}
	return false
}
