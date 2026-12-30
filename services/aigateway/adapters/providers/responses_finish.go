package providers

import (
	"crypto/rand"

	bfschemas "github.com/maximhq/bifrost/core/schemas"
)

// answerEnding is how a Responses answer closes for one stop reason.
type answerEnding struct {
	status string
	reason string
	stop   string
}

// answerEndings holds the stop reasons that leave an answer unfinished, in the
// gateway's words and in the providers' own, which bifrost passes on when it
// knows no word of its own for them.
var answerEndings = map[string]answerEnding{
	"length":                        cutByLimit,
	"max_tokens":                    cutByLimit,
	"model_context_window_exceeded": cutByLimit,
	"content_filter":                cutByFilter,
	"content_filtered":              cutByFilter,
	"guardrail_intervened":          cutByFilter,
	"refusal":                       cutByFilter,
	"malformed_model_output":        {status: "failed"},
	"malformed_tool_use":            {status: "failed"},
}

var (
	cutByLimit  = answerEnding{status: "incomplete", reason: "max_output_tokens", stop: "length"}
	cutByFilter = answerEnding{status: "incomplete", reason: "content_filter", stop: "content_filter"}
)

// settleResponse gives a converted answer what the OpenAI SDKs read off every
// response: an id, a status with its reason, and arguments that parse.
func settleResponse(resp *bfschemas.BifrostResponsesResponse) {
	resp.Object = "response"
	if resp.ID == nil || *resp.ID == "" {
		resp.ID = bfschemas.Ptr("resp_" + rand.Text())
	}
	if resp.Output == nil {
		resp.Output = []bfschemas.ResponsesMessage{}
	}
	for i := range resp.Output {
		emptyArgumentsAsObject(&resp.Output[i])
	}
	ending, unfinished := answerEndings[stopOf(resp)]
	switch {
	case unfinished:
		resp.Status = &ending.status
		if ending.reason != "" {
			resp.StopReason = &ending.stop
			resp.IncompleteDetails = &bfschemas.ResponsesResponseIncompleteDetails{Reason: ending.reason}
		}
	case resp.Status == nil:
		resp.Status = bfschemas.Ptr("completed")
	default:
	}
	if *resp.Status == "failed" && resp.Error == nil {
		resp.Error = &bfschemas.ResponsesResponseError{Code: "server_error", Message: "the provider could not finish the answer"}
	}
}

// stopOf is the answer's stop reason. Gemini gives none to a prompt it blocks,
// and no output either.
func stopOf(resp *bfschemas.BifrostResponsesResponse) string {
	switch {
	case resp.StopReason != nil && *resp.StopReason != "":
		return *resp.StopReason
	case len(resp.Output) == 0:
		return "content_filter"
	default:
		return ""
	}
}

// emptyArgumentsAsObject writes a tool call without parameters as {}, which a
// caller can parse. Providers send the empty string for it.
func emptyArgumentsAsObject(item *bfschemas.ResponsesMessage) {
	if item.Type == nil || *item.Type != bfschemas.ResponsesMessageTypeFunctionCall || item.ResponsesToolMessage == nil {
		return
	}
	item.Arguments = argumentsOrObject(item.Arguments)
}

func argumentsOrObject(arguments *string) *string {
	if arguments == nil || *arguments == "" {
		return bfschemas.Ptr("{}")
	}
	return arguments
}
