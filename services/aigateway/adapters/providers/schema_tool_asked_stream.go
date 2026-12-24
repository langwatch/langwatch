package providers

import (
	"strings"

	bfschemas "github.com/maximhq/bifrost/core/schemas"
)

// askedChatStream reads the schema tool's call out of a chat stream. The JSON
// streams as it arrives. Words are held until the end, and dropped when the
// model answered with the tool.
type askedChatStream struct {
	tool askedTool
	// places holds each call's index without the schema tool, nil for its own.
	places   map[uint16]*uint16
	calls    uint16
	answer   *uint16
	answered bool
	words    strings.Builder
}

func (a askedTool) chatStream() *askedChatStream {
	if a == "" {
		return nil
	}
	return &askedChatStream{tool: a, places: map[uint16]*uint16{}}
}

// take rewrites one chunk in place.
func (s *askedChatStream) take(chunk *bfschemas.BifrostChatResponse) {
	if s == nil || len(chunk.Choices) == 0 {
		return
	}
	choice := &chunk.Choices[0]
	if choice.ChatStreamResponseChoice == nil || choice.Delta == nil {
		choice.ChatStreamResponseChoice = &bfschemas.ChatStreamResponseChoice{Delta: &bfschemas.ChatStreamResponseChoiceDelta{}}
	}
	delta := choice.Delta
	if delta.Content != nil {
		s.words.WriteString(*delta.Content)
		delta.Content = nil
	}
	calls, answer := s.split(delta.ToolCalls)
	delta.ToolCalls = calls
	if answer != "" {
		s.answered = true
		delta.Content = &answer
	}
	if stringOf(choice.FinishReason) == "" {
		return
	}
	if !s.answered && s.words.Len() > 0 {
		delta.Content = bfschemas.Ptr(s.words.String())
	}
	choice.FinishReason = answeredStop(choice.FinishReason, int(s.calls))
}

// split parts the caller's tool calls from the arguments of the schema tool.
func (s *askedChatStream) split(all []bfschemas.ChatAssistantMessageToolCall) (calls []bfschemas.ChatAssistantMessageToolCall, answer string) {
	for _, call := range all {
		place, known := s.places[call.Index]
		if !known {
			if stringOf(call.Function.Name) != string(s.tool) {
				place = bfschemas.Ptr(s.calls)
				s.calls++
			} else if s.answer == nil {
				s.answer = bfschemas.Ptr(call.Index)
			}
			s.places[call.Index] = place
		}
		if place != nil {
			call.Index = *place
			calls = append(calls, call)
		} else if *s.answer == call.Index {
			answer += call.Function.Arguments
		}
	}
	return calls, answer
}

// askedResponsesStream is askedChatStream for Responses events.
type askedResponsesStream struct {
	tool askedTool
	// places numbers the items the caller sees, in the order they appear.
	places   map[int]int
	schema   map[int]bool
	calls    int
	answer   *int
	answered bool
	words    []*bfschemas.BifrostResponsesStreamResponse
	spoken   map[int]bool
}

func (a askedTool) responsesStream() *askedResponsesStream {
	if a == "" {
		return nil
	}
	return &askedResponsesStream{tool: a, places: map[int]int{}, schema: map[int]bool{}, spoken: map[int]bool{}}
}

// take returns the events the caller gets for one of the provider's.
func (s *askedResponsesStream) take(event *bfschemas.BifrostResponsesStreamResponse) []*bfschemas.BifrostResponsesStreamResponse {
	if s == nil {
		return []*bfschemas.BifrostResponsesStreamResponse{event}
	}
	switch event.Type {
	case bfschemas.ResponsesStreamResponseTypeCompleted, bfschemas.ResponsesStreamResponseTypeIncomplete, bfschemas.ResponsesStreamResponseTypeFailed:
		return s.end(event)
	case bfschemas.ResponsesStreamResponseTypeOutputItemAdded:
		s.meet(event)
	case bfschemas.ResponsesStreamResponseTypeOutputTextDelta:
		s.spoken[indexOf(event)] = true
	default:
	}
	index := indexOf(event)
	switch {
	case event.OutputIndex == nil:
		return []*bfschemas.BifrostResponsesStreamResponse{event}
	case s.schema[index]:
		return s.answerPart(event)
	case s.spoken[index]:
		s.words = append(s.words, event)
		return nil
	default:
		return []*bfschemas.BifrostResponsesStreamResponse{s.placed(event)}
	}
}

// meet notes what kind of item begins.
func (s *askedResponsesStream) meet(event *bfschemas.BifrostResponsesStreamResponse) {
	index := indexOf(event)
	switch {
	case s.tool.isCall(event.Item):
		s.schema[index] = true
		if s.answer == nil {
			s.answer = &index
		}
	case isItem(event.Item, bfschemas.ResponsesMessageTypeFunctionCall):
		s.calls++
	case isItem(event.Item, bfschemas.ResponsesMessageTypeMessage):
		s.spoken[index] = true
	}
}

// answerPart is the text a piece of the schema tool's arguments becomes. A call
// that streams no pieces has them whole at its end.
func (s *askedResponsesStream) answerPart(event *bfschemas.BifrostResponsesStreamResponse) []*bfschemas.BifrostResponsesStreamResponse {
	var text *string
	switch event.Type {
	case bfschemas.ResponsesStreamResponseTypeFunctionCallArgumentsDelta:
		text = event.Delta
	case bfschemas.ResponsesStreamResponseTypeFunctionCallArgumentsDone:
		if !s.answered {
			text = argumentsOrObject(event.Arguments)
		}
	default:
	}
	if stringOf(text) == "" || indexOf(event) != *s.answer {
		return nil
	}
	s.answered = true
	return []*bfschemas.BifrostResponsesStreamResponse{s.placed(&bfschemas.BifrostResponsesStreamResponse{
		Type: bfschemas.ResponsesStreamResponseTypeOutputTextDelta, OutputIndex: event.OutputIndex,
		ContentIndex: bfschemas.Ptr(0), Delta: text, ExtraFields: event.ExtraFields,
	})}
}

func (s *askedResponsesStream) placed(event *bfschemas.BifrostResponsesStreamResponse) *bfschemas.BifrostResponsesStreamResponse {
	place, known := s.places[indexOf(event)]
	if !known {
		place = len(s.places)
		s.places[indexOf(event)] = place
	}
	event.OutputIndex = &place
	return event
}

// end hands out the held words when they are the answer, then the final event.
func (s *askedResponsesStream) end(event *bfschemas.BifrostResponsesStreamResponse) []*bfschemas.BifrostResponsesStreamResponse {
	var out []*bfschemas.BifrostResponsesStreamResponse
	if !s.answered {
		for _, held := range s.words {
			out = append(out, s.placed(held))
		}
	}
	s.words = nil
	if event.Response != nil {
		s.tool.liftResponses(event.Response)
		if s.answered {
			event.Response.StopReason = answeredStop(event.Response.StopReason, s.calls)
		}
	}
	return append(out, event)
}
