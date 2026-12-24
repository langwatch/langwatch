package providers

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws/protocol/eventstream"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/services/aigateway/app/pipeline"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

const (
	bedrockClaude = "eu.anthropic.claude-haiku-4-5-20251001-v1:0"
	bedrockGPT    = "global.openai.gpt-6-luna"
	lookTool      = `{"type":"function","name":"look","parameters":{"type":"object","properties":{"q":{"type":"string"}}}}`
)

// converseFrame is one ConverseStream event as Bedrock frames it.
type converseFrame struct{ event, payload string }

var (
	frameStart    = converseFrame{"messageStart", `{"role":"assistant"}`}
	frameMetadata = converseFrame{"metadata", `{"usage":{"inputTokens":20,"outputTokens":5,"totalTokens":32,"cacheReadInputTokens":7},"metrics":{"latencyMs":1}}`}
)

func frameDelta(block, delta string) converseFrame {
	return converseFrame{"contentBlockDelta", `{"contentBlockIndex":` + block + `,"delta":` + delta + `}`}
}

func frameBlockStop(block string) converseFrame {
	return converseFrame{"contentBlockStop", `{"contentBlockIndex":` + block + `}`}
}

func frameStop(reason string) converseFrame {
	return converseFrame{"messageStop", `{"stopReason":"` + reason + `"}`}
}

func encodeFrames(t *testing.T, frames ...converseFrame) []byte {
	t.Helper()
	var out bytes.Buffer
	encoder := eventstream.NewEncoder()
	for _, frame := range frames {
		headers := eventstream.Headers{}
		headers.Set(":message-type", eventstream.StringValue("event"))
		headers.Set(":event-type", eventstream.StringValue(frame.event))
		headers.Set(":content-type", eventstream.StringValue("application/json"))
		require.NoError(t, encoder.Encode(&out, eventstream.Message{Headers: headers, Payload: []byte(frame.payload)}))
	}
	return out.Bytes()
}

// bedrockUpstream answers the way Bedrock Runtime does and keeps what it was sent.
type bedrockUpstream struct {
	server *httptest.Server
	path   string
	auth   string
	sent   gjson.Result
}

func newBedrockUpstream(t *testing.T, contentType string, answer []byte) *bedrockUpstream {
	t.Helper()
	u := &bedrockUpstream{}
	u.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		u.path, u.auth, u.sent = r.URL.Path, r.Header.Get("Authorization"), gjson.ParseBytes(body)
		w.Header().Set("Content-Type", contentType)
		_, _ = w.Write(answer)
	}))
	t.Cleanup(u.server.Close)
	return u
}

// newLocalRouter may reach the local servers of these tests.
func newLocalRouter(t *testing.T) *BifrostRouter {
	t.Helper()
	router, err := NewBifrostRouter(context.Background(), BifrostOptions{Logger: zap.NewNop(), InitialPoolSize: 10, AllowedEndpointHosts: []string{"127.0.0.1"}})
	require.NoError(t, err)
	t.Cleanup(router.Close)
	return router
}

// ordinaryBedrockCred has no endpoint of its own, so Claude and Nova on it go
// through bifrost.
func ordinaryBedrockCred() domain.Credential {
	cred := vpceBedrockCred("")
	delete(cred.Extra, "bedrock_runtime_endpoint")
	return cred
}

// bifrostBedrockBody is the body bifrost would send to public Bedrock, whose
// address a test cannot change.
func bifrostBedrockBody(t *testing.T, req *domain.Request, cred domain.Credential) gjson.Result {
	t.Helper()
	endpoint, err := bedrockConverseEndpoint(cred, req.Model, customerEndpointPolicy{})
	require.NoError(t, err)
	require.Empty(t, endpoint, "this credential stays on bifrost")
	router, standIn := newBedrockStandIn(t)
	_, err = router.Dispatch(context.Background(), req, cred)
	require.NoError(t, err)
	require.Len(t, standIn.bodies, 1)
	body, err := json.Marshal(standIn.bodies[0])
	require.NoError(t, err)
	return gjson.ParseBytes(body)
}

func bedrockResponsesRequest(model, fields string) *domain.Request {
	return &domain.Request{
		Type: domain.RequestTypeResponses, Model: model,
		Body:     []byte(`{"model":"` + model + `",` + fields + `}`),
		Resolved: &domain.ResolvedModel{ProviderID: domain.ProviderBedrock, ModelID: model},
	}
}

type converseStreamed struct {
	events []streamedEvent
	raw    []string
	final  gjson.Result
	usage  domain.Usage
	err    error
}

func streamFromBedrock(t *testing.T, model string, frames ...converseFrame) converseStreamed {
	t.Helper()
	upstream := newBedrockUpstream(t, "application/vnd.amazon.eventstream", encodeFrames(t, frames...))
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	it, err := newLocalRouter(t).DispatchStream(ctx, bedrockResponsesRequest(model, `"input":"hi","stream":true`), vpceBedrockCred(upstream.server.URL))
	require.NoError(t, err)
	t.Cleanup(func() { _ = it.Close() })
	assert.Equal(t, "/model/"+model+"/converse-stream", upstream.path)

	var got converseStreamed
	for it.Next(ctx) {
		var event streamedEvent
		require.NoError(t, json.Unmarshal(it.Chunk(), &event))
		assert.Equal(t, len(got.events), event.SequenceNumber)
		got.events = append(got.events, event)
		got.raw = append(got.raw, string(it.Chunk()))
	}
	require.NotEmpty(t, got.raw)
	got.final = gjson.Get(got.raw[len(got.raw)-1], "response")
	got.usage, got.err = it.Usage(), it.Err()
	return got
}

// @scenario "A private Bedrock endpoint streams the same events as public Bedrock"
func TestResponsesConverseStream_TextAndToolCall(t *testing.T) {
	got := streamFromBedrock(
		t, bedrockGPT,
		frameStart,
		frameDelta("0", `{"text":""}`), frameBlockStop("0"),
		frameDelta("1", `{"text":"Let me "}`), frameDelta("1", `{"text":"look."}`), frameBlockStop("1"),
		converseFrame{"contentBlockStart", `{"contentBlockIndex":2,"start":{"toolUse":{"toolUseId":"call_1","name":"look"}}}`},
		frameDelta("2", `{"toolUse":{"input":"{\"q\":"}}`), frameDelta("2", `{"toolUse":{"input":"\"cats\"}"}}`), frameBlockStop("2"),
		frameStop("tool_use"), frameMetadata,
	)
	require.NoError(t, got.err)
	kinds := kindsOf(got.events)
	assert.Equal(t, []string{"response.created", "response.in_progress", "response.output_item.added"}, kinds[:3])
	assert.Contains(t, kinds, "response.function_call_arguments.delta")
	assert.Equal(t, "response.completed", kinds[len(kinds)-1])

	assert.Equal(t, "completed", got.final.Get("status").String())
	output := got.final.Get("output").Array()
	require.Len(t, output, 2, got.final.Raw)
	assert.Equal(t, "Let me look.", output[0].Get("content.0.text").String())
	assert.Equal(t, "function_call", output[1].Get("type").String())
	assert.Equal(t, "call_1", output[1].Get("call_id").String())
	assert.JSONEq(t, `{"q":"cats"}`, output[1].Get("arguments").String())

	assert.Equal(t, 27, got.usage.PromptTokens, "cached tokens count as input")
	assert.Equal(t, 5, got.usage.CompletionTokens)
	assert.Equal(t, 7, got.usage.CacheReadTokens)
	assert.Equal(t, int64(27), got.final.Get("usage.input_tokens").Int())
}

// @scenario "Streamed reasoning can be sent back in the next turn"
func TestResponsesConverseStream_KeepsClaudeReasoning(t *testing.T) {
	got := streamFromBedrock(
		t, bedrockClaude,
		frameStart,
		frameDelta("0", `{"reasoningContent":{"text":"17 * 23 "}}`), frameDelta("0", `{"reasoningContent":{"text":"= 391"}}`),
		frameDelta("0", `{"reasoningContent":{"signature":"sig-1"}}`), frameBlockStop("0"),
		frameDelta("1", `{"text":"391"}`), frameBlockStop("1"),
		frameStop("end_turn"), frameMetadata,
	)
	require.NoError(t, got.err)
	output := got.final.Get("output").Array()
	require.Len(t, output, 2, got.final.Raw)
	assert.Equal(t, "reasoning", output[0].Get("type").String())
	assert.Equal(t, "17 * 23 = 391", output[0].Get("content.0.text").String())
	assert.Equal(t, "sig-1", output[0].Get("content.0.signature").String())
	assert.Equal(t, "391", output[1].Get("content.0.text").String())
}

// @scenario "An answer that is cut off does not read as whole"
func TestResponsesConverseStream_CutOffAnswers(t *testing.T) {
	limited := streamFromBedrock(t, bedrockClaude, frameStart, frameDelta("0", `{"text":"Once"}`), frameBlockStop("0"), frameStop("max_tokens"), frameMetadata)
	require.NoError(t, limited.err)
	kinds := kindsOf(limited.events)
	assert.Equal(t, "response.incomplete", kinds[len(kinds)-1])
	assert.Equal(t, "incomplete", limited.final.Get("status").String())
	assert.Equal(t, "max_output_tokens", limited.final.Get("incomplete_details.reason").String())

	dropped := streamFromBedrock(t, bedrockClaude, frameStart, frameDelta("0", `{"text":"Once"}`))
	assert.NotContains(t, kindsOf(dropped.events), "response.completed")
	var upstreamErr *domain.UpstreamError
	require.ErrorAs(t, dropped.err, &upstreamErr)
	assert.Contains(t, upstreamErr.Message, "before its final event")
}

// @scenario "Closing a converted stream stops the provider's stream"
func TestResponsesConverseStream_CloseStopsTheUpstream(t *testing.T) {
	first := encodeFrames(t, frameStart, frameDelta("0", `{"text":"Once"}`))
	stopped := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		w.Header().Set("Content-Type", "application/vnd.amazon.eventstream")
		_, _ = w.Write(first)
		w.(http.Flusher).Flush()
		<-r.Context().Done()
		close(stopped)
	}))
	t.Cleanup(server.Close)

	it, err := newLocalRouter(t).DispatchStream(context.Background(), bedrockResponsesRequest(bedrockClaude, `"input":"hi","stream":true`), vpceBedrockCred(server.URL))
	require.NoError(t, err)
	require.True(t, it.Next(context.Background()))
	require.NoError(t, it.Close())
	select {
	case <-stopped:
	case <-time.After(10 * time.Second):
		t.Fatal("the provider's stream is still open after Close")
	}
}

// @scenario "A provider without a Responses route gets its own request shape"
func TestResponses_OrdinaryBedrockCredentialGetsItsOwnRequestShape(t *testing.T) {
	sent := bifrostBedrockBody(t, bedrockResponsesRequest(bedrockClaude, `"instructions":"Answer with the tool.","input":"cats?",
		"tools":[`+lookTool+`],"tool_choice":{"type":"function","name":"look"}`), ordinaryBedrockCred())
	assert.Equal(t, "Answer with the tool.", sent.Get("system.0.text").String(), sent.Raw)
	assert.Equal(t, "cats?", sent.Get("messages.0.content.0.text").String())
	assert.Equal(t, "look", sent.Get("toolConfig.tools.0.toolSpec.name").String())
	assert.Equal(t, "look", sent.Get("toolConfig.toolChoice.tool.name").String())
}

// @scenario "A tool choice of none keeps the model from calling a tool"
func TestBedrock_ToolChoiceNoneWithToolCallsInTheConversation(t *testing.T) {
	const answer = `{"output":{"message":{"role":"assistant","content":[{"text":"7"}]}},"stopReason":"end_turn","usage":{"inputTokens":2,"outputTokens":1,"totalTokens":3}}`
	const responses = `"tool_choice":"none","tools":[` + lookTool + `],"input":[{"role":"user","content":"cats?"},
		{"type":"function_call","call_id":"c1","name":"look","arguments":"{}"},{"type":"function_call_output","call_id":"c1","output":"7"}]`
	const chat = `{"tool_choice":"none","tools":[{"type":"function","function":{"name":"look","parameters":{"type":"object"}}}],"messages":[{"role":"user","content":"cats?"},
		{"role":"assistant","tool_calls":[{"id":"c1","type":"function","function":{"name":"look","arguments":"{}"}}]},{"role":"tool","tool_call_id":"c1","content":"7"}]}`
	upstream := newBedrockUpstream(t, "application/json", []byte(answer))
	router, private := newLocalRouter(t), vpceBedrockCred(upstream.server.URL)
	assertNone := func(sent gjson.Result, want string) {
		t.Helper()
		assert.Equal(t, "look", sent.Get("toolConfig.tools.0.toolSpec.name").String(), "Bedrock wants the tools declared: %s", sent.Raw)
		assert.JSONEq(t, want, sent.Get("additionalModelRequestFields.tool_choice").Raw, sent.Raw)
	}
	for model, want := range map[string]string{bedrockClaude: `{"type":"none"}`, bedrockGPT: `"none"`} {
		for _, req := range []*domain.Request{
			bedrockResponsesRequest(model, responses),
			{Type: domain.RequestTypeChat, Model: model, Body: []byte(chat), Resolved: &domain.ResolvedModel{ProviderID: domain.ProviderBedrock, ModelID: model}},
		} {
			_, err := router.Dispatch(context.Background(), req, private)
			require.NoError(t, err)
			assertNone(upstream.sent, want)
		}
	}
	assertNone(bifrostBedrockBody(t, bedrockResponsesRequest(bedrockClaude, responses), ordinaryBedrockCred()), `{"type":"none"}`)

	_, err := router.Dispatch(context.Background(), bedrockResponsesRequest("eu.amazon.nova-lite-v1:0", responses), private)
	require.Error(t, err, "Nova has no none of its own")
	assert.Contains(t, err.Error(), "refusing to drop 'tool_choice'")
}

const reasonedToolCall = `{"output":{"message":{"role":"assistant","content":[
	{"reasoningContent":{"reasoningText":{"text":"I should look.","signature":"sig-1"}}},
	{"toolUse":{"toolUseId":"call_1","name":"look","input":{"q":"cats"}}}]}},
	"stopReason":"tool_use","usage":{"inputTokens":20,"outputTokens":5,"totalTokens":25}}`

// @scenario "Reasoning from a private Bedrock endpoint goes back unchanged"
func TestResponsesConverse_ReasoningRoundTrip(t *testing.T) {
	upstream := newBedrockUpstream(t, "application/json", []byte(reasonedToolCall))
	router, cred := newLocalRouter(t), vpceBedrockCred(upstream.server.URL)
	ask := func(cred domain.Credential, model, input string) []gjson.Result {
		resp, err := router.Dispatch(context.Background(), bedrockResponsesRequest(model, `"input":[`+input+`],"tools":[`+lookTool+`]`), cred)
		require.NoError(t, err)
		return gjson.GetBytes(resp.Body, "output").Array()
	}
	user := `{"role":"user","content":"how many cats?"}`
	output := ask(cred, bedrockClaude, user)
	require.Len(t, output, 2)
	assert.Equal(t, "reasoning", output[0].Get("type").String())

	history := strings.Join([]string{user, output[0].Raw, output[1].Raw, `{"type":"function_call_output","call_id":"call_1","output":"7"}`}, ",")
	ask(cred, bedrockClaude, history)
	turn := upstream.sent.Get("messages.1.content")
	assert.Equal(t, "I should look.", turn.Get("0.reasoningContent.reasoningText.text").String(), upstream.sent.Raw)
	assert.Equal(t, "sig-1", turn.Get("0.reasoningContent.reasoningText.signature").String())
	assert.Equal(t, "look", turn.Get("1.toolUse.name").String())

	ask(cred, bedrockGPT, history)
	assert.NotContains(t, upstream.sent.Raw, "sig-1", "another model would refuse Claude's signature")
}

const signedOnly = `{"output":{"message":{"role":"assistant","content":[
	{"reasoningContent":{"reasoningText":{"text":"","signature":"sig-1"}}},{"toolUse":{"toolUseId":"call_1","name":"look","input":{}}}]}},
	"stopReason":"tool_use","usage":{"inputTokens":20,"outputTokens":5,"totalTokens":25}}`

// @scenario "Reasoning from a private Bedrock endpoint goes back unchanged"
func TestResponsesConverse_SignatureWithoutTextRoundTrip(t *testing.T) {
	streamed := streamFromBedrock(
		t, bedrockClaude, frameStart,
		frameDelta("0", `{"reasoningContent":{"signature":"sig-1"}}`), frameBlockStop("0"),
		converseFrame{"contentBlockStart", `{"contentBlockIndex":1,"start":{"toolUse":{"toolUseId":"call_1","name":"look"}}}`},
		frameBlockStop("1"), frameStop("tool_use"), frameMetadata,
	)
	require.NoError(t, streamed.err)

	upstream := newBedrockUpstream(t, "application/json", []byte(signedOnly))
	router, cred := newLocalRouter(t), vpceBedrockCred(upstream.server.URL)
	whole, err := router.Dispatch(context.Background(), bedrockResponsesRequest(bedrockClaude, `"input":"cats?","tools":[`+lookTool+`]`), cred)
	require.NoError(t, err)

	for shape, answer := range map[string]gjson.Result{"streamed": streamed.final, "whole": gjson.ParseBytes(whole.Body)} {
		output := answer.Get("output").Array()
		require.Len(t, output, 2, "%s: %s", shape, answer.Raw)
		history := `"input":[{"role":"user","content":"cats?"},` + output[0].Raw + "," + output[1].Raw + `,{"type":"function_call_output","call_id":"call_1","output":"7"}],"tools":[` + lookTool + `]`
		_, err := router.Dispatch(context.Background(), bedrockResponsesRequest(bedrockClaude, history), cred)
		require.NoError(t, err)
		block := upstream.sent.Get("messages.1.content.0.reasoningContent.reasoningText")
		assert.Equal(t, "sig-1", block.Get("signature").String(), "%s: %s", shape, upstream.sent.Raw)
		assert.Empty(t, block.Get("text").String())
	}
}

// @scenario "Reasoning from a private Bedrock endpoint goes back unchanged"
func TestResponsesConverse_AsksOpus47ForItsReasoning(t *testing.T) {
	upstream := newBedrockUpstream(t, "application/json", []byte(reasonedToolCall))
	router, cred := newLocalRouter(t), vpceBedrockCred(upstream.server.URL)
	for _, reasoning := range []string{`{"effort":"low"}`, `{"max_tokens":2048}`} {
		_, err := router.Dispatch(context.Background(), bedrockResponsesRequest("eu.anthropic.claude-opus-4-7", `"input":"hi","reasoning":`+reasoning), cred)
		require.NoError(t, err)
		assert.JSONEq(t, `{"type":"adaptive","display":"summarized"}`, upstream.sent.Get("additionalModelRequestFields.thinking").Raw)
	}
}

// @scenario "A tool choice of none keeps the model from calling a tool"
func TestResponses_ToolChoiceNoneOnBedrock(t *testing.T) {
	const text = `{"output":{"message":{"role":"assistant","content":[{"text":"hi"}]}},"stopReason":"end_turn","usage":{"inputTokens":2,"outputTokens":1,"totalTokens":3}}`
	upstream := newBedrockUpstream(t, "application/json", []byte(text))
	lanes := map[string]domain.Credential{"private endpoint": vpceBedrockCred(upstream.server.URL), "ordinary credential": ordinaryBedrockCred()}
	for lane, cred := range lanes {
		for _, choice := range []string{`"none"`, `{"type":"none"}`} {
			t.Run(lane+" "+choice, func(t *testing.T) {
				req := bedrockResponsesRequest(bedrockClaude, `"input":"hi","tools":[`+lookTool+`],"tool_choice":`+choice)
				if lane == "ordinary credential" {
					assert.False(t, bifrostBedrockBody(t, req, cred).Get("toolConfig").Exists())
					return
				}
				_, err := newLocalRouter(t).Dispatch(context.Background(), req, cred)
				require.NoError(t, err)
				assert.False(t, upstream.sent.Get("toolConfig").Exists(), upstream.sent.Raw)
			})
		}
	}
}

// @scenario "An image or file reaches a Bedrock model, or the model reads that it is missing"
func TestResponses_AttachmentsOnBedrock(t *testing.T) {
	upstream := newBedrockUpstream(t, "application/json", []byte(reasonedToolCall))
	const (
		png  = `{"type":"input_image","image_url":"data:image/png;base64,iVBORw0KGgo="}`
		pdf  = `{"type":"input_file","filename":"report.pdf","file_data":"data:application/pdf;base64,JVBERi0xLjQK"}`
		turn = `"input":[{"role":"user","content":[{"type":"input_text","text":"Compare."},` + pdf + `,` + pdf + `]},` +
			`{"type":"function_call","call_id":"c","name":"look","arguments":"{}"},` +
			`{"type":"function_call_output","call_id":"c","output":[{"type":"input_text","text":"a chart"},` + png + `]}],"tools":[` + lookTool + `]`
	)
	lanes := map[string]func(model string) gjson.Result{
		"private endpoint": func(model string) gjson.Result {
			_, err := newLocalRouter(t).Dispatch(context.Background(), bedrockResponsesRequest(model, turn), vpceBedrockCred(upstream.server.URL))
			require.NoError(t, err)
			return upstream.sent
		},
		"ordinary credential": func(model string) gjson.Result {
			return bifrostBedrockBody(t, bedrockResponsesRequest(model, turn), ordinaryBedrockCred())
		},
	}
	for lane, send := range lanes {
		t.Run(lane, func(t *testing.T) {
			sent := send(bedrockClaude)
			names := sent.Get("messages.0.content.#.document.name").Array()
			require.Len(t, names, 2, sent.Raw)
			assert.NotEqual(t, names[0].String(), names[1].String(), "Bedrock refuses two documents of one name")
			assert.Equal(t, "iVBORw0KGgo=", sent.Get("messages.2.content.0.toolResult.content.1.image.source.bytes").String(), sent.Raw)

			sent = send("eu.amazon.nova-micro-v1:0")
			assert.Contains(t, sent.Get("messages.2.content.0.toolResult.content.1.text").String(), "[The tool also returned an image", sent.Raw)
		})
	}
}

// @scenario "A field the answer would silently lack is refused by name"
func TestResponses_RefusesWhatTheAnswerWouldLack(t *testing.T) {
	cases := map[string]string{
		"text.format":  `"text":{"format":{"type":"json_object"}}`,
		"top_logprobs": `"top_logprobs":2`,
		"include":      `"include":["message.output_text.logprobs"]`,
		"input":        `"input":[{"type":"compaction","id":"cmp_1","encrypted_content":"sealed"},{"role":"user","content":"hi"}]`,
	}
	targets := map[string]domain.Credential{
		bedrockGPT:         vpceBedrockCred("https://bedrock-runtime.eu-central-1.amazonaws.com"),
		"claude-haiku-4-5": {ID: "a", ProviderID: domain.ProviderAnthropic, APIKey: "k"},
	}
	for model, cred := range targets {
		for field, fragment := range cases {
			t.Run(model+" "+field, func(t *testing.T) {
				if field != "input" {
					fragment = `"input":"hi",` + fragment
				}
				req := bedrockResponsesRequest(model, fragment)
				req.Resolved.ProviderID = cred.ProviderID
				_, err := newLocalRouter(t).Dispatch(context.Background(), req, cred)
				require.Error(t, err)
				assert.Contains(t, err.Error(), "refusing to drop '"+field+"' for "+string(cred.ProviderID)+"/"+model)
			})
		}
	}
}

// @scenario "A parameter a converted request drops is reported or refused"
func TestResponses_DroppedParameters(t *testing.T) {
	upstream := newBedrockUpstream(t, "application/json", []byte(reasonedToolCall))
	router, cred := newLocalRouter(t), vpceBedrockCred(upstream.server.URL)
	const fields = `"input":"hi","store":false,"temperature":0.2,"top_p":0.9,"parallel_tool_calls":false,"service_tier":"flex","reasoning":{"summary":"auto"}`

	ctx := pipeline.NewMetaContext(context.Background())
	_, err := router.Dispatch(ctx, bedrockResponsesRequest(bedrockClaude, fields), cred)
	require.NoError(t, err)
	assert.Equal(t, []string{"parallel_tool_calls", "service_tier", "top_p"}, pipeline.MetaFromContext(ctx).Snapshot().ParamsDropped)
	assert.True(t, upstream.sent.Get("inferenceConfig.temperature").Exists())
	assert.False(t, upstream.sent.Get("inferenceConfig.topP").Exists(), "Claude refuses the pair")

	// Chat carries these three; a Responses body has other words or none for them.
	const chatWords = `"input":"hi","max_tokens":9,"stop":["END"],"context_management":[{"type":"compaction"}]`
	ctx = pipeline.NewMetaContext(context.Background())
	_, err = router.Dispatch(ctx, bedrockResponsesRequest(bedrockClaude, chatWords), cred)
	require.NoError(t, err)
	assert.Equal(t, []string{"context_management", "max_tokens", "stop"}, pipeline.MetaFromContext(ctx).Snapshot().ParamsDropped)
	_, err = router.Dispatch(context.Background(), bedrockResponsesRequest(bedrockClaude, chatWords+`,"drop_tuning_params":false`), cred)
	require.ErrorContains(t, err, "refusing to drop 'max_tokens' for bedrock/"+bedrockClaude)

	_, err = router.Dispatch(context.Background(), bedrockResponsesRequest(bedrockGPT, `"input":"hi","parallel_tool_calls":false,"drop_tuning_params":false`), cred)
	require.Error(t, err)
	assert.Contains(t, err.Error(), "refusing to drop 'parallel_tool_calls' for bedrock/"+bedrockGPT)

	ctx = pipeline.NewMetaContext(context.Background())
	_, err = router.Dispatch(ctx, bedrockResponsesRequest(bedrockGPT, `"input":"hi","store":false,"parallel_tool_calls":true,"truncation":"disabled","drop_tuning_params":false`), cred)
	require.NoError(t, err, "values that change nothing are not drops")
	assert.Empty(t, pipeline.MetaFromContext(ctx).Snapshot().ParamsDropped)
}

// @scenario "A Bedrock credential without a key pair signs as the gateway where that is allowed"
func TestBedrockConverse_SignsWithTheProcessIdentity(t *testing.T) {
	t.Setenv("AWS_ACCESS_KEY_ID", "AKIAPROCESS")
	t.Setenv("AWS_SECRET_ACCESS_KEY", "processsecret")
	upstream := newBedrockUpstream(t, "application/json", []byte(reasonedToolCall))
	cred := vpceBedrockCred(upstream.server.URL)
	delete(cred.Extra, "access_key")
	delete(cred.Extra, "secret_key")
	router := newLocalRouter(t)

	_, err := router.Dispatch(context.Background(), bedrockResponsesRequest(bedrockClaude, `"input":"hi"`), cred)
	require.Error(t, err, "refused unless the operator allows it")
	assert.Empty(t, upstream.path)

	router.ambientAWS = true
	_, err = router.Dispatch(context.Background(), bedrockResponsesRequest(bedrockClaude, `"input":"hi"`), cred)
	require.NoError(t, err)
	assert.Contains(t, upstream.auth, "Credential=AKIAPROCESS/")
}
