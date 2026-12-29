package providers

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"

	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// The one rule for a provider stream that ends too early, every route and lane:
// an answer that stops before its final event, or never sends one, ends with
// an error, so the caller and the spend record never read it as whole.
// Spec: specs/ai-gateway/streaming.feature

const (
	streamEndedEarlyMessage = "the provider's stream ended before its final event"
	streamEmptyMessage      = "the provider closed the stream before its first event"
)

// streamEndedEarly is a new error per call: dispatch stamps the provider and
// model of the request onto the error it returns.
func streamEndedEarly() *domain.UpstreamError {
	return &domain.UpstreamError{StatusCode: http.StatusBadGateway, Message: streamEndedEarlyMessage}
}

// endedEarly is the error of a stream that closed: none once its final event
// arrived, the caller's own when the caller left.
func endedEarly(ctx context.Context, finished bool) error {
	if finished {
		return nil
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	return streamEndedEarly()
}

// cutRead reports Bifrost's read error for a body the provider closed before
// its stated length or inside a chunk: an open stream reads it as the stream
// closing, judged like any other end.
func cutRead(e *bfschemas.BifrostError) bool {
	return e != nil && e.Error != nil && errors.Is(e.Error.Error, io.ErrUnexpectedEOF)
}

// openError is the error of a stream Bifrost could not open: a body cut before
// its first event is an empty stream, refused as emptyStream refuses it.
func openError(ctx context.Context, berr *bfschemas.BifrostError, headers map[string]string) error {
	if cutRead(berr) {
		return emptyStream(nil)
	}
	return errFromBifrost(ctx, berr, headers)
}

// emptyStream refuses the stream bifrost opens with no channel and no error,
// which it does when the provider closes before its first event
// (core/providers/utils/stream.go). Refused before the first byte, it takes the
// fallback walk every other open error takes.
func emptyStream(ch chan *bfschemas.BifrostStreamChunk) error {
	if ch != nil {
		return nil
	}
	return &domain.UpstreamError{StatusCode: http.StatusBadGateway, Message: streamEmptyMessage}
}

// emptyMessagesStream is emptyStream in Anthropic's shape, for /v1/messages.
func emptyMessagesStream(ch chan *bfschemas.BifrostStreamChunk) error {
	if ch != nil {
		return nil
	}
	return anthropicUpstreamError(http.StatusBadGateway, streamEmptyMessage)
}

// finalResponsesEvents end an answer in the Responses dialect.
var finalResponsesEvents = map[string]bool{
	string(bfschemas.ResponsesStreamResponseTypeCompleted):  true,
	string(bfschemas.ResponsesStreamResponseTypeIncomplete): true,
	string(bfschemas.ResponsesStreamResponseTypeFailed):     true,
	"response.done": true,
	"error":         true,
}

// finalWireEvents add Anthropic's message_stop to the final events of a stream
// the gateway forwards as it came; finalResponsesEvents hold the rest.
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

var sseDone = []byte("[DONE]")

// sseEventData splits raw SSE bytes into events and returns each event's data,
// its `data:` lines joined, as SSE joins them. Other lines are not data, so an
// answer quoting `data: [DONE]` inside a payload is not read as one.
func sseEventData(raw []byte) [][]byte {
	raw = bytes.ReplaceAll(raw, []byte("\r\n"), []byte("\n"))
	var out [][]byte
	for _, event := range bytes.Split(raw, []byte("\n\n")) {
		var lines [][]byte
		for _, line := range bytes.Split(event, []byte("\n")) {
			if value, ok := bytes.CutPrefix(line, []byte("data:")); ok {
				lines = append(lines, bytes.TrimPrefix(value, []byte(" ")))
			}
		}
		if len(lines) > 0 {
			out = append(out, bytes.TrimSpace(bytes.Join(lines, []byte("\n"))))
		}
	}
	return out
}

// sseEnds reports whether raw SSE bytes hold a final event: `[DONE]`, or a whole
// data object whose type ends its dialect. A frame cut midway is not an end.
func sseEnds(raw []byte) bool {
	for _, data := range sseEventData(raw) {
		if bytes.Equal(data, sseDone) {
			return true
		}
		if !gjson.ValidBytes(data) {
			continue
		}
		kind := gjson.GetBytes(data, "type").String()
		if finalResponsesEvents[kind] || finalWireEvents[kind] {
			return true
		}
	}
	return false
}

// sseChatEnds is sseEnds for a chat stream, where `[DONE]` follows a cut too:
// only a choice's finish reason, or an error event, ends it.
func sseChatEnds(raw []byte) bool {
	for _, data := range sseEventData(raw) {
		if !gjson.ValidBytes(data) {
			continue
		}
		if gjson.GetBytes(data, "type").String() == "error" || gjson.GetBytes(data, `choices.#(finish_reason!="")`).Exists() {
			return true
		}
	}
	return false
}

// cutTail is what a raw lane forwards of the bytes it read last on a stream
// that ends with an error: nothing when an event in them was cut, else the
// events closed by a blank line, so the error event that follows stays apart.
func cutTail(frame []byte) []byte {
	events := sseEventData(frame)
	if len(events) == 0 {
		return nil
	}
	for _, data := range events {
		if !bytes.Equal(data, sseDone) && !gjson.ValidBytes(data) {
			return nil
		}
	}
	if bytes.HasSuffix(bytes.ReplaceAll(frame, []byte("\r\n"), []byte("\n")), []byte("\n\n")) {
		return frame
	}
	return append(bytes.TrimRight(frame, "\r\n"), "\n\n"...)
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
	stop := stringOf(event.Response.StopReason)
	if end.wantsUsage && !counted && madeUpStops[stop] {
		return true
	}
	if stop != "" {
		return false
	}
	return (end.stopless && end.wrote) || (end.gemini && !end.wrote && !counted)
}

// madeUpStops are the stop reasons bifrost gives a Bedrock answer whose provider
// stated none; any other one (guardrail_intervened, length) the provider sent.
var madeUpStops = map[string]bool{"": true, "stop": true, "tool_calls": true}

// finalCheck is what madeUpFinal knows of the answer: wantsUsage for ordinary
// Bedrock, stopless where a whole answer always states its stop reason, gemini
// for a Gemini stream, and whether the answer wrote anything.
type finalCheck struct{ wantsUsage, stopless, gemini, wrote bool }

// isGemini reports a Gemini model on Gemini or Vertex, whose stream bifrost
// converts without a stop reason when it is cut. Vertex's partner models answer
// in chat and keep their own stop reason; a fine-tuned endpoint's all-digit id
// streams as Gemini (answersInChat).
func isGemini(cred domain.Credential, model string) bool {
	switch cred.ProviderID {
	case domain.ProviderGemini:
		return true
	case domain.ProviderVertex:
		return bfschemas.IsGeminiModel(model) || bfschemas.IsGemmaModel(model) || bfschemas.IsAllDigitsASCII(model)
	default:
		return false
	}
}
