package providers

import (
	"cmp"
	"context"
	"encoding/json"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Spec: specs/ai-gateway/responses-every-provider.feature

const bedrockOpus = "eu.anthropic.claude-opus-5-5"

const (
	askedPrompt    = `"messages":[{"role":"system","content":"Be brief."},{"role":"user","content":"Is 4 even?"}]`
	askedInput     = `"instructions":"Be brief.","input":"Is 4 even?"`
	converseWords  = `{"text":"Here is the answer."}`
	converseSchema = `{"toolUse":{"toolUseId":"s1","name":"bf_so_verdict","input":{"even":true}}}`
	converseLook   = `{"toolUse":{"toolUseId":"c1","name":"look","input":{"q":"4"}}}`
)

// @scenario "A Claude model that refuses a forced tool is asked for the schema"
func TestAskedSchema_RequestOnOrdinaryBedrock(t *testing.T) {
	cred := ordinaryBedrockCred()
	cred.DeploymentMap = map[string]string{"helpdesk": bedrockOpus}
	for _, model := range []string{bedrockOpus, "eu.anthropic.claude-sonnet-5-5", "helpdesk"} {
		for name, tools := range map[string][]string{
			"": {schemaTool}, `,"tool_choice":"auto"`: {schemaTool}, "with tools": {schemaTool, "look"},
		} {
			chat, responses := chatWithSchema+name, responsesWithSchema+name
			if name == "with tools" {
				chat, responses = chatWithSchema+","+chatLookTool, responsesWithSchema+`,"tools":[`+lookTool+`]`
			}
			for _, req := range []*domain.Request{
				bedrockChatRequest(model, askedPrompt+","+chat), bedrockResponsesRequest(model, askedInput+","+responses),
			} {
				sent := bifrostBedrockBody(t, req, cred)
				choice := sent.Get("toolConfig.toolChoice")
				assert.False(t, choice.Get("tool").Exists() || choice.Get("any").Exists(), "%s: the model is not forced: %s", req.Type, sent.Raw)
				names := sent.Get("toolConfig.tools.#.toolSpec.name").Array()
				require.Len(t, names, len(tools))
				for i, tool := range tools {
					assert.Equal(t, tool, names[i].String())
				}
				assert.JSONEq(t, verdictSchema, sent.Get("toolConfig.tools.0.toolSpec.inputSchema.json").Raw)
				assert.Equal(t, "Be brief.", sent.Get("system.0.text").String(), "the caller's own system prompt stays first")
				assert.Equal(t, schemaToolSpec{name: schemaTool}.instruction(), sent.Get("system.1.text").String())
			}
		}
	}
}

// @scenario "A rule the schema tool cannot hold is told to the model"
func TestAskedSchema_TellsTheRulesTheToolCannotHold(t *testing.T) {
	for schema, want := range map[string]struct{ tool, told string }{
		`{"type":"object","minProperties":1,"properties":{"even":{"type":"boolean"}}}`: {
			`{"type":"object","properties":{"even":{"type":"boolean"}}}`, `{"minProperties":1}`,
		},
		`{"type":"object","enum":[{}]}`: {`{"type":"object","properties":{}}`, `{"enum":[{}]}`},
		`{"type":["object","null"],"properties":{"b":{},"a":{}}}`: {
			`{"type":"object","properties":{"b":{},"a":{}}}`, `{"type":["object","null"]}`,
		},
		`{"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{}}`: {`{"type":"object","properties":{}}`, ""},
	} {
		req := bedrockChatRequest(bedrockOpus, askedPrompt+`,"response_format":{"type":"json_schema","json_schema":{"name":"verdict","schema":`+schema+`}}`)
		sent := bifrostBedrockBody(t, req, ordinaryBedrockCred())
		assert.JSONEq(t, want.tool, sent.Get("toolConfig.tools.0.toolSpec.inputSchema.json").Raw, schema)
		assert.Equal(t, schemaToolSpec{name: schemaTool, besides: want.told}.instruction(), sent.Get("system.1.text").String())
		assert.Equal(t, want.told != "", strings.HasSuffix(sent.Get("toolConfig.tools.0.toolSpec.description").String(), "schema: "+want.told), sent.Raw)
	}
}

// @scenario "A Claude model that refuses a forced tool is asked for the schema"
func TestAskedSchema_AnswerOnOrdinaryBedrock(t *testing.T) {
	for name, tc := range map[string]struct {
		content, finish, text string
		calls                 int
	}{
		"the schema":                {converseSchema, "stop", `{"even":true}`, 0},
		"words beside the schema":   {converseWords + "," + converseSchema, "stop", `{"even":true}`, 0},
		"a tool of the caller":      {converseWords + "," + converseLook, "tool_calls", "Here is the answer.", 1},
		"a tool beside the schema":  {converseLook + "," + converseSchema, "tool_calls", `{"even":true}`, 1},
		"words, and no tool at all": {converseWords, "stop", "Here is the answer.", 0},
	} {
		t.Run(name, func(t *testing.T) {
			stop := "tool_use"
			if tc.content == converseWords {
				stop = "end_turn"
			}
			send := func(req *domain.Request) gjson.Result {
				router, standIn := newBedrockStandIn(t)
				standIn.answer = converseWhole(tc.content, stop)
				resp, err := router.Dispatch(context.Background(), req, ordinaryBedrockCred())
				require.NoError(t, err)
				assert.Equal(t, 20, resp.Usage.PromptTokens)
				return gjson.ParseBytes(resp.Body)
			}
			chat := send(bedrockChatRequest(bedrockOpus, askedPrompt+","+chatWithSchema+","+chatLookTool))
			assert.Equal(t, tc.text, chat.Get("choices.0.message.content").String(), chat.Raw)
			assert.Equal(t, tc.finish, chat.Get("choices.0.finish_reason").String())
			assert.Len(t, chat.Get("choices.0.message.tool_calls").Array(), tc.calls)
			assert.NotContains(t, chat.Raw, schemaTool)

			responses := send(bedrockResponsesRequest(bedrockOpus, askedInput+","+responsesWithSchema+`,"tools":[`+lookTool+`]`))
			assertAskedOutput(t, responses, tc.text, tc.calls)
		})
	}
}

func assertAskedOutput(t *testing.T, response gjson.Result, text string, calls int) {
	t.Helper()
	assert.Equal(t, "completed", response.Get("status").String(), response.Raw)
	assert.Equal(t, text, response.Get(`output.#(type=="message").content.0.text`).String(), response.Raw)
	assert.Len(t, response.Get(`output.#(type=="message")#`).Array(), 1)
	assert.Len(t, response.Get(`output.#(type=="function_call")#`).Array(), calls)
	assert.NotContains(t, response.Raw, schemaTool)
}

func frameTool(block, id, name string) converseFrame {
	return converseFrame{"contentBlockStart", `{"contentBlockIndex":` + block + `,"start":{"toolUse":{"toolUseId":"` + id + `","name":"` + name + `"}}}`}
}

// askedStream streams one Responses call from an ordinary Bedrock credential
// whose stand-in answers with the frames.
func askedStream(t *testing.T, fields string, frames ...converseFrame) domain.StreamIterator {
	t.Helper()
	router, standIn := newBedrockStandIn(t)
	standIn.frames = frames
	req := bedrockResponsesRequest(bedrockOpus, askedInput+`,"stream":true,"tools":[`+lookTool+`]`+fields)
	it, err := router.DispatchStream(context.Background(), req, ordinaryBedrockCred())
	require.NoError(t, err)
	return it
}

// @scenario "A Claude model that refuses a forced tool is asked for the schema"
func TestAskedSchema_ResponsesStream(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	words := []converseFrame{frameStart, frameDelta("0", `{"text":"Here is "}`), frameDelta("0", `{"text":"the answer."}`), frameBlockStop("0")}
	schema := []converseFrame{frameTool("1", "s1", schemaTool), frameDelta("1", `{"toolUse":{"input":"{\"even\":"}}`), frameDelta("1", `{"toolUse":{"input":"true}"}}`), frameBlockStop("1")}
	look := []converseFrame{frameTool("2", "c1", "look"), frameDelta("2", `{"toolUse":{"input":"{}"}}`), frameBlockStop("2")}
	for name, tc := range map[string]struct {
		parts  [][]converseFrame
		text   string
		deltas int
		calls  int
	}{
		"words beside the schema":   {[][]converseFrame{words, schema}, `{"even":true}`, 2, 0},
		"a tool of the caller":      {[][]converseFrame{words, look}, "Here is the answer.", 2, 1},
		"a tool beside the schema":  {[][]converseFrame{words, schema, look}, `{"even":true}`, 2, 1},
		"words, and no tool at all": {[][]converseFrame{words}, "Here is the answer.", 2, 0},
	} {
		t.Run(name, func(t *testing.T) {
			var frames []converseFrame
			for _, part := range tc.parts {
				frames = append(frames, part...)
			}
			it := askedStream(t, ","+responsesWithSchema, append(frames, frameStop("tool_use"), frameMetadata)...)
			events := readEvents(ctx, t, it)
			assertAnnounced(t, events)
			text, deltas := "", 0
			for _, event := range events {
				if event.Get("type").String() == "response.output_text.delta" {
					text += event.Get("delta").String()
					deltas++
				}
				if index := event.Get("output_index"); index.Exists() {
					assert.LessOrEqual(t, index.Int(), int64(tc.calls), "items are numbered without gaps: %s", event.Raw)
				}
				assert.NotContains(t, event.Raw, schemaTool)
			}
			assert.Equal(t, tc.text, text)
			assert.Equal(t, tc.deltas, deltas, "the answer streams in pieces")
			final := events[len(events)-1]
			assert.Equal(t, "response.completed", final.Get("type").String())
			assertAskedOutput(t, final.Get("response"), tc.text, tc.calls)
		})
	}
}

// @scenario "An answer that is cut off does not read as whole"
func TestResponsesStream_OrdinaryBedrockClosingHalfway(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	it := askedStream(t, "", frameStart, frameDelta("0", `{"text":"Once"}`))
	last := ""
	for it.Next(ctx) {
		last = string(it.Chunk())
	}
	assert.Equal(t, errStreamEndedEarly, it.Err())
	assert.NotContains(t, last, "response.completed")
}

// askedBlock is one block of a provider's answer, whole or as stream frames.
type askedBlock struct{ text, tool, input string }

func (b askedBlock) whole() string {
	if b.tool == "" {
		return `{"text":"` + b.text + `"}`
	}
	return `{"toolUse":{"toolUseId":"` + b.text + `","name":"` + b.tool + `","input":` + cmp.Or(b.input, "{}") + `}}`
}

func (b askedBlock) frames(at int) []converseFrame {
	block := strconv.Itoa(at)
	if b.tool == "" {
		half := len(b.text) / 2
		return []converseFrame{frameDelta(block, `{"text":"`+b.text[:half]+`"}`), frameDelta(block, `{"text":"`+b.text[half:]+`"}`), frameBlockStop(block)}
	}
	out := []converseFrame{frameTool(block, b.text, b.tool)}
	if b.input != "" {
		for _, piece := range []string{b.input[:4], b.input[4:]} {
			out = append(out, frameDelta(block, `{"toolUse":{"input":`+strconv.Quote(piece)+`}}`))
		}
	}
	return append(out, frameBlockStop(block))
}

var (
	blockWords  = askedBlock{text: "Here is the answer."}
	blockMore   = askedBlock{text: "I looked."}
	blockSchema = askedBlock{text: "s1", tool: schemaTool, input: `{"even":true}`}
	blockEmpty  = askedBlock{text: "s1", tool: schemaTool}
	blockSecond = askedBlock{text: "s2", tool: schemaTool, input: `{"even":false}`}
	blockLook   = askedBlock{text: "c1", tool: "look", input: `{"q":"4"}`}
)

func askedRequests(more string) (chat, responses *domain.Request) {
	return bedrockChatRequest(bedrockOpus, askedPrompt+","+chatWithSchema+","+chatLookTool+more),
		bedrockResponsesRequest(bedrockOpus, askedInput+","+responsesWithSchema+`,"tools":[`+lookTool+`]`+more)
}

func askedStreamOf(ctx context.Context, t *testing.T, req *domain.Request, frames []converseFrame) domain.StreamIterator {
	t.Helper()
	router, standIn := newBedrockStandIn(t)
	standIn.frames = frames
	it, err := router.DispatchStream(ctx, req, ordinaryBedrockCred())
	require.NoError(t, err)
	return it
}

// itemsOf renders the output items of a Responses answer, in their order.
func itemsOf(output gjson.Result) (items []string) {
	for _, item := range output.Array() {
		if item.Get("type").String() == "message" {
			items = append(items, "text "+item.Get("content.0.text").String())
		} else {
			items = append(items, item.Get("name").String()+" "+item.Get("arguments").String())
		}
	}
	return items
}

// itemsByIndex renders the finished items of a stream by their output index.
func itemsByIndex(events []gjson.Result, count int) []string {
	items := make([]string, count)
	for _, event := range events {
		if event.Get("type").String() == "response.output_item.done" {
			items[event.Get("output_index").Int()] = itemsOf(gjson.Parse("[" + event.Get("item").Raw + "]"))[0]
		}
	}
	return items
}

// chatAnswer collects a chat answer: its words, its tool calls and its finish.
type chatAnswer struct {
	text, finish string
	calls        []string
}

func (a *chatAnswer) add(choice gjson.Result, message string) {
	content := choice.Get(message + ".content")
	if content.IsArray() {
		a.text += strings.Join(textsOf(content), "")
	} else {
		a.text += content.String()
	}
	a.finish += choice.Get("finish_reason").String()
	for _, call := range choice.Get(message + ".tool_calls").Array() {
		index := int(call.Get("index").Int())
		if index == len(a.calls) {
			a.calls = append(a.calls, call.Get("function.name").String()+" ")
		}
		a.calls[index] += call.Get("function.arguments").String()
	}
}

func textsOf(blocks gjson.Result) (texts []string) {
	for _, text := range blocks.Get("#.text").Array() {
		texts = append(texts, text.String())
	}
	return texts
}

// readChat reads a chat stream to its end and returns its error.
func readChat(ctx context.Context, t *testing.T, it domain.StreamIterator) (chatAnswer, error) {
	t.Helper()
	var answer chatAnswer
	for it.Next(ctx) {
		assert.NotContains(t, string(it.Chunk()), schemaTool)
		answer.add(gjson.GetBytes(it.Chunk(), "choices.0"), "delta")
	}
	return answer, it.Err()
}

// @scenario "A streamed answer in the schema is the same as a whole one"
func TestAskedSchema_StreamedAsWhole(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	const schema, look, words = `text {"even":true}`, `look {"q":"4"}`, "text Here is the answer."
	for name, tc := range map[string]struct {
		blocks []askedBlock
		items  []string
	}{
		"the schema":                       {[]askedBlock{blockSchema}, []string{schema}},
		"words before the schema":          {[]askedBlock{blockWords, blockSchema}, []string{schema}},
		"words after the schema":           {[]askedBlock{blockSchema, blockWords}, []string{schema}},
		"empty arguments":                  {[]askedBlock{blockWords, blockEmpty}, []string{"text {}"}},
		"empty arguments before a tool":    {[]askedBlock{blockEmpty, blockLook}, []string{"text {}", look}},
		"the schema twice":                 {[]askedBlock{blockSchema, blockSecond}, []string{schema}},
		"words before a tool":              {[]askedBlock{blockWords, blockLook}, []string{words, look}},
		"words around a tool":              {[]askedBlock{blockWords, blockLook, blockMore}, []string{words, look, "text I looked."}},
		"words, a tool, then the schema":   {[]askedBlock{blockWords, blockLook, blockSchema}, []string{look, schema}},
		"a tool, words, then the schema":   {[]askedBlock{blockLook, blockWords, blockSchema}, []string{look, schema}},
		"the schema, then words and tools": {[]askedBlock{blockSchema, blockWords, blockLook}, []string{schema, look}},
		"words alone":                      {[]askedBlock{blockWords}, []string{words}},
	} {
		t.Run(name, func(t *testing.T) {
			stop := "tool_use"
			if name == "words alone" {
				stop = "end_turn"
			}
			frames, content := []converseFrame{frameStart}, make([]string, 0, len(tc.blocks))
			for at, block := range tc.blocks {
				frames = append(frames, block.frames(at)...)
				content = append(content, block.whole())
			}
			frames = append(frames, frameStop(stop), frameMetadata)
			whole := func(req *domain.Request) gjson.Result {
				router, standIn := newBedrockStandIn(t)
				standIn.answer = converseWhole(strings.Join(content, ","), stop)
				resp, err := router.Dispatch(ctx, req, ordinaryBedrockCred())
				require.NoError(t, err)
				return gjson.ParseBytes(resp.Body)
			}
			wholeChat, wholeResponses := askedRequests("")
			streamedChat, streamedResponses := askedRequests(`,"stream":true`)

			var chat chatAnswer
			chat.add(whole(wholeChat).Get("choices.0"), "message")
			got, err := readChat(ctx, t, askedStreamOf(ctx, t, streamedChat, frames))
			require.NoError(t, err)
			assert.Equal(t, chat, got)

			assert.Equal(t, tc.items, itemsOf(whole(wholeResponses).Get("output")))
			events := readEvents(ctx, t, askedStreamOf(ctx, t, streamedResponses, frames))
			assertAnnounced(t, events)
			final := events[len(events)-1]
			assert.Equal(t, "response.completed", final.Get("type").String())
			assert.Equal(t, tc.items, itemsOf(final.Get("response.output")))
			assert.Equal(t, tc.items, itemsByIndex(events, len(tc.items)))
		})
	}
}

// @scenario "An answer that is cut off does not read as whole"
func TestAskedSchema_StreamCutHalfway(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	for name, tc := range map[string]struct {
		frames []converseFrame
		text   string
		calls  []string
	}{
		"in words":      {blockWords.frames(0)[:1], "Here is t", nil},
		"in a tool":     {slices.Concat(blockWords.frames(0), blockLook.frames(1)[:2]), "Here is the answer.", []string{`look {"q"`}},
		"in the schema": {slices.Concat(blockWords.frames(0), blockSchema.frames(1)[:2]), `{"ev`, nil},
	} {
		t.Run(name, func(t *testing.T) {
			chat, responses := askedRequests(`,"stream":true`)
			frames := append([]converseFrame{frameStart}, tc.frames...)
			got, err := readChat(ctx, t, askedStreamOf(ctx, t, chat, frames))
			assert.Equal(t, errStreamEndedEarly, err, "no finish reason: the answer is not whole")
			assert.Equal(t, chatAnswer{text: tc.text, calls: tc.calls}, got, "the words that came still reach the caller")

			text, err := readText(ctx, t, askedStreamOf(ctx, t, responses, frames))
			assert.Equal(t, errStreamEndedEarly, err)
			assert.Equal(t, tc.text, text)
		})
	}
}

// readText reads the words of a Responses stream that does not complete.
func readText(ctx context.Context, t *testing.T, it domain.StreamIterator) (string, error) {
	t.Helper()
	text := ""
	for it.Next(ctx) {
		event := gjson.ParseBytes(it.Chunk())
		if event.Get("type").String() == "response.output_text.delta" {
			text += event.Get("delta").String()
		}
		assert.NotEqual(t, "response.completed", event.Get("type").String())
	}
	return text, it.Err()
}

// @scenario "An answer that is cut off does not read as whole"
func TestAskedSchema_StreamFailingHalfway(t *testing.T) {
	failure := &bfschemas.BifrostStreamChunk{BifrostError: &bfschemas.BifrostError{Error: &bfschemas.ErrorField{Message: "throttled"}}}
	words := &bfschemas.BifrostChatResponse{}
	require.NoError(t, json.Unmarshal([]byte(deltaChunk(`{"content":"Here is "}`, "null")), words))
	ch := make(chan *bfschemas.BifrostStreamChunk, 2)
	ch <- &bfschemas.BifrostStreamChunk{BifrostChatResponse: words}
	ch <- failure
	got, err := readChat(context.Background(), t, &bifrostStreamIterator{ch: ch, asked: askedTool(schemaTool).chatStream()})
	require.ErrorContains(t, err, "throttled")
	assert.Equal(t, chatAnswer{text: "Here is "}, got)

	events := make(chan *bfschemas.BifrostStreamChunk, 2)
	events <- &bfschemas.BifrostStreamChunk{BifrostResponsesStreamResponse: &bfschemas.BifrostResponsesStreamResponse{
		Type: bfschemas.ResponsesStreamResponseTypeOutputTextDelta, OutputIndex: bfschemas.Ptr(0), Delta: bfschemas.Ptr("Here is "),
	}}
	events <- failure
	it := newTranslatedResponsesIterator(events, "m")
	it.asked = askedTool(schemaTool).responsesStream()
	text, err := readText(context.Background(), t, it)
	require.ErrorContains(t, err, "throttled")
	assert.Equal(t, "Here is ", text)
}

// @scenario "A Claude model that refuses a forced tool is asked for the schema"
func TestAskedSchema_SystemMessagesAlone(t *testing.T) {
	instruction := schemaToolSpec{name: schemaTool}.instruction()
	const last = `{"role":"system","content":"Is 4 even?"}`
	for _, tc := range []struct {
		messages string
		system   []string
	}{
		{"[" + last + "]", []string{instruction}},
		{`[{"role":"developer","content":"Is 4 even?"}]`, []string{instruction}},
		{`[{"role":"system","content":"Be brief."},{"role":"developer","content":"Be kind."},` + last + "]", []string{"Be brief.", "Be kind.", instruction}},
	} {
		for _, req := range []*domain.Request{
			bedrockChatRequest(bedrockOpus, `"messages":`+tc.messages+","+chatWithSchema),
			bedrockResponsesRequest(bedrockOpus, `"input":`+tc.messages+","+responsesWithSchema),
		} {
			sent := bifrostBedrockBody(t, req, ordinaryBedrockCred())
			assert.Equal(t, tc.system, textsOf(sent.Get("system")), "%s: %s", req.Type, sent.Raw)
			require.Len(t, sent.Get("messages").Array(), 1, "%s: %s", req.Type, sent.Raw)
			assert.Equal(t, "user", sent.Get("messages.0.role").String())
			assert.Equal(t, "Is 4 even?", sent.Get("messages.0.content.0.text").String())
		}
	}
}

// @scenario "A required tool is refused on a model that cannot be forced"
func TestAskedSchema_ForcedToolIsRefused(t *testing.T) {
	creds := map[string]domain.Credential{
		"eu.anthropic.claude-sonnet-5-5": ordinaryBedrockCred(),
		bedrockOpus:                      vpceBedrockCred("http://127.0.0.1:1"),
		"claude-opus-5-5":                {ID: "a", ProviderID: domain.ProviderAnthropic, APIKey: "k"},
	}
	for model, cred := range creds {
		for choice, responsesChoice := range map[string]string{
			`"required"`: `"required"`, `{"type":"function","function":{"name":"look"}}`: `{"type":"function","name":"look"}`,
		} {
			for _, req := range []*domain.Request{
				bedrockChatRequest(model, askedPrompt+","+chatLookTool+`,"tool_choice":`+choice),
				bedrockResponsesRequest(model, askedInput+`,"tools":[`+lookTool+`],"tool_choice":`+responsesChoice),
			} {
				req.Resolved.ProviderID = cred.ProviderID
				_, err := newLocalRouter(t).Dispatch(context.Background(), req, cred)
				require.True(t, herr.IsCode(err, domain.ErrUnsupportedParameter), "%s %s: %v", model, req.Type, err)
				assert.Contains(t, refusalText(err), `this model cannot be forced to call a tool; send "auto"`)
			}
		}
	}
	const onVertex = "claude-sonnet-5-5@20261001"
	_, _, err := buildChatRequest(context.Background(), bedrockChatRequest(onVertex, askedPrompt+","+chatLookTool+`,"tool_choice":"required"`), bfschemas.Vertex, onVertex)
	require.ErrorContains(t, err, "cannot be forced")
	sent := bifrostBedrockBody(t, bedrockChatRequest(bedrockClaude, askedPrompt+","+chatLookTool+`,"tool_choice":"required"`), ordinaryBedrockCred())
	assert.True(t, sent.Get("toolConfig.toolChoice.any").Exists(), "a model that takes a forced tool still gets it: %s", sent.Raw)
}
