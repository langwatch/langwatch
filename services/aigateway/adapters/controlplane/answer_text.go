package controlplane

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"strconv"
	"strings"

	"github.com/tidwall/gjson"
)

// answerText is what a guardrail judges of a model's answer: the text and the
// tool calls the caller receives, in every format the gateway serves, streamed
// or not. Reasoning is left out. A body it finds no text in, or cannot read to
// its end, is judged as it is, so no part of an answer goes unjudged.
func answerText(body []byte) string {
	answer := answerParts{seen: map[string]int{}}
	if err := walkAnswer(body, answer.read); err != nil {
		return string(body)
	}
	if text := answer.text(); text != "" {
		return text
	}
	return string(body)
}

// answerParts joins the pieces of each part of an answer, in the order the
// parts started. A key names one part, such as one choice or one tool call.
type answerParts struct {
	seen  map[string]int
	parts []*strings.Builder
}

func (a *answerParts) add(key, piece string) {
	if piece == "" {
		return
	}
	i, ok := a.seen[key]
	if !ok {
		i = len(a.parts)
		a.seen[key] = i
		a.parts = append(a.parts, &strings.Builder{})
	}
	a.parts[i].WriteString(piece)
}

// addCall adds a tool's name apart from its arguments, which stream after it.
func (a *answerParts) addCall(key, name, arguments string) {
	a.add(key+"/name", name)
	a.add(key, arguments)
}

func (a *answerParts) has(prefix string) bool {
	for key := range a.seen {
		if strings.HasPrefix(key, prefix) {
			return true
		}
	}
	return false
}

func (a *answerParts) text() string {
	texts := make([]string, 0, len(a.parts))
	for _, part := range a.parts {
		texts = append(texts, part.String())
	}
	return strings.Join(texts, "\n")
}

// read takes one whole answer or one event of a streamed one.
func (a *answerParts) read(event gjson.Result) {
	kind := event.Get("type").String()
	switch {
	case event.Get("choices").IsArray():
		a.readChat(event)
	case event.Get("candidates").IsArray():
		a.readGemini(event)
	case strings.HasPrefix(kind, "response."):
		a.readResponsesEvent(kind, event)
	case event.Get("output").IsArray():
		a.readResponsesOutput(event.Get("output"))
	case strings.HasPrefix(kind, "content_block_"):
		a.readAnthropicEvent(event)
	case strings.HasPrefix(kind, "transcript.text."):
		a.readTranscript(kind, event)
	case event.Get("content").IsArray():
		for i, block := range event.Get("content").Array() {
			a.readAnthropicBlock(strconv.Itoa(i), block)
		}
	}
}

func (a *answerParts) readChat(event gjson.Result) {
	for i, choice := range event.Get("choices").Array() {
		key := indexOf(choice, i)
		message := choice.Get("message")
		if !message.Exists() {
			message = choice.Get("delta")
		}
		a.readText(key, message.Get("content"))
		a.add(key+"/refusal", message.Get("refusal").String())
		a.add(key+"/audio", message.Get("audio.transcript").String())
		a.addCall(key+"/function", message.Get("function_call.name").String(), message.Get("function_call.arguments").String())
		for j, call := range message.Get("tool_calls").Array() {
			callKey := key + "/call" + indexOf(call, j)
			a.addCall(callKey, call.Get("function.name").String(), call.Get("function.arguments").String())
			a.addCall(callKey, call.Get("custom.name").String(), call.Get("custom.input").String())
		}
	}
}

// readText takes a content that is a string, or a list of parts with a text.
func (a *answerParts) readText(key string, content gjson.Result) {
	if content.Type == gjson.String {
		a.add(key, content.String())
		return
	}
	for i, part := range content.Array() {
		partKey := key + "/part" + indexOf(part, i)
		if text := part.Get("text"); text.Type == gjson.String {
			a.add(partKey, text.String())
		}
		a.add(partKey+"/refusal", part.Get("refusal").String())
	}
}

func (a *answerParts) readGemini(event gjson.Result) {
	for i, candidate := range event.Get("candidates").Array() {
		key := indexOf(candidate, i)
		for _, part := range candidate.Get("content.parts").Array() {
			if part.Get("thought").Bool() {
				continue
			}
			a.add(key, part.Get("text").String())
			a.add(key+"/code", part.Get("executableCode.code").String())
			a.add(key+"/result", part.Get("codeExecutionResult.output").String())
			if call := part.Get("functionCall"); call.Exists() {
				a.addCall(key+"/call"+strconv.Itoa(len(a.parts)), call.Get("name").String(), call.Get("args").Raw)
			}
		}
	}
}

func (a *answerParts) readAnthropicEvent(event gjson.Result) {
	key := indexOf(event, 0)
	if block := event.Get("content_block"); block.Exists() {
		a.add(key, block.Get("text").String())
		a.add(key+"/name", block.Get("name").String())
	}
	a.add(key, event.Get("delta.text").String())
	a.add(key, event.Get("delta.partial_json").String())
}

func (a *answerParts) readAnthropicBlock(key string, block gjson.Result) {
	a.add(key, block.Get("text").String())
	if input := block.Get("input"); input.Exists() {
		a.addCall(key, block.Get("name").String(), input.Raw)
	}
}

// responsesPieces are the events of a streamed Responses answer that carry the
// next piece of a text, a refusal or a tool call.
var responsesPieces = map[string]bool{
	"response.output_text.delta":                true,
	"response.refusal.delta":                    true,
	"response.function_call_arguments.delta":    true,
	"response.custom_tool_call_input.delta":     true,
	"response.mcp_call_arguments.delta":         true,
	"response.code_interpreter_call_code.delta": true,
}

func (a *answerParts) readResponsesEvent(kind string, event gjson.Result) {
	key := "item" + event.Get("output_index").String() + "/"
	if responsesPieces[kind] {
		a.add(key+event.Get("content_index").String(), event.Get("delta").String())
		return
	}
	switch kind {
	case "response.output_item.added":
		a.add(key+"name", event.Get("item.name").String())
	case "response.output_item.done":
		if !a.has(key) {
			a.readResponsesItem(key, event.Get("item"))
		}
	case "response.completed", "response.incomplete", "response.failed":
		a.readResponsesOutput(event.Get("response.output"))
	}
}

// readResponsesOutput takes the whole answer, leaving out the items whose
// pieces were read while it streamed.
func (a *answerParts) readResponsesOutput(output gjson.Result) {
	for i, item := range output.Array() {
		if key := "item" + strconv.Itoa(i) + "/"; !a.has(key) {
			a.readResponsesItem(key, item)
		}
	}
}

func (a *answerParts) readResponsesItem(key string, item gjson.Result) {
	if item.Get("type").String() == "reasoning" {
		return
	}
	a.readText(key, item.Get("content"))
	a.add(key+"name", item.Get("name").String())
	for _, field := range []string{"arguments", "input", "code"} {
		a.add(key+field, item.Get(field).String())
	}
}

func (a *answerParts) readTranscript(kind string, event gjson.Result) {
	switch {
	case kind == "transcript.text.delta":
		a.add("transcript", event.Get("delta").String())
	case !a.has("transcript"):
		a.add("transcript", event.Get("text").String())
	}
}

// indexOf is the part's own index, or its place in the list when it has none.
func indexOf(part gjson.Result, place int) string {
	if index := part.Get("index"); index.Exists() {
		return index.String()
	}
	return strconv.Itoa(place)
}

var errNotJSON = errors.New("the answer is not JSON")

// walkAnswer calls read with the one answer of a JSON body, or with each event
// of a streamed one: SSE frames, or JSON objects one after another or in a list.
func walkAnswer(body []byte, read func(gjson.Result)) error {
	if start := bytes.TrimLeft(body, " \t\r\n"); len(start) > 0 && start[0] != '{' && start[0] != '[' {
		return walkFrames(start, read)
	}
	decoder := json.NewDecoder(bytes.NewReader(body))
	for {
		var value json.RawMessage
		switch err := decoder.Decode(&value); {
		case errors.Is(err, io.EOF):
			return nil
		case err != nil:
			return err
		}
		readEach(gjson.ParseBytes(value), read)
	}
}

// readEach calls read with the event, or with each event of a list.
func readEach(event gjson.Result, read func(gjson.Result)) {
	if !event.IsArray() {
		read(event)
		return
	}
	for _, item := range event.Array() {
		read(item)
	}
}

// walkFrames reads SSE. The lines of one frame's data join with a line break.
func walkFrames(body []byte, read func(gjson.Result)) error {
	var data []byte
	for line := range bytes.Lines(body) {
		line = bytes.TrimRight(line, "\r\n")
		if len(line) == 0 {
			if err := readFrame(data, read); err != nil {
				return err
			}
			data = data[:0]
			continue
		}
		field, value, _ := bytes.Cut(line, []byte(":"))
		switch string(field) {
		case "data":
			data = append(append(data, bytes.TrimPrefix(value, []byte(" "))...), '\n')
		case "", "event", "id", "retry":
		default:
			return errNotJSON
		}
	}
	return readFrame(data, read)
}

// readFrame calls read with the data of one frame, which the next one reuses.
func readFrame(data []byte, read func(gjson.Result)) error {
	payload := bytes.TrimSpace(data)
	if len(payload) == 0 || string(payload) == "[DONE]" {
		return nil
	}
	if !gjson.ValidBytes(payload) {
		return errNotJSON
	}
	read(gjson.ParseBytes(bytes.Clone(payload)))
	return nil
}
