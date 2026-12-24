package providers

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	brtypes "github.com/aws/aws-sdk-go-v2/service/bedrockruntime/types"
	bifrost "github.com/maximhq/bifrost/core"
	bfanthropic "github.com/maximhq/bifrost/core/providers/anthropic"
	bfbedrock "github.com/maximhq/bifrost/core/providers/bedrock"
	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Spec: specs/ai-gateway/managed-bedrock-vpce-endpoint.feature

const novaID = "eu.amazon.nova-lite-v1:0"

// bedrockStandIn takes the place of Bedrock behind bifrost: it keeps the
// Converse body bifrost would send and answers with the next status.
type bedrockStandIn struct {
	t        *testing.T
	statuses []int
	bodies   []*bfbedrock.BedrockConverseRequest
	// answer is a Converse answer, or frames a ConverseStream, to convert as
	// bifrost does. Without them the answer is empty and a stream an error.
	answer string
	frames []converseFrame
}

// converted is the stand-in's answer through bifrost's own converters.
func (b *bedrockStandIn) converted(ctx *bfschemas.BifrostContext, model string) *bfschemas.LLMPluginShortCircuit {
	answer := &bfbedrock.BedrockConverseResponse{}
	require.NoError(b.t, json.Unmarshal([]byte(b.answer), answer))
	chat, err := answer.ToBifrostChatResponse(ctx, model)
	require.NoError(b.t, err)
	responses, err := answer.ToBifrostResponsesResponse(ctx)
	require.NoError(b.t, err)
	return &bfschemas.LLMPluginShortCircuit{Response: &bfschemas.BifrostResponse{ChatResponse: chat, ResponsesResponse: responses}}
}

// streamed is the stand-in's stream as Responses events, which bifrost ends
// itself when the frames stop.
func (b *bedrockStandIn) streamed(model string) *bfschemas.LLMPluginShortCircuit {
	state := bfbedrock.NewBedrockResponsesStreamState()
	state.Model = &model
	usage := &bfschemas.ResponsesResponseUsage{}
	var events []*bfschemas.BifrostResponsesStreamResponse
	for _, frame := range b.frames {
		event := &bfbedrock.BedrockStreamEvent{}
		require.NoError(b.t, json.Unmarshal([]byte(frame.payload), event))
		if event.Usage != nil {
			usage.InputTokens, usage.OutputTokens, usage.TotalTokens = event.Usage.InputTokens, event.Usage.OutputTokens, event.Usage.TotalTokens
		}
		converted, _, _ := event.ToBifrostResponsesStream(len(events), state)
		events = append(events, converted...)
	}
	events = append(events, bfbedrock.FinalizeBedrockStream(state, len(events), usage, nil)...)
	stream := make(chan *bfschemas.BifrostStreamChunk, len(events))
	for _, chunk := range responsesChunks(events) {
		stream <- chunk
	}
	close(stream)
	return &bfschemas.LLMPluginShortCircuit{Stream: stream}
}

// streamedChat is the stand-in's stream as chat chunks. Bifrost ends it with the
// stop reason and the usage it saw, if any.
func (b *bedrockStandIn) streamedChat(model string) *bfschemas.LLMPluginShortCircuit {
	state := bfbedrock.NewBedrockStreamState()
	final := &bfschemas.BifrostChatResponse{ID: "c1", Model: model, Object: "chat.completion.chunk", Usage: &bfschemas.BifrostLLMUsage{}, Choices: []bfschemas.BifrostResponseChoice{{}}}
	stream := make(chan *bfschemas.BifrostStreamChunk, len(b.frames)+1)
	for _, frame := range b.frames {
		event := &bfbedrock.BedrockStreamEvent{}
		require.NoError(b.t, json.Unmarshal([]byte(frame.payload), event))
		if event.StopReason != nil {
			reason := bfanthropic.ConvertAnthropicFinishReasonToBifrost(bfanthropic.AnthropicStopReason(*event.StopReason))
			final.Choices[0].FinishReason = &reason
		}
		if event.Usage != nil {
			final.Usage.PromptTokens, final.Usage.CompletionTokens, final.Usage.TotalTokens = event.Usage.InputTokens, event.Usage.OutputTokens, event.Usage.TotalTokens
		}
		if chunk, _, _ := event.ToBifrostChatCompletionStream(state); chunk != nil {
			chunk.ID, chunk.Model = "c1", model
			stream <- &bfschemas.BifrostStreamChunk{BifrostChatResponse: chunk}
		}
	}
	stream <- &bfschemas.BifrostStreamChunk{BifrostChatResponse: final}
	close(stream)
	return &bfschemas.LLMPluginShortCircuit{Stream: stream}
}

func (b *bedrockStandIn) GetName() string { return "bedrock-stand-in" }
func (b *bedrockStandIn) Cleanup() error  { return nil }

func (b *bedrockStandIn) PreRequestHook(*bfschemas.BifrostContext, *bfschemas.BifrostRequest) error {
	return nil
}

func (b *bedrockStandIn) PostLLMHook(_ *bfschemas.BifrostContext, resp *bfschemas.BifrostResponse, berr *bfschemas.BifrostError) (*bfschemas.BifrostResponse, *bfschemas.BifrostError, error) {
	return resp, berr, nil
}

func (b *bedrockStandIn) PreLLMHook(ctx *bfschemas.BifrostContext, req *bfschemas.BifrostRequest) (*bfschemas.BifrostRequest, *bfschemas.LLMPluginShortCircuit, error) {
	var body *bfbedrock.BedrockConverseRequest
	var err error
	if req.ChatRequest != nil {
		body, err = bfbedrock.ToBedrockChatCompletionRequest(ctx, req.ChatRequest)
	} else {
		body, err = bfbedrock.ToBedrockResponsesRequest(ctx, req.ResponsesRequest)
	}
	if err != nil {
		b.t.Errorf("bifrost could not convert the request: %v", err)
	}
	b.bodies = append(b.bodies, body)
	if _, model, _ := req.GetRequestFields(); b.answer != "" {
		return req, b.converted(ctx, model), nil
	} else if b.frames != nil {
		if req.ChatRequest != nil {
			return req, b.streamedChat(model), nil
		}
		return req, b.streamed(model), nil
	}
	status := http.StatusOK
	if len(b.statuses) >= len(b.bodies) {
		status = b.statuses[len(b.bodies)-1]
	}
	if status != http.StatusOK || strings.HasSuffix(string(req.RequestType), "stream") {
		return req, &bfschemas.LLMPluginShortCircuit{Error: &bfschemas.BifrostError{
			StatusCode: &status, Error: &bfschemas.ErrorField{Message: "stand-in"}, AllowFallbacks: bfschemas.Ptr(false),
		}}, nil
	}
	return req, &bfschemas.LLMPluginShortCircuit{Response: &bfschemas.BifrostResponse{
		ChatResponse: &bfschemas.BifrostChatResponse{}, ResponsesResponse: &bfschemas.BifrostResponsesResponse{},
	}}, nil
}

func newBedrockStandIn(t *testing.T, statuses ...int) (*BifrostRouter, *bedrockStandIn) {
	t.Helper()
	standIn := &bedrockStandIn{t: t, statuses: statuses}
	return routerWith(t, standIn), standIn
}

// routerWith is a router whose provider calls go to the stand-in.
func routerWith(t *testing.T, standIn bfschemas.LLMPlugin) *BifrostRouter {
	t.Helper()
	router := newTestRouter(t)
	bf, err := bifrost.Init(context.Background(), bfschemas.BifrostConfig{
		Account:         &account{logger: zap.NewNop(), egressProxy: router.egressProxy, privateProxy: router.privateProxy},
		LLMPlugins:      []bfschemas.LLMPlugin{standIn},
		InitialPoolSize: 1,
		Logger:          &bifrostLogger{logger: zap.NewNop()},
	})
	require.NoError(t, err)
	router.bf.Shutdown()
	router.bf = bf
	return router
}

var ordinaryBedrock = domain.Credential{
	ID: "ordinary", ProviderID: domain.ProviderBedrock,
	Extra: map[string]string{"access_key": "a", "secret_key": "b", "region": "eu-central-1"},
}

func bedrockRequest(kind domain.RequestType, model, messages string) *domain.Request {
	return &domain.Request{
		Type: kind, Model: model, Body: []byte(`{"model":"m","max_tokens":9,"messages":[` + messages + `]}`),
		Resolved: &domain.ResolvedModel{ProviderID: domain.ProviderBedrock, ModelID: model},
	}
}

// sentTurns renders each message of a Converse body, one line per block.
func sentTurns(t *testing.T, body *bfbedrock.BedrockConverseRequest) [][]string {
	t.Helper()
	bytesOf := func(encoded *string) string {
		data, err := base64.StdEncoding.DecodeString(*encoded)
		require.NoError(t, err)
		return string(data)
	}
	var lines func(prefix string, blocks []bfbedrock.BedrockContentBlock) []string
	lines = func(prefix string, blocks []bfbedrock.BedrockContentBlock) (out []string) {
		for _, block := range blocks {
			switch {
			case block.Text != nil:
				out = append(out, prefix+*block.Text)
			case block.Image != nil:
				out = append(out, prefix+block.Image.Format+" "+bytesOf(block.Image.Source.Bytes))
			case block.Document != nil:
				out = append(out, prefix+block.Document.Name+"."+block.Document.Format+" "+bytesOf(block.Document.Source.Bytes))
			case block.ToolResult != nil:
				out = append(out, lines(block.ToolResult.ToolUseID+"> ", block.ToolResult.Content)...)
			case block.ToolUse != nil:
				out = append(out, prefix+"use "+block.ToolUse.ToolUseID)
			}
		}
		return out
	}
	var turns [][]string
	for _, m := range body.Messages {
		turns = append(turns, lines("", m.Content))
	}
	return turns
}

func sendOnBifrost(t *testing.T, req *domain.Request) ([][]string, error) {
	t.Helper()
	router, standIn := newBedrockStandIn(t)
	_, err := router.Dispatch(context.Background(), req, ordinaryBedrock)
	if len(standIn.bodies) == 0 {
		return nil, err
	}
	return sentTurns(t, standIn.bodies[0]), err
}

const (
	chatToolCall      = `{"role":"user","content":"Go."},{"role":"assistant","content":"","tool_calls":[{"id":"c1","type":"function","function":{"name":"look","arguments":"{}"}}]}`
	anthropicToolCall = `{"role":"user","content":"Go."},{"role":"assistant","content":[{"type":"tool_use","id":"c1","name":"look","input":{}}]}`
	pdfFile           = `{"type":"file","file":{"filename":"Q3.pdf","file_data":` + helloPDF + `}}`
	pdfDocument       = `{"type":"document","title":"Q3.pdf","source":{"type":"base64","media_type":"application/pdf","data":"aGVsbG8="}}`
	redSource         = `{"type":"image","source":{"type":"base64","media_type":"image/png","data":"cmVk"}}`
	attachedPointer   = "c1> [File 1 from the result of tool call c1 is attached after the tool results.]"
	attachedTitle     = "File 1 from the result of tool call c1:"
	notPassedOn       = " that could not be passed on to this model, so it is missing here. Calling the tool again will not help.]"
)

func TestBedrockChatAttachmentsThroughBifrost(t *testing.T) {
	/** @scenario "An ordinary Bedrock credential sends the same attachments" */
	t.Run("a file of a tool result follows the results", func(t *testing.T) {
		for _, model := range []string{claudeID, novaID} {
			got, err := sendOnBifrost(t, bedrockRequest(domain.RequestTypeChat, model,
				chatToolCall+`,{"role":"tool","tool_call_id":"c1","content":[{"type":"text","text":"ok"},`+redImage+`,`+pdfFile+`]},{"role":"user","content":"Sum it up."}`))
			require.NoError(t, err)
			assert.Equal(t, [][]string{{"Go."}, {"use c1"}, {"c1> ok", "c1> png red", attachedPointer}, {attachedTitle, "Q3.pdf hello"}, {"Sum it up."}}, got)
		}
	})

	t.Run("a model that takes no file says so in the result", func(t *testing.T) {
		got, err := sendOnBifrost(t, bedrockRequest(domain.RequestTypeChat, "meta.llama3-70b-instruct-v1:0",
			chatToolCall+`,{"role":"tool","tool_call_id":"c1","content":[`+pdfFile+`,`+redImage+`]}`))
		require.NoError(t, err)
		assert.Equal(t, []string{`c1> [The tool also returned a file named "Q3.pdf"` + notPassedOn, "c1> png red"}, got[2])
	})

	t.Run("Nova Micro takes no image either", func(t *testing.T) {
		got, err := sendOnBifrost(t, bedrockRequest(domain.RequestTypeChat, "eu.amazon.nova-micro-v1:0",
			chatToolCall+`,{"role":"tool","tool_call_id":"c1","content":[`+redImage+`]}`))
		require.NoError(t, err)
		assert.Equal(t, []string{"c1> [The tool also returned an image" + notPassedOn}, got[2])
	})

	t.Run("a user's files state their format, a name each and some text", func(t *testing.T) {
		got, err := sendOnBifrost(t, bedrockRequest(domain.RequestTypeChat, claudeID,
			`{"role":"user","content":[{"type":"file","file":{"file_data":"data:text/csv;charset=utf-8;base64,aGVsbG8="}},{"type":"file","file":{"file_data":`+helloPDF+`}}]}`))
		require.NoError(t, err)
		assert.Equal(t, [][]string{{"[Attached file]", "document.csv hello", "document-2.pdf hello"}}, got)
	})

	/** @scenario "An attachment Converse cannot take is a bad request that says why" */
	t.Run("a link that cannot be loaded is refused by name", func(t *testing.T) {
		_, err := sendOnBifrost(t, bedrockRequest(domain.RequestTypeChat, claudeID,
			`{"role":"user","content":[{"type":"image_url","image_url":{"url":"http://127.0.0.1/a.png"}}]}`))
		require.True(t, herr.IsCode(err, domain.ErrBadRequest), "%v", err)
		assert.Contains(t, refusalText(err), "image could not be read")
	})

	t.Run("the attachment of an assistant or system message is named", func(t *testing.T) {
		got, err := sendOnBifrost(t, bedrockRequest(domain.RequestTypeChat, claudeID,
			`{"role":"user","content":"Draw."},{"role":"assistant","content":[`+redImage+`]},{"role":"user","content":"Thanks."}`))
		require.NoError(t, err)
		assert.Contains(t, got[1][0], "an image that was not passed on")

		got, err = sendOnBifrost(t, bedrockRequest(domain.RequestTypeChat, claudeID, `{"role":"system","content":[{"type":"text","text":"Read."},`+pdfFile+`]}`))
		require.NoError(t, err)
		assert.Equal(t, [][]string{{"Read.", "Q3.pdf hello"}}, got, "bifrost sends a lone system message as the user's")
	})
}

func TestBedrockMessagesAttachmentsThroughBifrost(t *testing.T) {
	/** @scenario "An ordinary Bedrock credential sends the same attachments" */
	t.Run("a document of a tool result follows the results", func(t *testing.T) {
		got, err := sendOnBifrost(t, bedrockRequest(domain.RequestTypeMessages, claudeID,
			anthropicToolCall+`,{"role":"user","content":[{"type":"tool_result","tool_use_id":"c1","content":[{"type":"text","text":"ok"},`+redSource+`,`+pdfDocument+`]},{"type":"text","text":"Sum it up."}]}`))
		require.NoError(t, err)
		require.Len(t, got, 3)
		assert.Equal(t, []string{"c1> ok", "c1> png red", attachedPointer, attachedTitle, "Q3.pdf hello", "Sum it up."}, got[2])
	})

	t.Run("a document link of a tool result is named", func(t *testing.T) {
		got, err := sendOnBifrost(t, bedrockRequest(domain.RequestTypeMessages, claudeID,
			anthropicToolCall+`,{"role":"user","content":[{"type":"tool_result","tool_use_id":"c1","content":[{"type":"document","source":{"type":"url","url":"https://example.com/a.pdf"}}]}]}`))
		require.NoError(t, err)
		assert.Equal(t, []string{"c1> [The tool also returned a file as a link, which was not opened: https://example.com/a.pdf. A tool can return the data itself instead.]"}, got[2])
	})

	t.Run("a tool result image that cannot be loaded is named", func(t *testing.T) {
		got, err := sendOnBifrost(t, bedrockRequest(domain.RequestTypeMessages, claudeID,
			anthropicToolCall+`,{"role":"user","content":[{"type":"tool_result","tool_use_id":"c1","content":[{"type":"image","source":{"type":"url","url":"http://127.0.0.1/a.png"}}]}]}`))
		require.NoError(t, err)
		assert.Equal(t, []string{"c1> [The tool also returned an image that could not be loaded, so it is missing here. Another link or file format may work.]"}, got[2])
	})

	/** @scenario "An attachment Converse cannot take is a bad request that says why" */
	t.Run("a document link that cannot be loaded is refused by name", func(t *testing.T) {
		_, err := sendOnBifrost(t, bedrockRequest(domain.RequestTypeMessages, claudeID,
			`{"role":"user","content":[{"type":"text","text":"Hi"},{"type":"document","source":{"type":"url","url":"http://127.0.0.1/a.pdf"}}]}`))
		var upstream *domain.UpstreamError
		require.ErrorAs(t, err, &upstream)
		assert.Equal(t, http.StatusBadRequest, upstream.StatusCode)
		assert.Contains(t, upstream.Message, "file could not be read")
	})

	t.Run("every source of a document is sent, with one line of text at most", func(t *testing.T) {
		got, err := sendOnBifrost(t, bedrockRequest(domain.RequestTypeMessages, claudeID, `{"role":"user","content":[`+
			`{"type":"document","source":{"type":"text","media_type":"text/plain","data":"aGVsbG8="}},`+pdfDocument+`]}`))
		require.NoError(t, err)
		assert.Equal(t, [][]string{{"[Attached file]", "document.txt aGVsbG8=", "Q3.pdf hello"}}, got)

		got, err = sendOnBifrost(t, bedrockRequest(domain.RequestTypeMessages, claudeID, `{"role":"user","content":[`+
			`{"type":"document","source":{"type":"content","content":[{"type":"text","text":"One."},`+redSource+`]}},{"type":"text","text":"Read."}]}`))
		require.NoError(t, err)
		assert.Equal(t, [][]string{{"One.", "png red", "Read."}}, got)
	})
}

/** @scenario "A compacted conversation keeps its summary" */
func TestCompactionSummaryReachesBedrock(t *testing.T) {
	const compacted = `{"role":"assistant","content":[{"type":"compaction","content":"They want a report."}]},{"role":"user","content":"Continue."}`
	for _, tc := range []struct {
		history string
		want    [][]string
	}{
		{compacted, [][]string{{"[The earlier conversation is not included here.]"}, {"They want a report."}, {"Continue."}}},
		{`{"role":"user","content":"Go."},` + compacted, [][]string{{"Go."}, {"They want a report."}, {"Continue."}}},
		{`{"role":"system","content":"Be brief."},` + compacted, [][]string{{"[The earlier conversation is not included here.]"}, {"They want a report."}, {"Continue."}}},
		{`{"role":"assistant","content":"Hi, how can I help?"},{"role":"user","content":"Hi."}`, [][]string{{"Hi, how can I help?"}, {"Hi."}}},
		{`{"role":"assistant","content":[{"type":"compaction","content":null}]},{"role":"user","content":"Continue."}`, [][]string{{"Continue."}}},
	} {
		got, err := sendOnBifrost(t, bedrockRequest(domain.RequestTypeMessages, claudeID, tc.history))
		require.NoError(t, err)
		assert.Equal(t, tc.want, got)

		got = [][]string{}
		for _, m := range converseMessagesOf(t, claudeID, tc.history) {
			got = append(got, describeBlocks(t, m.Content))
		}
		assert.Equal(t, tc.want, got)
	}
}

// converseMessagesOf are the messages a private endpoint gets for an
// Anthropic conversation.
func converseMessagesOf(t *testing.T, model, history string) []brtypes.Message {
	t.Helper()
	bfCtx := bfschemas.NewBifrostContext(context.Background(), time.Time{})
	bfReq, err := buildMessagesResponsesRequest(bfCtx, bedrockRequest(domain.RequestTypeMessages, model, history), bfschemas.Bedrock, model)
	require.NoError(t, err)
	input, err := converseInputFromResponsesRequest(bfCtx, bfReq, model, ordinaryBedrock)
	require.NoError(t, err)
	return input.Messages
}

// cachePointsOnBifrost counts the cache points between the blocks of an
// Anthropic conversation sent with an ordinary credential.
func cachePointsOnBifrost(t *testing.T, model, history string) (points int) {
	t.Helper()
	router, standIn := newBedrockStandIn(t)
	_, err := router.Dispatch(context.Background(), bedrockRequest(domain.RequestTypeMessages, model, history), ordinaryBedrock)
	require.NoError(t, err)
	for _, m := range standIn.bodies[0].Messages {
		for _, block := range m.Content {
			if block.CachePoint != nil {
				points++
			}
		}
	}
	return points
}

/** @scenario "A cache marker on an attachment is kept" */
func TestAttachmentCacheMarkersOnConverse(t *testing.T) {
	const marker = `,"cache_control":{"type":"ephemeral"}}`
	marked := func(part string) string { return strings.TrimSuffix(part, "}") + marker }

	user := `{"role":"user","content":[` + marked(pdfDocument) + `,` + marked(redSource) + `,{"type":"text","text":"Read."}]}`
	for model, want := range map[string][]string{
		claudeID: {"Document", "CachePoint", "Image", "CachePoint", "Text"},
		novaID:   {"Document", "Image", "Text"},
	} {
		var kinds []string
		for _, block := range converseMessagesOf(t, model, user)[0].Content {
			kinds = append(kinds, strings.TrimPrefix(fmt.Sprintf("%T", block), "*types.ContentBlockMember"))
		}
		assert.Equal(t, want, kinds, model)

		assert.Equal(t, len(want)-3, cachePointsOnBifrost(t, model, user), model)
	}

	markedResult := `{"type":"tool_result","tool_use_id":"c1","content":[` + redSource + `]` + marker
	assert.Zero(t, cachePointsOnBifrost(t, novaID, anthropicToolCall+`,{"role":"user","content":[`+markedResult+`]}`))
}

/** @scenario "Bedrock refusing an attachment of a tool result does not fail the conversation" */
func TestRefusedToolAttachmentsAreLeftOut(t *testing.T) {
	const refused = `[The tool also returned a file named "Q3.pdf", left out because Bedrock refused the request with it. It may be too large or damaged.]`
	chat := bedrockRequest(domain.RequestTypeChat, claudeID, chatToolCall+`,{"role":"tool","tool_call_id":"c1","content":[`+pdfFile+`]}`)
	messages := bedrockRequest(domain.RequestTypeMessages, claudeID, anthropicToolCall+`,{"role":"user","content":[{"type":"tool_result","tool_use_id":"c1","content":[`+pdfDocument+`]}]}`)

	t.Run("the call is made again without them", func(t *testing.T) {
		for status, req := range map[int]*domain.Request{http.StatusBadRequest: chat, http.StatusRequestEntityTooLarge: messages} {
			router, standIn := newBedrockStandIn(t, status)
			_, err := router.Dispatch(context.Background(), req, ordinaryBedrock)
			require.NoError(t, err)
			require.Len(t, standIn.bodies, 2)
			assert.Equal(t, []string{"c1> " + refused}, sentTurns(t, standIn.bodies[1])[2])

			router, standIn = newBedrockStandIn(t, status)
			_, err = router.DispatchStream(context.Background(), req, ordinaryBedrock)
			require.Error(t, err, "the stand-in does not stream")
			require.Len(t, standIn.bodies, 2)
			assert.Equal(t, []string{"c1> " + refused}, sentTurns(t, standIn.bodies[1])[2])
		}
	})

	t.Run("on a private endpoint too", func(t *testing.T) {
		upstream := newRecordedUpstream(t, http.StatusBadRequest, `{"message":"The PDF specified was not valid."}`)
		router, err := NewBifrostRouter(context.Background(), BifrostOptions{Logger: zap.NewNop(), AllowedEndpointHosts: []string{"127.0.0.1"}})
		require.NoError(t, err)
		t.Cleanup(router.Close)
		cred := ordinaryBedrock
		cred.Extra = map[string]string{"access_key": "a", "secret_key": "b", "region": "eu-central-1", "base_url": upstream.server.URL}
		_, err = router.Dispatch(context.Background(), chat, cred)
		require.Error(t, err)
		assert.Equal(t, 2, upstream.hits)
		assert.Contains(t, upstream.body, "left out because Bedrock refused")
	})

	t.Run("any other refusal is returned at once", func(t *testing.T) {
		for _, tc := range []struct {
			req    *domain.Request
			status int
		}{
			{bedrockRequest(domain.RequestTypeChat, claudeID, `{"role":"user","content":[{"type":"text","text":"Read."},`+pdfFile+`]}`), http.StatusBadRequest},
			{chat, http.StatusTooManyRequests},
		} {
			router, standIn := newBedrockStandIn(t, tc.status)
			_, err := router.Dispatch(context.Background(), tc.req, ordinaryBedrock)
			require.Error(t, err)
			assert.Len(t, standIn.bodies, 1)
		}
	})
}

/** @scenario "A document in a tool result is named where the conversion would lose it" */
func TestToolResultDocumentsAreNamedForOtherProviders(t *testing.T) {
	bfCtx := bfschemas.NewBifrostContext(context.Background(), time.Time{})
	req := bedrockRequest(domain.RequestTypeMessages, "gemini-3-flash", anthropicToolCall+`,{"role":"user","content":[{"type":"tool_result","tool_use_id":"c1","content":[`+pdfDocument+`]}]}`)
	bfReq, err := buildMessagesResponsesRequest(bfCtx, req, bfschemas.Gemini, "gemini-3-flash")
	require.NoError(t, err)
	output := bfReq.Input[len(bfReq.Input)-1].Output.ResponsesFunctionToolCallOutputBlocks
	require.Len(t, output, 1)
	assert.Equal(t, `[The tool also returned a file named "Q3.pdf"`+notPassedOn, *output[0].Text)
}
