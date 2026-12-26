package providers

import (
	"crypto/rand"
	"strings"

	bfschemas "github.com/maximhq/bifrost/core/schemas"
)

// chatAnswerStream turns a provider's chat chunks into Responses events. It
// keeps what bifrost's own conversion loses: every tool call of a chunk, a call
// without arguments, reasoning as an item, and the reason an answer was blocked.
type chatAnswerStream struct {
	answer  *bfschemas.BifrostResponsesResponse
	extra   bfschemas.BifrostResponseExtraFields
	stopped bool
	next    int
	open    *openChatItem
	calls   []*streamedCall
}

// openChatItem is the text, refusal or reasoning item the answer is writing.
type openChatItem struct {
	kind  chatItemKind
	index int
	id    string
	text  strings.Builder
}

type chatItemKind int

const (
	chatText chatItemKind = iota
	chatRefusal
	chatReasoning
)

// streamedCall is one tool call. It has no place in the output until its name
// arrives, which some servers send after the first arguments.
type streamedCall struct {
	key       uint16
	index     int
	announced bool
	id        string
	callID    string
	name      string
	arguments strings.Builder
}

type responsesStreamEvent = bfschemas.BifrostResponsesStreamResponse

// take converts one chunk.
func (s *chatAnswerStream) take(chunk *bfschemas.BifrostChatResponse) []*responsesStreamEvent {
	out := s.start(chunk)
	s.extra = chunk.ExtraFields
	if chunk.Usage != nil {
		s.answer.Usage = chunk.Usage.ToResponsesResponseUsage()
	}
	if chunk.SearchResults != nil {
		s.answer.SearchResults = chunk.SearchResults
	}
	if chunk.Citations != nil {
		s.answer.Citations = chunk.Citations
	}
	for i := range chunk.Choices {
		if chunk.Choices[i].Index == 0 {
			out = append(out, s.takeChoice(&chunk.Choices[i])...)
		}
	}
	return out
}

func (s *chatAnswerStream) takeChoice(choice *bfschemas.BifrostResponseChoice) []*responsesStreamEvent {
	if stringOf(choice.FinishReason) != "" {
		s.stopped, s.answer.StopReason = true, choice.FinishReason
	}
	if choice.ChatStreamResponseChoice == nil || choice.Delta == nil {
		return nil
	}
	return s.takeDelta(choice.Delta)
}

// start opens the answer with the first chunk, under the id the provider gave it.
func (s *chatAnswerStream) start(chunk *bfschemas.BifrostChatResponse) []*responsesStreamEvent {
	if s.answer != nil {
		return nil
	}
	s.answer = &bfschemas.BifrostResponsesResponse{ID: &chunk.ID, Model: chunk.Model, CreatedAt: chunk.Created}
	opened := func(kind bfschemas.ResponsesStreamResponseType) *responsesStreamEvent {
		return &responsesStreamEvent{Type: kind, Response: &bfschemas.BifrostResponsesResponse{
			ID: s.answer.ID, Model: chunk.Model, CreatedAt: chunk.Created, Status: bfschemas.Ptr("in_progress"),
		}}
	}
	return []*responsesStreamEvent{
		opened(bfschemas.ResponsesStreamResponseTypeCreated),
		opened(bfschemas.ResponsesStreamResponseTypeInProgress),
	}
}

func (s *chatAnswerStream) takeDelta(delta *bfschemas.ChatStreamResponseChoiceDelta) []*responsesStreamEvent {
	var out []*responsesStreamEvent
	out = append(out, s.write(chatReasoning, reasoningOfDelta(delta))...)
	out = append(out, s.write(chatText, stringOf(delta.Content))...)
	out = append(out, s.write(chatRefusal, stringOf(delta.Refusal))...)
	for i := range delta.ToolCalls {
		out = append(out, s.takeCall(&delta.ToolCalls[i])...)
	}
	return out
}

func reasoningOfDelta(delta *bfschemas.ChatStreamResponseChoiceDelta) string {
	if delta.Reasoning != nil && *delta.Reasoning != "" {
		return *delta.Reasoning
	}
	var text strings.Builder
	for i := range delta.ReasoningDetails {
		text.WriteString(stringOf(delta.ReasoningDetails[i].Text))
		text.WriteString(stringOf(delta.ReasoningDetails[i].Summary))
	}
	return text.String()
}

// write adds a piece to the open item of its kind, closing one of another kind.
func (s *chatAnswerStream) write(kind chatItemKind, piece string) []*responsesStreamEvent {
	if piece == "" {
		return nil
	}
	var out []*responsesStreamEvent
	if s.open == nil || s.open.kind != kind {
		out = s.closeOpen()
		s.open = &openChatItem{kind: kind, index: s.place(), id: "msg_" + rand.Text()}
		if kind == chatReasoning {
			s.open.id = "rs_" + rand.Text()
		}
		out = append(out, s.open.begin()...)
	}
	s.open.text.WriteString(piece)
	return append(out, s.open.delta(piece))
}

func (s *chatAnswerStream) place() int {
	index := s.next
	s.next++
	return index
}

func (s *chatAnswerStream) closeOpen() []*responsesStreamEvent {
	if s.open == nil {
		return nil
	}
	item := s.open
	s.open = nil
	return item.end()
}

// takeCall adds a piece to its tool call. A server that numbers every call 0
// still gives each an id of its own.
func (s *chatAnswerStream) takeCall(piece *bfschemas.ChatAssistantMessageToolCall) []*responsesStreamEvent {
	id := stringOf(piece.ID)
	call := s.callFor(piece.Index, id)
	if call.callID == "" {
		call.callID = id
	}
	if call.name == "" {
		call.name = stringOf(piece.Function.Name)
	}
	call.arguments.WriteString(piece.Function.Arguments)
	if call.announced {
		return call.delta(piece.Function.Arguments)
	}
	if call.name == "" {
		return nil
	}
	return s.announce(call)
}

func (s *chatAnswerStream) callFor(key uint16, id string) *streamedCall {
	for i := len(s.calls) - 1; i >= 0; i-- {
		call := s.calls[i]
		if call.key == key && (id == "" || call.callID == "" || call.callID == id) {
			return call
		}
	}
	call := &streamedCall{key: key, id: "fc_" + rand.Text()}
	s.calls = append(s.calls, call)
	return call
}

func (s *chatAnswerStream) announce(call *streamedCall) []*responsesStreamEvent {
	out := s.closeOpen()
	call.announced, call.index = true, s.place()
	out = append(out, &responsesStreamEvent{
		Type: bfschemas.ResponsesStreamResponseTypeOutputItemAdded, OutputIndex: &call.index, Item: call.item("in_progress", ""),
	})
	return append(out, call.delta(call.arguments.String())...)
}

// end closes what is open and sends the final event. A stream that broke off
// before its finish reason gets none.
func (s *chatAnswerStream) end() []*responsesStreamEvent {
	if !s.stopped {
		return nil
	}
	s.stopped = false
	out := s.closeOpen()
	for _, call := range s.calls {
		if !call.announced {
			out = append(out, s.announce(call)...)
		}
		out = append(out, call.end()...)
	}
	return append(out, &responsesStreamEvent{
		Type: bfschemas.ResponsesStreamResponseTypeCompleted, Response: s.answer, ExtraFields: s.extra,
	})
}

func (c *streamedCall) item(status, arguments string) *bfschemas.ResponsesMessage {
	return functionCallItem(c.id, status, &bfschemas.ResponsesToolMessage{CallID: &c.callID, Name: &c.name, Arguments: &arguments})
}

func (c *streamedCall) delta(piece string) []*responsesStreamEvent {
	if piece == "" {
		return nil
	}
	return []*responsesStreamEvent{{
		Type: bfschemas.ResponsesStreamResponseTypeFunctionCallArgumentsDelta, OutputIndex: &c.index, ItemID: &c.id, Delta: &piece,
	}}
}

func (c *streamedCall) end() []*responsesStreamEvent {
	arguments := c.arguments.String()
	return []*responsesStreamEvent{
		{Type: bfschemas.ResponsesStreamResponseTypeFunctionCallArgumentsDone, OutputIndex: &c.index, ItemID: &c.id, Arguments: &arguments},
		{Type: bfschemas.ResponsesStreamResponseTypeOutputItemDone, OutputIndex: &c.index, Item: c.item("completed", arguments)},
	}
}

func (o *openChatItem) begin() []*responsesStreamEvent {
	if o.kind == chatReasoning {
		return []*responsesStreamEvent{
			{Type: bfschemas.ResponsesStreamResponseTypeOutputItemAdded, OutputIndex: &o.index, Item: reasoningItemOf(o.id)},
			o.part(bfschemas.ResponsesStreamResponseTypeReasoningSummaryPartAdded, ""),
		}
	}
	return []*responsesStreamEvent{
		{Type: bfschemas.ResponsesStreamResponseTypeOutputItemAdded, OutputIndex: &o.index, Item: messageItem(o.id, "in_progress", nil)},
		o.part(bfschemas.ResponsesStreamResponseTypeContentPartAdded, ""),
	}
}

func (o *openChatItem) delta(piece string) *responsesStreamEvent {
	event := &responsesStreamEvent{Type: bfschemas.ResponsesStreamResponseTypeOutputTextDelta, Delta: &piece}
	switch o.kind {
	case chatReasoning:
		event.Type = bfschemas.ResponsesStreamResponseTypeReasoningSummaryTextDelta
	case chatRefusal:
		event.Type = bfschemas.ResponsesStreamResponseTypeRefusalDelta
	default:
	}
	return o.placed(event)
}

func (o *openChatItem) end() []*responsesStreamEvent {
	text := o.text.String()
	written := &responsesStreamEvent{Type: bfschemas.ResponsesStreamResponseTypeOutputTextDone, Text: &text}
	partDone := bfschemas.ResponsesStreamResponseTypeContentPartDone
	item := messageItem(o.id, "completed", o.block(text))
	switch o.kind {
	case chatReasoning:
		written.Type = bfschemas.ResponsesStreamResponseTypeReasoningSummaryTextDone
		partDone = bfschemas.ResponsesStreamResponseTypeReasoningSummaryPartDone
		item = reasoningItemOf(o.id)
		addReasoningText(item, text, nil)
	case chatRefusal:
		written = &responsesStreamEvent{Type: bfschemas.ResponsesStreamResponseTypeRefusalDone, Refusal: &text}
	default:
	}
	return []*responsesStreamEvent{
		o.placed(written),
		o.part(partDone, text),
		{Type: bfschemas.ResponsesStreamResponseTypeOutputItemDone, OutputIndex: &o.index, Item: item},
	}
}

func (o *openChatItem) part(kind bfschemas.ResponsesStreamResponseType, text string) *responsesStreamEvent {
	return o.placed(&responsesStreamEvent{Type: kind, Part: o.block(text)})
}

func (o *openChatItem) block(text string) *bfschemas.ResponsesMessageContentBlock {
	switch o.kind {
	case chatReasoning:
		return &bfschemas.ResponsesMessageContentBlock{Type: "summary_text", Text: &text}
	case chatRefusal:
		return refusalPart(text)
	default:
		return outputTextPart(text)
	}
}

// placed gives an event its item, and its part: reasoning numbers its parts as
// summaries, a message as contents.
func (o *openChatItem) placed(event *responsesStreamEvent) *responsesStreamEvent {
	event.OutputIndex, event.ItemID = &o.index, &o.id
	if o.kind == chatReasoning {
		event.SummaryIndex = bfschemas.Ptr(0)
	} else {
		event.ContentIndex = bfschemas.Ptr(0)
	}
	return event
}
