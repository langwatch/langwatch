package providers

import (
	"strings"

	bfschemas "github.com/maximhq/bifrost/core/schemas"
)

// A streamed answer ends with the same items, in the same order, as one that is
// not streamed. Words are held, since a call of the schema tool drops them, and
// so is what follows them.

// askedChatStream reads the schema tool's call out of a chat stream. The JSON
// streams as it arrives.
type askedChatStream struct {
	tool askedTool
	// places holds each call's index without the schema tool, nil for its own.
	places map[uint16]*uint16
	calls  uint16
	// answer is the schema call's index, nil until the model calls it.
	answer  *uint16
	written bool
	words   strings.Builder
	last    bfschemas.BifrostChatResponse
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
	s.last = *chunk
	choice := &chunk.Choices[0]
	if choice.ChatStreamResponseChoice == nil || choice.Delta == nil {
		choice.ChatStreamResponseChoice = &bfschemas.ChatStreamResponseChoice{Delta: &bfschemas.ChatStreamResponseChoiceDelta{}}
	}
	delta := choice.Delta
	s.words.WriteString(stringOf(delta.Content))
	delta.Content = nil
	calls, answer := s.split(delta.ToolCalls)
	delta.ToolCalls = calls
	if stringOf(choice.FinishReason) != "" {
		answer += s.remainder()
		choice.FinishReason = answeredStop(choice.FinishReason, int(s.calls))
	}
	if answer != "" {
		s.written = true
		delta.Content = &answer
	}
}

// remainder is what the finished answer still lacks: the held words when the
// model did not call the schema tool, or the empty arguments when it did.
func (s *askedChatStream) remainder() string {
	words := s.words.String()
	s.words.Reset()
	switch {
	case s.answer == nil:
		return words
	case !s.written:
		return *argumentsOrObject(nil)
	default:
		return ""
	}
}

// cut is a chunk with the words held when the stream ends early, nil without any.
func (s *askedChatStream) cut() *bfschemas.BifrostChatResponse {
	if s == nil || s.answer != nil || s.words.Len() == 0 {
		return nil
	}
	chunk := s.last
	chunk.Usage = nil
	chunk.Choices = []bfschemas.BifrostResponseChoice{{ChatStreamResponseChoice: &bfschemas.ChatStreamResponseChoice{
		Delta: &bfschemas.ChatStreamResponseChoiceDelta{Content: bfschemas.Ptr(s.remainder())},
	}}}
	return &chunk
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
	places map[int]int
	// schema and words mark the items of the schema tool and of plain words.
	schema map[int]bool
	words  map[int]bool
	calls  int
	// answer is the schema call's item, nil until the model calls it.
	answer  *int
	written bool
	// held are the events from the first words on, until the answer is known.
	held []*bfschemas.BifrostResponsesStreamResponse
}

func (a askedTool) responsesStream() *askedResponsesStream {
	if a == "" {
		return nil
	}
	return &askedResponsesStream{tool: a, places: map[int]int{}, schema: map[int]bool{}, words: map[int]bool{}}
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
		s.words[indexOf(event)] = true
	default:
	}
	index := indexOf(event)
	switch {
	case event.OutputIndex == nil:
		return []*bfschemas.BifrostResponsesStreamResponse{event}
	case s.schema[index]:
		return s.answerPart(event)
	case s.answer == nil && (s.words[index] || len(s.held) > 0):
		s.held = append(s.held, event)
		return nil
	case s.words[index]:
		return nil
	default:
		return []*bfschemas.BifrostResponsesStreamResponse{s.placed(event)}
	}
}

// meet notes what kind of item begins.
func (s *askedResponsesStream) meet(event *bfschemas.BifrostResponsesStreamResponse) {
	switch index := indexOf(event); {
	case s.tool.isCall(event.Item):
		s.schema[index] = true
	case isItem(event.Item, bfschemas.ResponsesMessageTypeFunctionCall):
		s.calls++
	case isItem(event.Item, bfschemas.ResponsesMessageTypeMessage):
		s.words[index] = true
	}
}

// answerPart is what an event of the schema tool's call becomes: its beginning
// settles the held events, and its arguments are the text. A call that streams
// no pieces has them whole at its end.
func (s *askedResponsesStream) answerPart(event *bfschemas.BifrostResponsesStreamResponse) []*bfschemas.BifrostResponsesStreamResponse {
	index := indexOf(event)
	if s.answer == nil {
		s.answer = &index
		out := s.release()
		s.place(index)
		return out
	}
	if index != *s.answer {
		return nil
	}
	switch event.Type {
	case bfschemas.ResponsesStreamResponseTypeFunctionCallArgumentsDelta:
		return s.write(stringOf(event.Delta))
	case bfschemas.ResponsesStreamResponseTypeFunctionCallArgumentsDone:
		if !s.written {
			return s.write(stringOf(event.Arguments))
		}
	default:
	}
	return nil
}

// write is the next piece of the answer.
func (s *askedResponsesStream) write(text string) []*bfschemas.BifrostResponsesStreamResponse {
	if text == "" {
		return nil
	}
	s.written = true
	return []*bfschemas.BifrostResponsesStreamResponse{{
		Type: bfschemas.ResponsesStreamResponseTypeOutputTextDelta, OutputIndex: bfschemas.Ptr(s.place(*s.answer)),
		ContentIndex: bfschemas.Ptr(0), Delta: &text,
	}}
}

// release hands out the held events, without the words once there is an answer.
func (s *askedResponsesStream) release() []*bfschemas.BifrostResponsesStreamResponse {
	if s == nil {
		return nil
	}
	var out []*bfschemas.BifrostResponsesStreamResponse
	for _, event := range s.held {
		if s.answer == nil || !s.words[indexOf(event)] {
			out = append(out, s.placed(event))
		}
	}
	s.held = nil
	return out
}

func (s *askedResponsesStream) placed(event *bfschemas.BifrostResponsesStreamResponse) *bfschemas.BifrostResponsesStreamResponse {
	event.OutputIndex = bfschemas.Ptr(s.place(indexOf(event)))
	return event
}

func (s *askedResponsesStream) place(index int) int {
	place, known := s.places[index]
	if !known {
		place = len(s.places)
		s.places[index] = place
	}
	return place
}

// end hands out what is still held, then the final event.
func (s *askedResponsesStream) end(event *bfschemas.BifrostResponsesStreamResponse) []*bfschemas.BifrostResponsesStreamResponse {
	out := s.release()
	if s.answer != nil && !s.written {
		out = append(out, s.write(*argumentsOrObject(nil))...)
	}
	if event.Response != nil {
		s.tool.liftResponses(event.Response)
		if s.answer != nil {
			event.Response.StopReason = answeredStop(event.Response.StopReason, s.calls)
		}
	}
	return append(out, event)
}
