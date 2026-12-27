package providers

import (
	"context"
	"crypto/rand"
	"maps"
	"net/http"
	"slices"
	"strings"

	bfschemas "github.com/maximhq/bifrost/core/schemas"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// translatedResponsesIterator streams a converted /v1/responses answer. It fills
// the events the conversions leave out, because the OpenAI SDKs build the answer
// from them and fail on a missing one.
type translatedResponsesIterator struct {
	*bifrostStreamIterator
	events responsesEvents
	// chat converts the chunks of a provider that answers in chat completions.
	chat chatAnswerStream
	// wantsUsage marks ordinary Bedrock, see endsWithoutStop.
	wantsUsage bool
	// asked reads the answer out of a schema tool the gateway sent itself.
	asked *askedResponsesStream
	queue []*bfschemas.BifrostResponsesStreamResponse
	// failed is the error chunk that ends the stream once queue is drained.
	failed *bfschemas.BifrostStreamChunk
}

func newTranslatedResponsesIterator(ch chan *bfschemas.BifrostStreamChunk, model string) *translatedResponsesIterator {
	return &translatedResponsesIterator{
		bifrostStreamIterator: &bifrostStreamIterator{ch: ch},
		events: responsesEvents{
			model: model, added: map[int]bool{}, open: map[int]*textItem{},
			parts: map[contentPart]int{}, partCount: map[int]int{}, thoughts: map[int]*reasoningItem{}, output: map[int]bfschemas.ResponsesMessage{},
		},
	}
}

func (it *translatedResponsesIterator) Next(ctx context.Context) bool {
	chunk := it.nextChunk(ctx)
	return chunk != nil && it.take(chunk)
}

// nextChunk is the chunk Next shows next, nil once the stream is over. An
// error chunk comes after the events it completed, and ends the stream.
func (it *translatedResponsesIterator) nextChunk(ctx context.Context) *bfschemas.BifrostStreamChunk {
	for len(it.queue) == 0 {
		if it.failed != nil {
			failed := it.failed
			it.failed = nil
			return failed
		}
		if it.done {
			return nil
		}
		chunk := it.receive(ctx)
		switch {
		case chunk == nil:
		case chunk.BifrostError != nil:
			it.queue = it.completeAll(it.asked.release())
			it.failed, it.done = chunk, true
		case chunk.BifrostChatResponse != nil:
			it.queue = it.completeAll(it.chat.take(chunk.BifrostChatResponse))
		case it.endsWithoutStop(chunk.BifrostResponsesStreamResponse):
			it.queue = it.completeAll(it.asked.release())
			it.err, it.done = errStreamEndedEarly, true
		case chunk.BifrostResponsesStreamResponse != nil:
			it.queue = it.completeAll(it.asked.take(chunk.BifrostResponsesStreamResponse))
		default:
			return chunk
		}
	}
	event := it.queue[0]
	it.queue = it.queue[1:]
	return &bfschemas.BifrostStreamChunk{BifrostResponsesStreamResponse: event}
}

// completeAll completes the events of a chat chunk, or of a chat stream's end.
func (it *translatedResponsesIterator) completeAll(events []*bfschemas.BifrostResponsesStreamResponse) []*bfschemas.BifrostResponsesStreamResponse {
	var out []*bfschemas.BifrostResponsesStreamResponse
	for _, event := range events {
		out = append(out, it.events.complete(event)...)
	}
	return out
}

// receive waits for the conversion's next chunk, nil once there is none.
func (it *translatedResponsesIterator) receive(ctx context.Context) *bfschemas.BifrostStreamChunk {
	select {
	case <-ctx.Done():
		it.err, it.done = ctx.Err(), true
		return nil
	case chunk := <-it.ch:
		if chunk == nil {
			it.done = true
			it.queue = it.completeAll(append(it.asked.release(), it.chat.end()...))
			it.err = it.endedEarly(ctx)
		}
		return chunk
	}
}

// endedEarly is the error of an answer that stops before its final event: the
// caller would read it as whole.
func (it *translatedResponsesIterator) endedEarly(ctx context.Context) error {
	if it.events.finished {
		return nil
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	return errStreamEndedEarly
}

var errStreamEndedEarly = &domain.UpstreamError{StatusCode: http.StatusBadGateway, Message: "the provider's stream ended before its final event"}

// endsWithoutStop reports the final event bifrost makes up when a provider
// closes its stream halfway. For Gemini it has no stop reason. For Bedrock it
// has an invented one, and lacks the usage every whole answer ends with.
func (it *translatedResponsesIterator) endsWithoutStop(event *bfschemas.BifrostResponsesStreamResponse) bool {
	if event == nil || event.Type != bfschemas.ResponsesStreamResponseTypeCompleted || event.Response == nil {
		return false
	}
	if usage := event.Response.Usage; it.wantsUsage && (usage == nil || usage.TotalTokens == 0) {
		return true
	}
	return stringOf(event.Response.StopReason) == "" && len(it.events.output) > 0
}

// textItem is a message whose text arrived without the events that announce it.
type textItem struct {
	id   string
	text strings.Builder
}

// reasoningItem is the text of one reasoning item, with the signature the
// provider checks when the item comes back, and the item id its events named.
type reasoningItem struct {
	id        string
	text      strings.Builder
	signature *string
}

// endedAsMessage reports the empty message bifrost ends a streamed Claude
// thinking block with, on the Anthropic API and Vertex AI.
func (r *reasoningItem) endedAsMessage(item *bfschemas.ResponsesMessage) bool {
	if item.ResponsesReasoning != nil || item.Type == nil || *item.Type != bfschemas.ResponsesMessageTypeMessage {
		return false
	}
	if r.id != "" && (item.ID == nil || *item.ID != r.id) {
		return false
	}
	return item.Content == nil || (item.Content.ContentStr == nil && len(item.Content.ContentBlocks) == 0)
}

// contentPart is a part as the conversion numbered it.
type contentPart struct{ item, content int }

// responsesEvents completes one answer's events: created and in_progress first,
// every text delta inside an announced item, the output on the final event.
type responsesEvents struct {
	model    string
	id       string
	sequence int
	started  bool
	finished bool
	added    map[int]bool
	open     map[int]*textItem
	// parts holds each part's place in its own item: Claude and Nova number
	// parts across the whole answer.
	parts     map[contentPart]int
	partCount map[int]int
	thoughts  map[int]*reasoningItem
	output    map[int]bfschemas.ResponsesMessage
}

func (e *responsesEvents) complete(event *bfschemas.BifrostResponsesStreamResponse) []*bfschemas.BifrostResponsesStreamResponse {
	if e.id == "" {
		e.id = responseIDOf(event)
	}
	out := e.start(event)
	if !e.placePart(event) {
		return e.number(out)
	}
	switch event.Type {
	case bfschemas.ResponsesStreamResponseTypeOutputItemAdded:
		e.added[indexOf(event)] = true
	case bfschemas.ResponsesStreamResponseTypeContentPartAdded:
		if event.Part != nil && (event.Part.Signature != nil || event.Part.Type == bfschemas.ResponsesOutputMessageContentTypeReasoning) {
			thought := e.thoughtOf(event)
			if event.Part.Signature != nil {
				thought.signature = event.Part.Signature
			}
		}
	case bfschemas.ResponsesStreamResponseTypeFunctionCallArgumentsDone:
		event.Arguments = argumentsOrObject(event.Arguments)
	case bfschemas.ResponsesStreamResponseTypeOutputItemDone:
		e.finishItem(event)
	case bfschemas.ResponsesStreamResponseTypeOutputTextDelta:
		out = append(out, e.announceText(event)...)
	case bfschemas.ResponsesStreamResponseTypeReasoningSummaryTextDelta, bfschemas.ResponsesStreamResponseTypeReasoningSummaryTextDone:
		e.collectThought(event)
	case bfschemas.ResponsesStreamResponseTypeCompleted, bfschemas.ResponsesStreamResponseTypeIncomplete, bfschemas.ResponsesStreamResponseTypeFailed:
		out = append(out, e.closeText()...)
		return e.number(append(out, e.finish(event)))
	default:
	}
	return e.number(append(out, e.withResponse(event)))
}

// start opens the answer when the conversion did not.
func (e *responsesEvents) start(event *bfschemas.BifrostResponsesStreamResponse) []*bfschemas.BifrostResponsesStreamResponse {
	if e.started {
		return nil
	}
	e.started = true
	if event.Type == bfschemas.ResponsesStreamResponseTypeCreated {
		return nil
	}
	return []*bfschemas.BifrostResponsesStreamResponse{
		e.lifecycle(bfschemas.ResponsesStreamResponseTypeCreated),
		e.lifecycle(bfschemas.ResponsesStreamResponseTypeInProgress),
	}
}

func (e *responsesEvents) number(out []*bfschemas.BifrostResponsesStreamResponse) []*bfschemas.BifrostResponsesStreamResponse {
	for _, event := range out {
		event.SequenceNumber = e.sequence
		e.sequence++
	}
	return out
}

// placePart numbers an event's part within its item. It reports false for the
// end of a part that never began, which Bedrock sends for a tool call.
func (e *responsesEvents) placePart(event *bfschemas.BifrostResponsesStreamResponse) bool {
	if event.ContentIndex == nil {
		return event.Type != bfschemas.ResponsesStreamResponseTypeContentPartDone
	}
	part := contentPart{item: indexOf(event), content: *event.ContentIndex}
	if event.Type == bfschemas.ResponsesStreamResponseTypeContentPartAdded {
		e.parts[part] = e.partCount[part.item]
		e.partCount[part.item]++
	}
	place, known := e.parts[part]
	if known {
		event.ContentIndex = &place
	}
	return known || event.Type != bfschemas.ResponsesStreamResponseTypeContentPartDone
}

// collectThought keeps the reasoning text and its signature, which the
// conversion leaves out of the events that end the item.
func (e *responsesEvents) collectThought(event *bfschemas.BifrostResponsesStreamResponse) {
	thought := e.thoughtOf(event)
	event.SummaryIndex = bfschemas.Ptr(0)
	if event.Signature != nil {
		thought.signature = event.Signature
	}
	if event.Type == bfschemas.ResponsesStreamResponseTypeReasoningSummaryTextDone {
		event.Text = bfschemas.Ptr(thought.text.String())
	} else if event.Delta != nil {
		thought.text.WriteString(*event.Delta)
	}
}

// thoughtOf is the reasoning item of an event that belongs to one.
func (e *responsesEvents) thoughtOf(event *bfschemas.BifrostResponsesStreamResponse) *reasoningItem {
	thought := e.thoughts[indexOf(event)]
	if thought == nil {
		thought = &reasoningItem{}
		e.thoughts[indexOf(event)] = thought
	}
	if event.ItemID != nil && thought.id == "" {
		thought.id = *event.ItemID
	}
	return thought
}

// finishItem records a finished item for the final event. Signed reasoning takes
// the shape of a non-streamed answer, which the provider accepts back as input.
func (e *responsesEvents) finishItem(event *bfschemas.BifrostResponsesStreamResponse) {
	item := event.Item
	if item == nil {
		return
	}
	thought := e.thoughts[indexOf(event)]
	if thought != nil && thought.endedAsMessage(item) {
		item.Type, item.Role, item.Status, item.Content = bfschemas.Ptr(bfschemas.ResponsesMessageTypeReasoning), nil, nil, nil
		item.ResponsesReasoning = &bfschemas.ResponsesReasoning{Summary: []bfschemas.ResponsesReasoningSummary{}}
	}
	if item.ResponsesReasoning != nil && thought != nil {
		text := thought.text.String()
		if thought.signature != nil {
			item.Content = &bfschemas.ResponsesMessageContent{ContentBlocks: []bfschemas.ResponsesMessageContentBlock{
				{Type: bfschemas.ResponsesOutputMessageContentTypeReasoning, Text: &text, Signature: thought.signature},
			}}
		} else if text != "" && len(item.Summary) == 0 && item.Content == nil {
			item.Summary = []bfschemas.ResponsesReasoningSummary{{Type: bfschemas.ResponsesReasoningContentBlockTypeSummaryText, Text: text}}
		}
	}
	emptyArgumentsAsObject(item)
	e.output[indexOf(event)] = *item
}

// finish gives the final event the items the stream ended with, in their order,
// and an answer that was cut off or failed the event the SDKs expect for that.
func (e *responsesEvents) finish(event *bfschemas.BifrostResponsesStreamResponse) *bfschemas.BifrostResponsesStreamResponse {
	e.finished = true
	final := e.withResponse(event)
	response := final.Response
	if response == nil {
		return final
	}
	if len(e.output) >= len(response.Output) {
		response.Output = make([]bfschemas.ResponsesMessage, 0, len(e.output))
		for _, index := range slices.Sorted(maps.Keys(e.output)) {
			response.Output = append(response.Output, e.output[index])
		}
	}
	settleResponse(response)
	switch *response.Status {
	case "incomplete":
		final.Type = bfschemas.ResponsesStreamResponseTypeIncomplete
	case "failed":
		final.Type = bfschemas.ResponsesStreamResponseTypeFailed
	default:
	}
	return final
}

// withResponse gives the event's response object its id, model and output list.
func (e *responsesEvents) withResponse(event *bfschemas.BifrostResponsesStreamResponse) *bfschemas.BifrostResponsesStreamResponse {
	if event.Response == nil {
		return event
	}
	response := *event.Response
	response.ID, response.Object = &e.id, "response"
	if response.Model == "" {
		response.Model = e.model
	}
	if response.Output == nil {
		response.Output = []bfschemas.ResponsesMessage{}
	}
	filled := *event
	filled.Response = &response
	return &filled
}

func (e *responsesEvents) lifecycle(kind bfschemas.ResponsesStreamResponseType) *bfschemas.BifrostResponsesStreamResponse {
	return e.withResponse(&bfschemas.BifrostResponsesStreamResponse{
		Type:     kind,
		Response: &bfschemas.BifrostResponsesResponse{Object: "response", Status: bfschemas.Ptr("in_progress")},
	})
}

// announceText opens the item of a text delta nothing announced: Bedrock's
// structured output streams its deltas alone.
func (e *responsesEvents) announceText(event *bfschemas.BifrostResponsesStreamResponse) []*bfschemas.BifrostResponsesStreamResponse {
	index := indexOf(event)
	var out []*bfschemas.BifrostResponsesStreamResponse
	if !e.added[index] {
		e.added[index] = true
		item := &textItem{id: "msg_" + rand.Text()}
		e.open[index] = item
		out = []*bfschemas.BifrostResponsesStreamResponse{
			{Type: bfschemas.ResponsesStreamResponseTypeOutputItemAdded, OutputIndex: &index, Item: messageItem(item.id, "in_progress", nil)},
			{Type: bfschemas.ResponsesStreamResponseTypeContentPartAdded, OutputIndex: &index, ContentIndex: bfschemas.Ptr(0), ItemID: &item.id, Part: outputTextPart("")},
		}
	}
	if item := e.open[index]; item != nil {
		if event.Delta != nil {
			item.text.WriteString(*event.Delta)
		}
		event.OutputIndex, event.ContentIndex, event.ItemID = &index, bfschemas.Ptr(0), &item.id
	}
	return out
}

// closeText ends the items announceText opened.
func (e *responsesEvents) closeText() []*bfschemas.BifrostResponsesStreamResponse {
	var out []*bfschemas.BifrostResponsesStreamResponse
	for _, index := range slices.Sorted(maps.Keys(e.open)) {
		item := e.open[index]
		text := item.text.String()
		message := messageItem(item.id, "completed", outputTextPart(text))
		out = append(out,
			&bfschemas.BifrostResponsesStreamResponse{Type: bfschemas.ResponsesStreamResponseTypeOutputTextDone, OutputIndex: &index, ContentIndex: bfschemas.Ptr(0), ItemID: &item.id, Text: &text},
			&bfschemas.BifrostResponsesStreamResponse{Type: bfschemas.ResponsesStreamResponseTypeContentPartDone, OutputIndex: &index, ContentIndex: bfschemas.Ptr(0), ItemID: &item.id, Part: outputTextPart(text)},
			&bfschemas.BifrostResponsesStreamResponse{Type: bfschemas.ResponsesStreamResponseTypeOutputItemDone, OutputIndex: &index, Item: message},
		)
		e.output[index] = *message
		delete(e.open, index)
	}
	return out
}

func outputTextPart(text string) *bfschemas.ResponsesMessageContentBlock {
	return &bfschemas.ResponsesMessageContentBlock{
		Type: bfschemas.ResponsesOutputMessageContentTypeText,
		Text: &text,
		ResponsesOutputMessageContentText: &bfschemas.ResponsesOutputMessageContentText{
			Annotations: []bfschemas.ResponsesOutputMessageContentTextAnnotation{},
			LogProbs:    []bfschemas.ResponsesOutputMessageContentTextLogProb{},
		},
	}
}

func indexOf(event *bfschemas.BifrostResponsesStreamResponse) int {
	if event.OutputIndex == nil {
		return 0
	}
	return *event.OutputIndex
}

func responseIDOf(event *bfschemas.BifrostResponsesStreamResponse) string {
	if event.Response != nil && event.Response.ID != nil && *event.Response.ID != "" {
		return *event.Response.ID
	}
	return "resp_" + rand.Text()
}
