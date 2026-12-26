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
// or not. Only reasoning is left out: a block of an unknown kind is judged as its
// JSON, and so is a body with nothing in it to read, or one cut short.
func answerText(body []byte) string {
	answer := newAnswerParts()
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
	seen  map[string]*answerPart
	parts []*answerPart
}

type answerPart struct {
	key    string
	pieces strings.Builder
	// initial stands when no piece follows: the empty arguments of a call, or
	// the JSON of a block of an unknown kind.
	initial string
	isCall  bool
}

func newAnswerParts() answerParts {
	return answerParts{seen: map[string]*answerPart{}}
}

func (a *answerParts) part(key string) *answerPart {
	part, ok := a.seen[key]
	if !ok {
		part = &answerPart{key: key}
		a.seen[key] = part
		a.parts = append(a.parts, part)
	}
	return part
}

func (a *answerParts) add(key, piece string) {
	if piece != "" {
		a.part(key).pieces.WriteString(piece)
	}
}

// addCall adds a tool's name apart from its arguments, which stream after it.
func (a *answerParts) addCall(key, name, arguments string) {
	for _, half := range [][2]string{{key + "/name", name}, {key, arguments}} {
		if half[1] != "" {
			a.add(half[0], half[1])
			a.part(half[0]).isCall = true
		}
	}
}

// addBlock adds a block of an unknown kind as its JSON.
func (a *answerParts) addBlock(key string, block gjson.Result) {
	part := a.part(key)
	part.initial, part.isCall = block.Raw, true
}

// fill takes the parts of other that have not been read yet.
func (a *answerParts) fill(other answerParts) {
	for _, part := range other.parts {
		if _, ok := a.seen[part.key]; !ok {
			a.seen[part.key] = part
			a.parts = append(a.parts, part)
		}
	}
}

// text is every text, then every call and every block of an unknown kind.
func (a *answerParts) text() string {
	var texts, calls []string
	for _, part := range a.parts {
		text := part.pieces.String()
		if text == "" {
			text = part.initial
		}
		switch {
		case text == "":
		case part.isCall:
			calls = append(calls, text)
		default:
			texts = append(texts, text)
		}
	}
	return strings.Join(append(texts, calls...), "\n")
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

// isReasoning tells the kinds of block a model thinks in.
func isReasoning(block gjson.Result) bool {
	switch block.Get("type").String() {
	case "reasoning", "reasoning_text", "summary_text", "thinking", "redacted_thinking":
		return true
	}
	return false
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
			a.readChatCall(key+"/call"+indexOf(call, j), call)
		}
		a.readChatLists(key, message)
	}
}

func (a *answerParts) readChatCall(key string, call gjson.Result) {
	switch call.Get("type").String() {
	case "", "function", "custom":
		a.addCall(key, call.Get("function.name").String(), call.Get("function.arguments").String())
		a.addCall(key, call.Get("custom.name").String(), call.Get("custom.input").String())
	default:
		a.addBlock(key, call)
	}
}

// readChatLists adds the lists of blocks some providers put beside the content,
// such as pictures.
func (a *answerParts) readChatLists(key string, message gjson.Result) {
	message.ForEach(func(field, value gjson.Result) bool {
		switch field.String() {
		case "content", "tool_calls", "annotations", "reasoning_details", "thinking_blocks":
			return true
		}
		if value.IsArray() && len(value.Array()) > 0 {
			a.addBlock(key+"/"+field.String()+strconv.Itoa(len(a.parts)), value)
		}
		return true
	})
}

// readText takes a content that is a string, or a list of blocks whose texts
// are one text.
func (a *answerParts) readText(key string, content gjson.Result) {
	if content.Type == gjson.String {
		a.add(key, content.String())
		return
	}
	for i, block := range content.Array() {
		switch {
		case isReasoning(block):
		case block.Get("text").Type == gjson.String:
			a.add(key, block.Get("text").String())
		case block.Get("refusal").Exists():
			a.add(key+"/refusal", block.Get("refusal").String())
		default:
			a.addBlock(key+"/block"+indexOf(block, i), block)
		}
	}
}

func (a *answerParts) readGemini(event gjson.Result) {
	for i, candidate := range event.Get("candidates").Array() {
		for _, part := range candidate.Get("content.parts").Array() {
			a.readGeminiPart(indexOf(candidate, i), part)
		}
	}
}

func (a *answerParts) readGeminiPart(key string, part gjson.Result) {
	// A part of its own in every event, so that no two are joined.
	own := key + "/part" + strconv.Itoa(len(a.parts))
	call := part.Get("functionCall")
	switch {
	case part.Get("thought").Bool():
	case part.Get("text").Exists():
		a.add(key, part.Get("text").String())
	case call.Exists():
		a.addCall(own, call.Get("name").String(), call.Get("args").Raw)
	case len(part.Map()) == 1 && part.Get("thoughtSignature").Exists():
	default:
		a.addBlock(own, part)
	}
}

func (a *answerParts) readAnthropicEvent(event gjson.Result) {
	key := indexOf(event, 0)
	if block := event.Get("content_block"); block.Exists() {
		a.readAnthropicBlock(key, block)
	}
	delta := event.Get("delta")
	switch delta.Get("type").String() {
	case "", "thinking_delta", "signature_delta", "citations_delta":
	case "text_delta":
		a.add(anthropicText, delta.Get("text").String())
	case "input_json_delta":
		a.addCall(key, "", delta.Get("partial_json").String())
	default:
		a.addBlock(key+"/delta"+strconv.Itoa(len(a.parts)), delta)
	}
}

// anthropicText is the key of an answer's text, which citations cut into blocks.
const anthropicText = "text"

func (a *answerParts) readAnthropicBlock(key string, block gjson.Result) {
	switch {
	case isReasoning(block):
	case block.Get("type").String() == "text":
		a.add(anthropicText, block.Get("text").String())
	case block.Get("input").Exists():
		a.addCall(key, block.Get("name").String(), "")
		a.addBlock(key, block.Get("input"))
	default:
		a.addBlock(key, block)
	}
}

// readResponsesEvent reads the pieces as they stream, then takes from each
// finished item, and from the finished answer, what did not stream.
func (a *answerParts) readResponsesEvent(kind string, event gjson.Result) {
	key := responsesItemKey(int(event.Get("output_index").Int()))
	piece := event.Get("delta").String()
	switch kind {
	case "response.output_text.delta":
		a.add(key, piece)
	case "response.refusal.delta":
		a.add(key+"/refusal", piece)
	case "response.function_call_arguments.delta", "response.custom_tool_call_input.delta":
		a.addCall(key, "", piece)
	case "response.output_item.added":
		a.addCall(key, event.Get("item.name").String(), "")
	case "response.output_item.done":
		a.readResponsesItem(key, event.Get("item"))
	case "response.completed", "response.incomplete", "response.failed":
		a.readResponsesOutput(event.Get("response.output"))
	}
}

func (a *answerParts) readResponsesOutput(output gjson.Result) {
	for i, item := range output.Array() {
		a.readResponsesItem(responsesItemKey(i), item)
	}
}

func responsesItemKey(place int) string {
	return "item" + strconv.Itoa(place)
}

func (a *answerParts) readResponsesItem(key string, item gjson.Result) {
	whole := newAnswerParts()
	switch item.Get("type").String() {
	case "reasoning":
	case "message":
		whole.readText(key, item.Get("content"))
	case "function_call":
		whole.addCall(key, item.Get("name").String(), item.Get("arguments").String())
	case "custom_tool_call":
		whole.addCall(key, item.Get("name").String(), item.Get("input").String())
	default:
		whole.addBlock(key, item)
	}
	a.fill(whole)
}

func (a *answerParts) readTranscript(kind string, event gjson.Result) {
	if kind == "transcript.text.delta" {
		a.add("transcript", event.Get("delta").String())
		return
	}
	whole := newAnswerParts()
	whole.add("transcript", event.Get("text").String())
	a.fill(whole)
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
