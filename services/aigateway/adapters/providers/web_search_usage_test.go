package providers

// Server-side web searches are billed per query on top of the tokens, so
// every lane that reads usage has to count them.
// Spec: specs/ai-gateway/spend-rating.feature
// Spec: specs/ai-gateway/cache-token-telemetry.feature

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

func TestUsageFromRawJSON_ReadsAnthropicWebSearchRequests(t *testing.T) {
	body := `{"type":"message","usage":{"input_tokens":120,"output_tokens":30,
		"server_tool_use":{"web_search_requests":2}}}`

	u := usageFromRawJSON([]byte(body), domain.RequestTypeMessages, webSearchSteps{})

	assert.Equal(t, 2, u.WebSearchRequests)
	assert.Equal(t, 120, u.PromptTokens)
}

func TestUsageFromRawJSON_CountsResponsesWebSearchCalls(t *testing.T) {
	body := `{"output":[
		{"type":"web_search_call","id":"ws_1","status":"completed"},
		{"type":"web_search_call","id":"ws_2","status":"completed"},
		{"type":"message","id":"msg_1"}],
		"usage":{"input_tokens":10,"output_tokens":5}}`

	u := usageFromRawJSON([]byte(body), domain.RequestTypeResponses, webSearchSteps{})

	assert.Equal(t, 2, u.WebSearchRequests)
}

func TestUsageFromRawJSON_NoSearchesIsZero(t *testing.T) {
	body := `{"output":[{"type":"message"}],"usage":{"input_tokens":10,"output_tokens":5}}`

	assert.Equal(t, 0, usageFromRawJSON([]byte(body), domain.RequestTypeResponses, webSearchSteps{}).WebSearchRequests)
}

func TestExtractResponsesUsage_CountsWebSearchCalls(t *testing.T) {
	search := bfschemas.ResponsesMessageTypeWebSearchCall
	message := bfschemas.ResponsesMessageTypeMessage
	resp := &bfschemas.BifrostResponsesResponse{
		Output: []bfschemas.ResponsesMessage{{Type: &search}, {Type: &message}, {Type: &search}, {Type: &search}},
		Usage:  &bfschemas.ResponsesResponseUsage{InputTokens: 50, OutputTokens: 20, TotalTokens: 70},
	}

	u := extractResponsesUsage(resp, webSearchSteps{})

	assert.Equal(t, 3, u.WebSearchRequests)
	assert.Equal(t, 50, u.PromptTokens)
}

func TestParseAnthropicPassthroughUsage_MessageDeltaCarriesWebSearchRequests(t *testing.T) {
	body := []byte("event: message_delta\n" +
		`data: {"type":"message_delta","usage":{"output_tokens":88,"server_tool_use":{"web_search_requests":4}}}` +
		"\n\n")

	u, ok := parseAnthropicPassthroughUsage(body)

	assert.True(t, ok)
	assert.Equal(t, 4, u.WebSearchRequests)
	assert.Equal(t, 88, u.CompletionTokens)
}

func TestMergePassthroughUsage_KeepsTheWebSearchCount(t *testing.T) {
	it := &bifrostStreamIterator{}
	it.mergePassthroughUsage(domain.Usage{PromptTokens: 10, WebSearchRequests: 2})
	it.mergePassthroughUsage(domain.Usage{CompletionTokens: 7})

	assert.Equal(t, 2, it.Usage().WebSearchRequests, "a later chunk without searches must not clear the count")
}

// anthropicSearchUsage is an Anthropic usage block that ran the given searches.
func anthropicSearchUsage(searches int) string {
	return `{"input_tokens":30,"output_tokens":12,"server_tool_use":{"web_search_requests":` + strconv.Itoa(searches) + `}}`
}

// fakeAnthropic answers /v1/messages in Anthropic's own shape, streamed or not,
// with the same usage either way.
func fakeAnthropic(t *testing.T, usage string) domain.Credential {
	t.Helper()
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sent, _ := io.ReadAll(r.Body)
		if gjson.GetBytes(sent, "stream").Bool() {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = io.WriteString(w, "event: message_start\ndata: "+
				`{"type":"message_start","message":{"id":"msg_1","type":"message","role":"assistant","content":[],"usage":{"input_tokens":30,"output_tokens":1}}}`+"\n\n"+
				"event: message_delta\ndata: "+
				`{"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":`+usage+"}\n\n"+
				"event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n")
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"id":"msg_1","type":"message","role":"assistant","model":"m",`+
			`"content":[{"type":"text","text":"ok"}],"stop_reason":"end_turn","usage":`+usage+`}`)
	}))
	t.Cleanup(provider.Close)
	return domain.Credential{ID: "a", ProviderID: domain.ProviderAnthropic, APIKey: "k", Extra: map[string]string{"base_url": provider.URL}}
}

// messagesUsage sends one /v1/messages call and returns the usage it recorded.
func messagesUsage(t *testing.T, router *BifrostRouter, cred domain.Credential, model, fields string, stream bool) domain.Usage {
	t.Helper()
	req := &domain.Request{
		Type: domain.RequestTypeMessages, Model: model,
		Body: []byte(`{"model":"` + model + `","stream":` + strconv.FormatBool(stream) + `,"max_tokens":3000,` +
			`"messages":[{"role":"user","content":"news?"}],"tools":[{"type":"web_search_20250305","name":"web_search"}]` + fields + `}`),
		Resolved: &domain.ResolvedModel{ProviderID: domain.ProviderAnthropic, ModelID: model},
	}
	if !stream {
		resp, err := router.Dispatch(context.Background(), req, cred)
		require.NoError(t, err, model)
		return resp.Usage
	}
	it, err := router.DispatchStream(context.Background(), req, cred)
	require.NoError(t, err, model)
	for it.Next(context.Background()) {
		_ = it.Chunk()
	}
	require.NoError(t, it.Err(), model)
	return it.Usage()
}

// @scenario "A Messages answer without streaming counts the web searches the provider reports"
func TestMessages_WebSearchesCountTheSameStreamedOrNot(t *testing.T) {
	cred := fakeAnthropic(t, anthropicSearchUsage(3))
	router := newLocalRouter(t)
	for _, model := range []string{"claude-opus-5-5", "claude-sonnet-5-5", "claude-sonnet-4-5", "claude-haiku-5-5"} {
		for _, effort := range []string{"", `,"thinking":{"type":"adaptive"},"output_config":{"effort":"high"}`} {
			name := model + " effort=" + strconv.FormatBool(effort != "")
			whole := messagesUsage(t, router, cred, model, effort, false)
			streamed := messagesUsage(t, router, cred, model, effort, true)

			assert.Equal(t, 3, whole.WebSearchRequests, "%s not streamed", name)
			assert.Equal(t, 3, streamed.WebSearchRequests, "%s streamed", name)
			assert.Equal(t, streamed.PromptTokens, whole.PromptTokens, name)
			assert.Equal(t, streamed.CompletionTokens, whole.CompletionTokens, name)
		}
	}
}

// @scenario "A Messages answer that ran no web search records none"
func TestMessages_NoWebSearchRecordsZero(t *testing.T) {
	cred := fakeAnthropic(t, `{"input_tokens":30,"output_tokens":12}`)
	router := newLocalRouter(t)
	for _, stream := range []bool{false, true} {
		u := messagesUsage(t, router, cred, "claude-sonnet-5-5", "", stream)
		assert.Equal(t, 0, u.WebSearchRequests, "stream=%v", stream)
		assert.Equal(t, 12, u.CompletionTokens, "stream=%v", stream)
	}
}

// @scenario "A chat completion counts the web searches the provider reports"
func TestChat_WebSearchesCountTheSameStreamedOrNot(t *testing.T) {
	cred := fakeAnthropic(t, anthropicSearchUsage(2))
	router := newLocalRouter(t)
	for _, stream := range []bool{false, true} {
		req := &domain.Request{
			Type: domain.RequestTypeChat, Model: "claude-sonnet-5-5",
			Body: []byte(`{"model":"claude-sonnet-5-5","stream":` + strconv.FormatBool(stream) +
				`,"max_tokens":300,"messages":[{"role":"user","content":"news?"}]}`),
			Resolved: &domain.ResolvedModel{ProviderID: domain.ProviderAnthropic, ModelID: "claude-sonnet-5-5"},
		}
		var u domain.Usage
		if stream {
			it, err := router.DispatchStream(context.Background(), req, cred)
			require.NoError(t, err)
			for it.Next(context.Background()) {
				_ = it.Chunk()
			}
			require.NoError(t, it.Err())
			u = it.Usage()
		} else {
			resp, err := router.Dispatch(context.Background(), req, cred)
			require.NoError(t, err)
			u = resp.Usage
		}
		assert.Equal(t, 2, u.WebSearchRequests, "stream=%v", stream)
		assert.Equal(t, 12, u.CompletionTokens, "stream=%v", stream)
	}
}

// @scenario "A Responses answer counts each search once"
func TestExtractResponsesUsage_StatedCountWinsOverItems(t *testing.T) {
	search := bfschemas.ResponsesMessageTypeWebSearchCall
	billed := 1
	resp := &bfschemas.BifrostResponsesResponse{
		// Two searches ran, one ended in an error and was not billed.
		Output: []bfschemas.ResponsesMessage{{Type: &search}, {Type: &search}},
		Usage: &bfschemas.ResponsesResponseUsage{
			InputTokens: 50, OutputTokens: 20,
			OutputTokensDetails: &bfschemas.ResponsesResponseOutputTokens{NumSearchQueries: &billed},
		},
	}

	assert.Equal(t, 1, extractResponsesUsage(resp, webSearchSteps{}).WebSearchRequests, "the errored search is not billed")

	same := 2
	resp.Usage.OutputTokensDetails.NumSearchQueries = &same
	assert.Equal(t, 2, extractResponsesUsage(resp, webSearchSteps{}).WebSearchRequests, "items and count are the same searches, not added")
}

const geminiGrounded = `{"candidates":[{"content":{"parts":[{"text":"ok"}]},"finishReason":"STOP",` +
	`"groundingMetadata":{"webSearchQueries":["a","b","c"],"groundingChunks":[{"web":{"uri":"https://example.com"}}]}}],` +
	`"usageMetadata":{"promptTokenCount":30,"candidatesTokenCount":12,"totalTokenCount":42}}`

const geminiGroundedNoQuery = `{"candidates":[{"content":{"parts":[{"text":"ok"}]},"finishReason":"STOP",` +
	`"groundingMetadata":{"groundingChunks":[]}}],` +
	`"usageMetadata":{"promptTokenCount":30,"candidatesTokenCount":12,"totalTokenCount":42}}`

// @scenario "A Gemini answer counts the search queries it lists"
func TestGemini_WebSearchesFromGroundingQueries(t *testing.T) {
	assert.Equal(t, 3, webSearchRequestsFromRawJSON([]byte(geminiGrounded), webSearchSteps{}))
	n, stated := statedWebSearches([]byte(geminiGroundedNoQuery))
	assert.False(t, stated, "grounding without queries states no count")
	assert.Zero(t, n)

	u, ok := parseGeminiPassthroughUsage([]byte("data: " + geminiGrounded + "\n\n"))
	require.True(t, ok)
	assert.Equal(t, 3, u.WebSearchRequests, "native /v1beta lane")

	chat := &bfschemas.BifrostChatResponse{Usage: &bfschemas.BifrostLLMUsage{PromptTokens: 30, CompletionTokens: 12}}
	chat.ExtraFields.RawResponse = geminiGrounded
	assert.Equal(t, 3, extractUsage(chat).WebSearchRequests, "chat lane, not streamed")

	search := bfschemas.ResponsesMessageTypeWebSearchCall
	responses := &bfschemas.BifrostResponsesResponse{
		Output: []bfschemas.ResponsesMessage{{Type: &search}},
		Usage:  &bfschemas.ResponsesResponseUsage{InputTokens: 30, OutputTokens: 12},
	}
	responses.ExtraFields.RawResponse = geminiGrounded
	assert.Equal(t, 3, extractResponsesUsage(responses, webSearchSteps{}).WebSearchRequests, "Responses lane, not streamed")
	responses.ExtraFields.RawResponse = geminiGroundedNoQuery
	assert.Equal(t, 1, extractResponsesUsage(responses, webSearchSteps{}).WebSearchRequests, "grounded with no query keeps the engine's count")
}

// groundedGemini is a grounded Gemini answer from model whose candidates list
// the given queries.
func groundedGemini(model string, queries ...string) string {
	candidates := make([]string, 0, len(queries))
	for _, list := range queries {
		candidates = append(candidates, `{"groundingMetadata":{"webSearchQueries":[`+list+`]}}`)
	}
	return `{"modelVersion":"` + model + `","candidates":[` + strings.Join(candidates, ",") + `]}`
}

// @scenario "A Gemini answer counts the queries it lists the way Google bills its model"
func TestGemini_CountsAsGoogleBillsTheModel(t *testing.T) {
	const four = `"a","b","c","d"`
	for _, tc := range []struct {
		name, body string
		want       int
	}{
		{"Gemini 3, four queries", groundedGemini("gemini-3-flash", four), 4},
		{"Gemini 2.5, the same four queries", groundedGemini("gemini-2.5-flash", four), 1},
		{"Gemini 2.0, one grounded prompt", groundedGemini("gemini-2.0-flash-001", four), 1},
		{"a name it cannot place takes the newer rule", groundedGemini("gemini-flash-latest", four), 4},
		{"a repeated query counts once", groundedGemini("gemini-3-pro", `"a","a","b"`), 2},
		{"an empty query is ignored", groundedGemini("gemini-3-pro", `"a",""," "`), 1},
		{"only empty queries state nothing", groundedGemini("gemini-3-pro", `""`), 0},
		{"two candidates, unique over the answer", groundedGemini("gemini-3-pro", `"a","b"`, `"b","c"`), 3},
		{"two candidates on Gemini 2.5 are one prompt", groundedGemini("gemini-2.5-pro", `"a","b"`, `"b","c"`), 1},
	} {
		assert.Equal(t, tc.want, webSearchRequestsFromRawJSON([]byte(tc.body), webSearchSteps{}), tc.name)
	}
}

// @scenario "A Gemini answer counts the queries it lists the way Google bills its model"
func TestGemini_StreamedQueriesInPartsCountOnce(t *testing.T) {
	first := groundedGemini("gemini-3-flash", `"a","b"`)
	second := groundedGemini("gemini-3-flash", `"b","c","d"`)

	native := &bifrostStreamIterator{parseUsage: parseGeminiPassthroughUsage}
	native.takePassthrough([]byte("data: " + first + "\n\n"))
	native.takePassthrough([]byte("data: " + second + "\n\n"))
	assert.Equal(t, 4, native.Usage().WebSearchRequests, "native stream across reads")

	ch := make(chan *bfschemas.BifrostStreamChunk, 2)
	for _, raw := range []string{first, second} {
		chunk := &bfschemas.BifrostChatResponse{}
		chunk.ExtraFields.RawResponse = raw
		ch <- &bfschemas.BifrostStreamChunk{BifrostChatResponse: chunk}
	}
	close(ch)
	chat := &bifrostStreamIterator{ch: ch}
	for chat.Next(context.Background()) {
		_ = chat.Chunk()
	}
	assert.Equal(t, 4, chat.Usage().WebSearchRequests, "chat stream")

	older := &bifrostStreamIterator{parseUsage: parseGeminiPassthroughUsage}
	older.takePassthrough([]byte("data: " + groundedGemini("gemini-2.5-flash", `"a","b"`) + "\n\n"))
	older.takePassthrough([]byte("data: " + groundedGemini("gemini-2.5-flash", `"c"`) + "\n\n"))
	assert.Equal(t, 1, older.Usage().WebSearchRequests, "Gemini 2.5 stream is one grounded prompt")
}

// @scenario "A Gemini answer counts the search queries it lists"
func TestGemini_LargeGroundedFrameAcrossReadsStillCounts(t *testing.T) {
	text := strings.Repeat("x", 200*1024)
	frame := []byte(`data: {"modelVersion":"gemini-3-flash","candidates":[{"content":{"parts":[{"text":"` + text +
		`"}]},"groundingMetadata":{"webSearchQueries":["a","b","c"]}}]}` + "\n\n")
	parses := 0
	it := &bifrostStreamIterator{parseUsage: func(b []byte) (domain.Usage, bool) {
		parses++
		return parseGeminiPassthroughUsage(b)
	}}
	for len(frame) > 0 {
		n := min(len(frame), 4096)
		it.takePassthrough(frame[:n])
		frame = frame[n:]
	}
	assert.Equal(t, 3, it.Usage().WebSearchRequests)
	assert.Equal(t, 1, parses, "a frame is parsed once, when a read completes it")
}

// @scenario "A Gemini answer counts the search queries it lists"
func TestGemini_LastFrameWithoutBlankLineCountsAtTheEnd(t *testing.T) {
	ch := make(chan *bfschemas.BifrostStreamChunk, 2)
	for _, body := range []string{"data: " + groundedGemini("gemini-3-flash", `"a"`) + "\n\n", "data: " + groundedGemini("gemini-3-flash", `"b","c"`)} {
		ch <- &bfschemas.BifrostStreamChunk{BifrostPassthroughResponse: &bfschemas.BifrostPassthroughResponse{Body: []byte(body)}}
	}
	close(ch)
	it := &bifrostStreamIterator{ch: ch, parseUsage: parseGeminiPassthroughUsage}
	for it.Next(context.Background()) {
		_ = it.Chunk()
	}
	assert.Equal(t, 3, it.Usage().WebSearchRequests)
}

// @scenario "A Gemini answer counts the search queries it lists"
func TestGemini_PassthroughReadsEveryFrameOfOneRead(t *testing.T) {
	early := `{"candidates":[{"content":{"parts":[{"text":"o"}]}}],"usageMetadata":{"promptTokenCount":30,"candidatesTokenCount":5}}`
	read := []byte("data: " + early + "\r\n\r\ndata: " + geminiGrounded + "\r\n\r\n")

	u, ok := parseGeminiPassthroughUsage(read)

	require.True(t, ok)
	assert.Equal(t, 3, u.WebSearchRequests, "the grounded frame after another in the same read")
	assert.Equal(t, 12, u.CompletionTokens, "the last frame's usage wins")

	it := &bifrostStreamIterator{parseUsage: parseGeminiPassthroughUsage}
	it.takePassthrough(read)
	it.takePassthrough([]byte("data: " + early + "\r\n\r\n"))
	assert.Equal(t, 3, it.Usage().WebSearchRequests, "a later frame without grounding keeps the count")
}

// @scenario "A Gemini answer counts the search queries it lists"
func TestGemini_GroundedFrameWithoutUsageStillCounts(t *testing.T) {
	grounded := `{"candidates":[{"groundingMetadata":{"webSearchQueries":["a","b","c"]}}]}`
	usageOnly := `{"candidates":[{"content":{"parts":[{"text":"ok"}]}}],"usageMetadata":{"promptTokenCount":30,"candidatesTokenCount":12}}`

	u, ok := parseGeminiPassthroughUsage([]byte("data: " + grounded + "\n\ndata: " + usageOnly + "\n\n"))
	require.True(t, ok)
	assert.Equal(t, 3, u.WebSearchRequests, "one read")
	assert.Equal(t, 12, u.CompletionTokens, "one read")

	it := &bifrostStreamIterator{parseUsage: parseGeminiPassthroughUsage}
	it.takePassthrough([]byte("data: " + grounded + "\n\n"))
	it.takePassthrough([]byte("data: " + usageOnly + "\n\n"))
	assert.Equal(t, 3, it.Usage().WebSearchRequests, "two reads")
	assert.Equal(t, 12, it.Usage().CompletionTokens, "two reads")

	reversed := &bifrostStreamIterator{parseUsage: parseGeminiPassthroughUsage}
	reversed.takePassthrough([]byte("data: " + usageOnly + "\n\ndata: " + grounded + "\n\n"))
	assert.Equal(t, 3, reversed.Usage().WebSearchRequests, "usage before grounding")
	assert.Equal(t, 12, reversed.Usage().CompletionTokens, "a search-only frame keeps the tokens")

	later := &bifrostStreamIterator{parseUsage: parseGeminiPassthroughUsage}
	later.takePassthrough([]byte("data: " + `{"usageMetadata":{"promptTokenCount":30,"candidatesTokenCount":12,"totalTokenCount":50}}` + "\n\n"))
	later.takePassthrough([]byte("data: " + grounded + "\n\n"))
	assert.Equal(t, 3, later.Usage().WebSearchRequests, "search-only frame in a later read")
	assert.Equal(t, 50, later.Usage().TotalTokens, "Gemini's own total stands")
}

// @scenario "A Gemini answer counts the search queries it lists"
func TestGemini_WholeBodySayingDataIsNotReadAsFrames(t *testing.T) {
	body := `{"candidates":[{"content":{"parts":[{"text":"Here is the data: 42 and metadata: none"}]},` +
		`"groundingMetadata":{"webSearchQueries":["a"]}}],"usageMetadata":{"promptTokenCount":30,"candidatesTokenCount":12}}`

	u, ok := parseGeminiPassthroughUsage([]byte(body))

	require.True(t, ok)
	assert.Equal(t, 30, u.PromptTokens)
	assert.Equal(t, 12, u.CompletionTokens)
	assert.Equal(t, 1, u.WebSearchRequests)
}

// @scenario "A Gemini answer counts the search queries it lists"
func TestGemini_StreamedChatKeepsTheGroundingCount(t *testing.T) {
	ch := make(chan *bfschemas.BifrostStreamChunk, 3)
	first := &bfschemas.BifrostChatResponse{}
	first.ExtraFields.RawResponse = `{"candidates":[{"content":{"parts":[{"text":"o"}]}}]}`
	last := &bfschemas.BifrostChatResponse{Usage: &bfschemas.BifrostLLMUsage{PromptTokens: 30, CompletionTokens: 12, TotalTokens: 42}}
	last.ExtraFields.RawResponse = geminiGrounded
	ch <- &bfschemas.BifrostStreamChunk{BifrostChatResponse: first}
	ch <- &bfschemas.BifrostStreamChunk{BifrostChatResponse: last}
	close(ch)
	it := &bifrostStreamIterator{ch: ch}
	for it.Next(context.Background()) {
		_ = it.Chunk()
	}

	assert.Equal(t, 3, it.Usage().WebSearchRequests)
	assert.Equal(t, 12, it.Usage().CompletionTokens)
}

// @scenario "A Responses answer counts each search once"
func TestResponsesStream_FinalResponseWithoutUsageCountsItsSearches(t *testing.T) {
	search := bfschemas.ResponsesMessageTypeWebSearchCall
	final := &bfschemas.BifrostResponsesResponse{Output: []bfschemas.ResponsesMessage{{Type: &search}, {Type: &search}}}
	whole := extractResponsesUsage(final, webSearchSteps{}).WebSearchRequests

	ch := make(chan *bfschemas.BifrostStreamChunk, 1)
	ch <- &bfschemas.BifrostStreamChunk{BifrostResponsesStreamResponse: &bfschemas.BifrostResponsesStreamResponse{Response: final}}
	close(ch)
	it := &bifrostStreamIterator{ch: ch}
	for it.Next(context.Background()) {
		_ = it.Chunk()
	}

	assert.Equal(t, 2, whole)
	assert.Equal(t, whole, it.Usage().WebSearchRequests, "streamed")

	translated := &anthropicTranslatedStreamIterator{framer: newAnthropicStreamFramer("", "m")}
	translated.consume(&bfschemas.BifrostResponsesStreamResponse{Response: final})
	assert.Equal(t, whole, translated.Usage().WebSearchRequests, "translated Messages stream")
}

// @scenario "A Codex answer counts its web search calls"
func TestTranslatedStream_CountsFinishedSearchItemsWhenNothingStatesACount(t *testing.T) {
	search := bfschemas.ResponsesMessageTypeWebSearchCall
	done := func() *bfschemas.BifrostResponsesStreamResponse {
		return &bfschemas.BifrostResponsesStreamResponse{
			Type: bfschemas.ResponsesStreamResponseTypeOutputItemDone, Item: &bfschemas.ResponsesMessage{Type: &search},
		}
	}
	completed := &bfschemas.BifrostResponsesStreamResponse{Response: &bfschemas.BifrostResponsesResponse{
		Usage: &bfschemas.ResponsesResponseUsage{InputTokens: 3, OutputTokens: 2},
	}}

	codex := &anthropicTranslatedStreamIterator{framer: newAnthropicStreamFramer("", "m"), bfCtx: bfschemas.NewBifrostContext(context.Background(), time.Time{})}
	codex.consume(done())
	codex.consume(done())
	codex.consume(completed)
	assert.Equal(t, 2, codex.Usage().WebSearchRequests, "completed with an empty output")

	billed := 1
	stated := &anthropicTranslatedStreamIterator{framer: newAnthropicStreamFramer("", "m"), bfCtx: bfschemas.NewBifrostContext(context.Background(), time.Time{})}
	stated.consume(done())
	stated.consume(done())
	stated.consume(&bfschemas.BifrostResponsesStreamResponse{Response: &bfschemas.BifrostResponsesResponse{
		Usage: &bfschemas.ResponsesResponseUsage{OutputTokensDetails: &bfschemas.ResponsesResponseOutputTokens{NumSearchQueries: &billed}},
	}})
	assert.Equal(t, 1, stated.Usage().WebSearchRequests, "a stated count wins over the items")

	none := 0
	zero := &anthropicTranslatedStreamIterator{framer: newAnthropicStreamFramer("", "m"), bfCtx: bfschemas.NewBifrostContext(context.Background(), time.Time{})}
	zero.consume(done())
	zero.consume(&bfschemas.BifrostResponsesStreamResponse{Response: &bfschemas.BifrostResponsesResponse{
		Output: []bfschemas.ResponsesMessage{{Type: &search}},
	}})
	zero.consume(&bfschemas.BifrostResponsesStreamResponse{Response: &bfschemas.BifrostResponsesResponse{
		Usage: &bfschemas.ResponsesResponseUsage{OutputTokensDetails: &bfschemas.ResponsesResponseOutputTokens{NumSearchQueries: &none}},
	}})
	assert.Equal(t, 0, zero.Usage().WebSearchRequests, "a stated zero replaces the item estimate")

	three := 3
	later := &anthropicTranslatedStreamIterator{framer: newAnthropicStreamFramer("", "m"), bfCtx: bfschemas.NewBifrostContext(context.Background(), time.Time{})}
	for _, n := range []*int{&three, &none} {
		later.consume(&bfschemas.BifrostResponsesStreamResponse{Response: &bfschemas.BifrostResponsesResponse{
			Usage: &bfschemas.ResponsesResponseUsage{OutputTokensDetails: &bfschemas.ResponsesResponseOutputTokens{NumSearchQueries: n}},
		}})
	}
	assert.Equal(t, 3, later.Usage().WebSearchRequests, "a later stated zero never lowers a stated count")
}

// @scenario "A Messages answer without streaming counts the web searches the provider reports"
func TestAnthropicSearchCount_ReadsMessageStartAndNeverGoesNegative(t *testing.T) {
	start := `{"type":"message_start","message":{"usage":{"input_tokens":30,"output_tokens":1,"server_tool_use":{"web_search_requests":2}}}}`
	n, ok := statedWebSearches([]byte(start))
	assert.True(t, ok)
	assert.Equal(t, 2, n, "a count on message_start")

	body := `{"type":"message","usage":{"input_tokens":30,"output_tokens":12,"server_tool_use":{"web_search_requests":-4}}}`
	assert.Equal(t, 0, usageFromRawJSON([]byte(body), domain.RequestTypeMessages, webSearchSteps{}).WebSearchRequests, "a negative count is clamped")
}

// @scenario "A Gemini answer counts the search queries it lists"
func TestMergeStreamedUsage_KeepsTheLargestSearchCountAcrossReads(t *testing.T) {
	it := &bifrostStreamIterator{}
	it.mergePassthroughUsage(domain.Usage{WebSearchRequests: 3})
	it.mergePassthroughUsage(domain.Usage{WebSearchRequests: 1})

	assert.Equal(t, 3, it.Usage().WebSearchRequests)
}

// @scenario "A translated streamed Messages answer keeps its web search count"
func TestTranslatedStream_KeepsTheWebSearchCount(t *testing.T) {
	billed := 2
	iter := &anthropicTranslatedStreamIterator{framer: newAnthropicStreamFramer("", "m")}
	iter.consume(&bfschemas.BifrostResponsesStreamResponse{Response: &bfschemas.BifrostResponsesResponse{
		Usage: &bfschemas.ResponsesResponseUsage{
			InputTokens: 30, OutputTokens: 12,
			OutputTokensDetails: &bfschemas.ResponsesResponseOutputTokens{NumSearchQueries: &billed},
		},
	}})

	assert.Equal(t, 2, iter.Usage().WebSearchRequests)
}

// @scenario "A Codex answer counts its web search calls"
func TestCodex_CountsWebSearchCalls(t *testing.T) {
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w,
			`data: {"type":"response.output_item.done","item":{"type":"web_search_call","id":"ws_1","status":"completed"}}`+"\n\n"+
				`data: {"type":"response.output_item.done","item":{"type":"web_search_call","id":"ws_2","status":"completed"}}`+"\n\n"+
				`data: {"type":"response.output_item.done","item":{"type":"message","content":[{"type":"output_text","text":"hi"}]}}`+"\n\n"+
				`data: {"type":"response.completed","response":{"id":"resp-1","output":[],"usage":{"input_tokens":3,"output_tokens":2}}}`+"\n\n")
	}))
	defer backend.Close()
	router := codexTestRouter(backend.URL, nil)

	resp, err := router.dispatchCodex(context.Background(), codexRequest(`{"input":[]}`), "openai_codex/gpt-5.6-terra", codexCredential())
	require.NoError(t, err)
	assert.Equal(t, 2, resp.Usage.WebSearchRequests, "not streamed")

	it, err := router.dispatchCodexStream(context.Background(), codexRequest(`{"input":[]}`), "openai_codex/gpt-5.6-terra", codexCredential())
	require.NoError(t, err)
	for it.Next(context.Background()) {
		_ = it.Chunk()
	}
	assert.Equal(t, 2, it.Usage().WebSearchRequests, "streamed")
}

// @scenario "An Anthropic body the engine could not decode keeps its cache counts"
func TestUsageFromRawJSON_AnthropicBodyKeepsItsCacheCounts(t *testing.T) {
	body := `{"type":"message","usage":{"input_tokens":40,"cache_read_input_tokens":1000,
		"cache_creation_input_tokens":200,"output_tokens":7,"server_tool_use":{"web_search_requests":2}}}`

	u := usageFromRawJSON([]byte(body), domain.RequestTypeMessages, webSearchSteps{})

	assert.Equal(t, 1000, u.CacheReadTokens)
	assert.Equal(t, 200, u.CacheCreationTokens)
	assert.Equal(t, 1240, u.PromptTokens)
	assert.Equal(t, 2, u.WebSearchRequests)
	assert.Equal(t, 1247, u.TotalTokens)
}

// @scenario "A Gemini answer counts the search queries it lists"
func TestGemini_HeldFrameCountsWhenAnErrorOrACancelEndsTheStream(t *testing.T) {
	held := []byte(`data: {"modelVersion":"gemini-3-flash","candidates":[{"groundingMetadata":{"webSearchQueries":["a","b"]}}],` +
		`"usageMetadata":{"promptTokenCount":30,"candidatesTokenCount":12}}`)
	passthrough := &bfschemas.BifrostStreamChunk{BifrostPassthroughResponse: &bfschemas.BifrostPassthroughResponse{Body: held}}

	ch := make(chan *bfschemas.BifrostStreamChunk, 2)
	ch <- passthrough
	ch <- &bfschemas.BifrostStreamChunk{BifrostError: &bfschemas.BifrostError{Error: &bfschemas.ErrorField{Message: "throttled"}}}
	failed := &bifrostStreamIterator{ch: ch, parseUsage: parseGeminiPassthroughUsage}
	var sent []byte
	for failed.Next(context.Background()) {
		sent = append(sent, failed.current...)
	}
	require.Error(t, failed.Err())
	assert.Contains(t, failed.Err().Error(), "throttled", "the provider's error is kept")
	assert.Equal(t, held, sent, "nothing beyond the provider's bytes is forwarded")
	assert.Equal(t, 2, failed.Usage().WebSearchRequests, "provider error")
	assert.Equal(t, 30, failed.Usage().PromptTokens, "provider error")

	ctx, cancel := context.WithCancel(context.Background())
	open := make(chan *bfschemas.BifrostStreamChunk, 1)
	open <- passthrough
	cancelled := &bifrostStreamIterator{ch: open, parseUsage: parseGeminiPassthroughUsage}
	require.True(t, cancelled.Next(ctx))
	cancel()
	assert.False(t, cancelled.Next(ctx))
	require.ErrorIs(t, cancelled.Err(), context.Canceled, "the cancel is kept")
	assert.Equal(t, 2, cancelled.Usage().WebSearchRequests, "cancel")
	assert.Equal(t, 12, cancelled.Usage().CompletionTokens, "cancel")
}

const (
	claudeWebSearchUsage = `"input_tokens":120,"output_tokens":30,"server_tool_use":{"web_search_requests":3}`
	claudeWebSearchWhole = `{"id":"msg_1","type":"message","role":"assistant","model":"claude-opus-5-5","content":[{"type":"text","text":"ok"}],"stop_reason":"end_turn","stop_sequence":null,"usage":{` + claudeWebSearchUsage + `}}`
)

func claudeWebSearchStream() string {
	return namedSSE(
		`{"type":"message_start","message":{"id":"msg_1","type":"message","role":"assistant","model":"claude-opus-5-5","content":[],"stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":120,"output_tokens":1}}}`,
		`{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}`,
		`{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}`,
		`{"type":"content_block_stop","index":0}`,
		`{"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{`+claudeWebSearchUsage+`}}`,
		`{"type":"message_stop"}`)
}

func anthropicWebSearchServer(t *testing.T) *httptest.Server {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		if gjson.GetBytes(body, "stream").Bool() {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = io.WriteString(w, claudeWebSearchStream())
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, claudeWebSearchWhole)
	}))
	t.Cleanup(server.Close)
	return server
}

func anthropicMessagesUsage(t *testing.T, extra, stream string) domain.Usage {
	t.Helper()
	const model = "claude-opus-5-5"
	upstream := anthropicWebSearchServer(t)
	cred := answerLane{cred: domain.Credential{ProviderID: domain.ProviderAnthropic, APIKey: "k"}}.at(upstream.URL)
	req := &domain.Request{
		Type: domain.RequestTypeMessages, Model: model,
		Body:     []byte(`{"model":"` + model + `","stream":` + stream + `,` + extra + `}`),
		Resolved: &domain.ResolvedModel{ProviderID: domain.ProviderAnthropic, ModelID: model},
	}
	router := newLocalRouter(t)
	if stream == "true" {
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		it, err := router.DispatchStream(ctx, req, cred)
		require.NoError(t, err)
		t.Cleanup(func() { _ = it.Close() })
		for it.Next(ctx) {
			continue
		}
		require.NoError(t, it.Err())
		return it.Usage()
	}
	resp, err := router.Dispatch(context.Background(), req, cred)
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, resp.StatusCode)
	return resp.Usage
}

func assertWebSearchUsage(t *testing.T, got domain.Usage) {
	t.Helper()
	assert.Equal(t, 3, got.WebSearchRequests, "the provider reported three searches, which price per query and debit budgets")
	assert.Equal(t, 120, got.PromptTokens)
	assert.Equal(t, 30, got.CompletionTokens)
}

// @scenario "A non-streamed /v1/messages answer records the provider's web searches"
func TestMessagesUsage_NonStreamedWebSearchRequestsMatchTheStream(t *testing.T) {
	const asked = `"max_tokens":64,"messages":[{"role":"user","content":"search the web"}]`
	fields := map[string]string{
		"without effort": asked,
		"with effort":    asked + `,"thinking":{"type":"adaptive"},"output_config":{"effort":"high"}`,
	}
	streamed := anthropicMessagesUsage(t, asked, "true")
	assertWebSearchUsage(t, streamed)

	for name, extra := range fields {
		t.Run(name, func(t *testing.T) {
			whole := anthropicMessagesUsage(t, extra, "false")
			assertWebSearchUsage(t, whole)
			assert.Equal(t, streamed.WebSearchRequests, whole.WebSearchRequests,
				"streamed and non-streamed calls with the same usage get the same cost")
		})
	}
}
