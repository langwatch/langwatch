package providers

import (
	"cmp"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"reflect"
	"slices"

	bfschemas "github.com/maximhq/bifrost/core/schemas"
)

// Bifrost forces its schema tool, and reads the answer as if the model could
// write nothing else. A Claude model that may not be forced gets the tool from
// the gateway instead, free to call it, and the gateway reads the call back into
// the answer. A model that writes prose all the same is passed on as it is.

// askedTool names the schema tool the gateway sent itself, empty when it sent
// none.
type askedTool string

// askInstruction is what the model is told in place of being forced.
func (a askedTool) askInstruction() string {
	return "Give your answer only by calling the tool " + string(a) + ", exactly once. Write no other text."
}

// schemaToolSpec is the schema as a tool.
type schemaToolSpec struct {
	name        askedTool
	description *string
	parameters  *bfschemas.ToolFunctionParameters
	// whole is false when bifrost's tool type has no field for part of the schema.
	whole bool
}

func newSchemaToolSpec(name string, schema any) (schemaToolSpec, error) {
	raw, err := json.Marshal(schema)
	if err != nil {
		return schemaToolSpec{}, fmt.Errorf("read the JSON schema: %w", err)
	}
	parameters := &bfschemas.ToolFunctionParameters{}
	if err := json.Unmarshal(raw, parameters); err != nil {
		return schemaToolSpec{}, fmt.Errorf("read the JSON schema: %w", err)
	}
	description := bfschemas.Ptr("Returns structured JSON output")
	if parameters.Description != nil && *parameters.Description != "" {
		description = parameters.Description
	}
	sent, err := json.Marshal(parameters)
	if err != nil {
		return schemaToolSpec{}, fmt.Errorf("write the JSON schema: %w", err)
	}
	return schemaToolSpec{
		name: askedTool("bf_so_" + cmp.Or(name, "json_response")), description: description, parameters: parameters,
		whole: sameJSON(raw, sent),
	}, nil
}

func sameJSON(a, b []byte) bool {
	var one, other any
	return json.Unmarshal(a, &one) == nil && json.Unmarshal(b, &other) == nil && reflect.DeepEqual(one, other)
}

// askForChatSchema swaps a chat request's schema for a tool the model may call,
// and tells it to when asked. An untold model keeps the request bifrost makes,
// so its schema goes to bifrost when the tool cannot carry all of it.
func askForChatSchema(req *bfschemas.BifrostChatRequest, tell bool) (askedTool, error) {
	p := req.Params
	schema, name, _ := jsonSchemaFromResponseFormat(p.ResponseFormat)
	spec, err := newSchemaToolSpec(name, schema)
	if !tell && !spec.whole {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	p.ResponseFormat = nil
	p.Tools = append([]bfschemas.ChatTool{{
		Type:     bfschemas.ChatToolTypeFunction,
		Function: &bfschemas.ChatToolFunction{Name: string(spec.name), Description: spec.description, Parameters: spec.parameters},
	}}, p.Tools...)
	p.ToolChoice = &bfschemas.ChatToolChoice{ChatToolChoiceStr: bfschemas.Ptr(string(bfschemas.ChatToolChoiceTypeAuto))}
	if !tell {
		return spec.name, nil
	}

	req.Input = instructed(req.Input, bfschemas.ChatMessage{
		Role:    bfschemas.ChatMessageRoleSystem,
		Content: &bfschemas.ChatMessageContent{ContentStr: bfschemas.Ptr(spec.name.askInstruction())},
	}, func(message *bfschemas.ChatMessage) *bfschemas.ChatMessageRole { return &message.Role })
	return spec.name, nil
}

// askForResponsesSchema is askForChatSchema for a Responses request.
func askForResponsesSchema(req *bfschemas.BifrostResponsesRequest, tell bool) (askedTool, error) {
	p := req.Params
	format := p.Text.Format
	var schema any = format.JSONSchema
	name := stringOf(format.Name)
	if own := format.JSONSchema; own != nil && own.Schema != nil {
		schema, name = *own.Schema, cmp.Or(name, stringOf(own.Name))
	}
	spec, err := newSchemaToolSpec(name, schema)
	if !tell && !spec.whole {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	if !tell { // bifrost has the description on the tool alone, and no title
		spec.parameters.Title, spec.parameters.Description = nil, nil
	}
	p.Text = nil
	p.Tools = append([]bfschemas.ResponsesTool{{
		Type: bfschemas.ResponsesToolTypeFunction, Name: bfschemas.Ptr(string(spec.name)), Description: spec.description,
		ResponsesToolFunction: &bfschemas.ResponsesToolFunction{Parameters: spec.parameters.Normalized()},
	}}, p.Tools...)
	if !tell {
		return spec.name, nil
	}
	p.ToolChoice = &bfschemas.ResponsesToolChoice{ResponsesToolChoiceStr: bfschemas.Ptr(string(bfschemas.ResponsesToolChoiceTypeAuto))}

	req.Input = instructed(req.Input, bfschemas.ResponsesMessage{
		Type:    bfschemas.Ptr(bfschemas.ResponsesMessageTypeMessage),
		Role:    bfschemas.Ptr(bfschemas.ResponsesInputMessageRoleSystem),
		Content: &bfschemas.ResponsesMessageContent{ContentStr: bfschemas.Ptr(spec.name.askInstruction())},
	}, func(item *bfschemas.ResponsesMessage) *bfschemas.ResponsesMessageRoleType { return item.Role })
	return spec.name, nil
}

// instructed puts the instruction after the caller's own system messages. A
// conversation of system messages alone keeps its last one as the user's turn:
// bifrost does so for a lone system message, and would no longer see it.
func instructed[M any, R ~string](input []M, instruction M, roleOf func(*M) *R) []M {
	at := 0
	for at < len(input) && isSystemRole(roleOf(&input[at])) {
		at++
	}
	out := append(slices.Clone(input[:at]), instruction)
	if at == 0 || at < len(input) {
		return append(out, input[at:]...)
	}
	last := input[at-1]
	*roleOf(&last) = "user"
	out[at-1], out[at] = instruction, last
	return out
}

func isSystemRole[R ~string](role *R) bool {
	return role != nil && (*role == "system" || *role == "developer")
}

// liftChat puts the arguments of the schema tool in the message, in place of
// any words beside the call. The caller's own tool calls stay.
func (a askedTool) liftChat(resp *bfschemas.BifrostChatResponse) {
	if a == "" || resp == nil {
		return
	}
	for i := range resp.Choices {
		choice := &resp.Choices[i]
		if choice.ChatNonStreamResponseChoice == nil || choice.Message == nil || choice.Message.ChatAssistantMessage == nil {
			continue
		}
		calls, answer := a.splitCalls(choice.Message.ToolCalls)
		if answer == nil {
			continue
		}
		choice.Message.Content = &bfschemas.ChatMessageContent{ContentStr: answer}
		choice.Message.ToolCalls = calls
		choice.FinishReason = answeredStop(choice.FinishReason, len(calls))
	}
}

// splitCalls parts the caller's tool calls, numbered anew, from the arguments of
// the schema tool, nil when the model did not call it.
func (a askedTool) splitCalls(all []bfschemas.ChatAssistantMessageToolCall) (calls []bfschemas.ChatAssistantMessageToolCall, answer *string) {
	for _, call := range all {
		if stringOf(call.Function.Name) != string(a) {
			call.Index = uint16(len(calls))
			calls = append(calls, call)
		} else if answer == nil {
			answer = argumentsOrObject(&call.Function.Arguments)
		}
	}
	return calls, answer
}

// answeredStop is the stop reason once the schema tool's call became the answer.
func answeredStop(reason *string, calls int) *string {
	if calls == 0 && stringOf(reason) == string(bfschemas.BifrostFinishReasonToolCalls) {
		return bfschemas.Ptr(string(bfschemas.BifrostFinishReasonStop))
	}
	return reason
}

// liftResponses is liftChat for a Responses answer.
func (a askedTool) liftResponses(resp *bfschemas.BifrostResponsesResponse) {
	if a == "" || resp == nil {
		return
	}
	var output []bfschemas.ResponsesMessage
	calls, answered := 0, false
	for _, item := range resp.Output {
		switch {
		case a.isCall(&item):
			if !answered {
				output = append(output, *messageItem("msg_"+rand.Text(), "completed", outputTextPart(*argumentsOrObject(item.Arguments))))
			}
			answered = true
			continue
		case isItem(&item, bfschemas.ResponsesMessageTypeMessage):
			continue
		case isItem(&item, bfschemas.ResponsesMessageTypeFunctionCall):
			calls++
		}
		output = append(output, item)
	}
	if !answered {
		return
	}
	resp.Output = output
	resp.StopReason = answeredStop(resp.StopReason, calls)
}

func (a askedTool) isCall(item *bfschemas.ResponsesMessage) bool {
	return isItem(item, bfschemas.ResponsesMessageTypeFunctionCall) && item.ResponsesToolMessage != nil && stringOf(item.Name) == string(a)
}

func isItem(item *bfschemas.ResponsesMessage, kind bfschemas.ResponsesMessageType) bool {
	return item != nil && item.Type != nil && *item.Type == kind
}
