package providers

import (
	"context"
	"encoding/json"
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
				assert.Equal(t, askedTool(schemaTool).askInstruction(), sent.Get("system.1.text").String())
			}
		}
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

func parsedChunk(t *testing.T, delta, finish string) *bfschemas.BifrostChatResponse {
	t.Helper()
	chunk := &bfschemas.BifrostChatResponse{}
	require.NoError(t, json.Unmarshal([]byte(deltaChunk(delta, finish)), chunk))
	return chunk
}

// @scenario "A Claude model that refuses a forced tool is asked for the schema"
func TestAskedSchema_ChatStream(t *testing.T) {
	const (
		words  = `{"content":"Here is "}`
		more   = `{"content":"the answer."}`
		schema = `{"tool_calls":[{"index":1,"id":"s1","type":"function","function":{"name":"bf_so_verdict","arguments":""}}]}`
		half   = `{"tool_calls":[{"index":1,"function":{"arguments":"{\"even\":"}}]}`
		rest   = `{"tool_calls":[{"index":1,"function":{"arguments":"true}"}}]}`
		look   = `{"tool_calls":[{"index":2,"id":"c1","type":"function","function":{"name":"look","arguments":"{}"}}]}`
	)
	for name, tc := range map[string]struct {
		deltas       []string
		text, finish string
		calls        int
	}{
		"words beside the schema":   {[]string{words, more, schema, half, rest}, `{"even":true}`, "stop", 0},
		"a tool of the caller":      {[]string{words, more, look}, "Here is the answer.", "tool_calls", 1},
		"a tool beside the schema":  {[]string{schema, half, rest, look}, `{"even":true}`, "tool_calls", 1},
		"words, and no tool at all": {[]string{words, more}, "Here is the answer.", "stop", 0},
	} {
		t.Run(name, func(t *testing.T) {
			ch := make(chan *bfschemas.BifrostStreamChunk, len(tc.deltas)+1)
			for _, delta := range tc.deltas {
				ch <- &bfschemas.BifrostStreamChunk{BifrostChatResponse: parsedChunk(t, delta, "null")}
			}
			provider := `"tool_calls"`
			if name == "words, and no tool at all" {
				provider = `"stop"`
			}
			ch <- &bfschemas.BifrostStreamChunk{BifrostChatResponse: parsedChunk(t, "{}", provider)}
			close(ch)

			it := &bifrostStreamIterator{ch: ch, asked: askedTool(schemaTool).chatStream()}
			text, finish, calls := "", "", 0
			for it.Next(context.Background()) {
				choice := gjson.GetBytes(it.Chunk(), "choices.0")
				text += choice.Get("delta.content").String()
				finish += choice.Get("finish_reason").String()
				for _, call := range choice.Get("delta.tool_calls").Array() {
					assert.Equal(t, int64(calls), call.Get("index").Int(), "the caller's calls are numbered from 0")
					calls++
				}
				assert.NotContains(t, string(it.Chunk()), schemaTool)
			}
			require.NoError(t, it.Err())
			assert.Equal(t, tc.text, text)
			assert.Equal(t, tc.finish, finish)
			assert.Equal(t, tc.calls, calls)
		})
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
