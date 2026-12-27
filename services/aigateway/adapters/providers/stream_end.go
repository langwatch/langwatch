package providers

import (
	"bytes"
	"context"
	"net/http"

	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// The one rule for a provider stream that ends too early, every route and lane:
// an answer that stops before its final event, or never sends one, ends with
// an error, so the caller and the spend record never read it as whole.
// Spec: specs/ai-gateway/streaming.feature

var errStreamEndedEarly = &domain.UpstreamError{StatusCode: http.StatusBadGateway, Message: "the provider's stream ended before its final event"}

const errStreamEmptyMessage = "the provider closed the stream before its first event"

var errStreamEmpty = &domain.UpstreamError{StatusCode: http.StatusBadGateway, Message: errStreamEmptyMessage}

// endedEarly is the error of a stream that closed: none once its final event
// arrived, the caller's own when the caller left.
func endedEarly(ctx context.Context, finished bool) error {
	if finished {
		return nil
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	return errStreamEndedEarly
}

// emptyStream refuses the stream bifrost opens with no channel and no error,
// which it does when the provider closes before its first event
// (core/providers/utils/stream.go). Refused before the first byte, it takes the
// fallback walk every other open error takes.
func emptyStream(ch chan *bfschemas.BifrostStreamChunk) error {
	if ch != nil {
		return nil
	}
	return errStreamEmpty
}

// emptyMessagesStream is emptyStream in Anthropic's shape, for /v1/messages.
func emptyMessagesStream(ch chan *bfschemas.BifrostStreamChunk) error {
	if ch != nil {
		return nil
	}
	return anthropicUpstreamError(http.StatusBadGateway, errStreamEmptyMessage)
}

// finalResponsesEvents end an answer in the Responses dialect.
var finalResponsesEvents = map[string]bool{
	string(bfschemas.ResponsesStreamResponseTypeCompleted):  true,
	string(bfschemas.ResponsesStreamResponseTypeIncomplete): true,
	string(bfschemas.ResponsesStreamResponseTypeFailed):     true,
	"response.done": true,
	"error":         true,
}

// finalWireEvents end a stream in any dialect the gateway forwards as it came:
// the Responses events, Anthropic's message_stop and error.
var finalWireEvents = map[string]bool{"message_stop": true}

// chunkEnds reports whether a typed bifrost chunk is a final event: a choice
// with its finish reason, or the Responses event that ends the answer.
func chunkEnds(chunk *bfschemas.BifrostStreamChunk) bool {
	if chat := chunk.BifrostChatResponse; chat != nil {
		for _, choice := range chat.Choices {
			if choice.FinishReason != nil && *choice.FinishReason != "" {
				return true
			}
		}
	}
	if event := chunk.BifrostResponsesStreamResponse; event != nil {
		return finalResponsesEvents[string(event.Type)]
	}
	return false
}

// sseEnds reports whether raw SSE bytes hold a final event: a `data: [DONE]`
// line, or a whole data object whose type ends its dialect. Only a line that
// starts with `data:` counts, and a frame cut midway is not an end.
func sseEnds(raw []byte) bool {
	for _, line := range bytes.Split(raw, []byte("\n")) {
		payload, ok := bytes.CutPrefix(bytes.TrimRight(line, "\r"), []byte("data:"))
		if !ok {
			continue
		}
		payload = bytes.TrimSpace(payload)
		if bytes.Equal(payload, []byte("[DONE]")) {
			return true
		}
		if !gjson.ValidBytes(payload) {
			continue
		}
		kind := gjson.GetBytes(payload, "type").String()
		if finalResponsesEvents[kind] || finalWireEvents[kind] {
			return true
		}
	}
	return false
}

// madeUpFinal reports the final event bifrost makes up when a provider closes its
// stream early. For Gemini it has no stop reason, and for an empty Gemini stream
// no usage either. For Bedrock it lacks the usage every whole answer ends with.
func madeUpFinal(event *bfschemas.BifrostResponsesStreamResponse, end finalCheck) bool {
	if event == nil || event.Type != bfschemas.ResponsesStreamResponseTypeCompleted || event.Response == nil {
		return false
	}
	usage := event.Response.Usage
	counted := usage != nil && usage.TotalTokens > 0
	if end.wantsUsage && !counted {
		return true
	}
	if stringOf(event.Response.StopReason) != "" {
		return false
	}
	return (end.stopless && end.wrote) || (end.gemini && !end.wrote && !counted)
}

// finalCheck is what madeUpFinal knows of the answer: wantsUsage for ordinary
// Bedrock, stopless where a whole answer always states its stop reason, gemini
// for a Gemini stream, and whether the answer wrote anything.
type finalCheck struct{ wantsUsage, stopless, gemini, wrote bool }

// isGemini reports a Gemini model on Gemini or Vertex, whose stream bifrost
// converts without a stop reason when it is cut.
func isGemini(cred domain.Credential) bool {
	return cred.ProviderID == domain.ProviderGemini || cred.ProviderID == domain.ProviderVertex
}
