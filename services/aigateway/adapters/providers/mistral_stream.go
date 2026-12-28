package providers

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"strings"
	"sync/atomic"
	"time"

	"github.com/bytedance/sonic"
	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/tidwall/gjson"
	"github.com/tidwall/sjson"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Mistral's reasoning models stream delta.content as a list of thinking and
// text parts before it turns to plain strings. Bifrost types that
// field as a string and drops every such chunk, the first words of the reply
// with it (#10880). This lane reads Mistral's stream itself, folds the lists
// into content and reasoning, and hands Bifrost-shaped chunks to the iterator.

// usesMistralStreamLane reports whether a Mistral stream goes through this
// lane: the stock provider, or a saved base URL (Bifrost's vLLM provider).
// A private-endpoint binding pins its own provider key and stays on Bifrost.
func usesMistralStreamLane(cred domain.Credential, provider bfschemas.ModelProvider) bool {
	return cred.ProviderID == domain.ProviderMistral && (provider == bfschemas.Mistral || provider == bfschemas.VLLM)
}

// mistralStreamCall is one chat stream for the Mistral lane: the request as
// Bifrost built it, its context, the credential and the policy drop list.
type mistralStreamCall struct {
	bfCtx   *bfschemas.BifrostContext
	bfReq   *bfschemas.BifrostChatRequest
	cred    domain.Credential
	dropped []string
	// inbound is the caller's chat body, nil for a converted request.
	inbound []byte
	// asked is the caller's body in its own API.
	asked []byte
}

// dispatchMistralChatStream sends the request Bifrost would have built to
// Mistral and streams the answer back through bifrostStreamIterator, so role
// repair, usage and the params_dropped signal stay as for every other chat.
func (r *BifrostRouter) dispatchMistralChatStream(ctx context.Context, call mistralStreamCall) (domain.StreamIterator, error) {
	ch, cancel, err := r.startMistralChat(ctx, call)
	if err != nil {
		return nil, err
	}
	return &bifrostStreamIterator{ch: ch, paramsDropped: call.dropped, cancel: cancel}, nil
}

// startMistralChat opens the stream and returns its chunks with the function
// that ends it. /v1/responses reads the same chunks.
func (r *BifrostRouter) startMistralChat(ctx context.Context, call mistralStreamCall) (chan *bfschemas.BifrostStreamChunk, context.CancelFunc, error) {
	laneCtx, cancel := context.WithCancel(ctx)
	req, err := r.mistralStreamRequest(laneCtx, call)
	if err != nil {
		cancel()
		return nil, nil, err
	}
	return r.pumpChatStream(ctx, laneStream{req: req, provider: bfschemas.Mistral, model: call.bfReq.Model, laneCtx: laneCtx, cancel: cancel})
}

// laneStream is one chat stream the gateway reads itself: the request, built
// on laneCtx, and the function that ends that context.
type laneStream struct {
	req      *http.Request
	provider bfschemas.ModelProvider
	model    string
	laneCtx  context.Context
	cancel   context.CancelFunc
	// afterFinish: see mistralPump.
	afterFinish time.Duration
}

// pumpChatStream opens the stream and hands its chunks to the iterator until
// its end, the provider's [DONE] or the caller going away.
func (r *BifrostRouter) pumpChatStream(ctx context.Context, s laneStream) (chan *bfschemas.BifrostStreamChunk, context.CancelFunc, error) {
	body, err := r.openMistralStream(ctx, s.req, s.provider)
	if err != nil {
		s.cancel()
		return nil, nil, err
	}
	ch := make(chan *bfschemas.BifrostStreamChunk, bfschemas.DefaultStreamBufferSize)
	pump := &mistralPump{ctx: s.laneCtx, ch: ch, model: s.model, provider: s.provider, started: time.Now(), afterFinish: s.afterFinish}
	go pump.run(body)
	return ch, s.cancel, nil
}

// openMistralStream sends the request and returns the event-stream body,
// wrapped so a silence longer than the idle limit ends it. Anything else
// the provider answers comes back as an error, as Bifrost's handler reports it.
func (r *BifrostRouter) openMistralStream(ctx context.Context, req *http.Request, provider bfschemas.ModelProvider) (io.ReadCloser, error) {
	resp, err := r.mistralClient.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil, herr.New(ctx, domain.ErrRequestAbandoned, herr.M{
				"message": "the caller went away before the provider answered",
			})
		}
		return nil, herr.New(ctx, domain.ErrProviderConnectionFailed, herr.M{
			"message": "the gateway could not connect to the provider",
			"reason":  fmt.Sprintf("%s stream dispatch: %v", provider, err),
			"fault":   "provider",
		})
	}
	resp.Body = newIdleLimitedBody(resp.Body, r.mistralIdleTimeout)
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, mistralUpstreamError(resp, provider)
	}
	if mediaType, _, err := mime.ParseMediaType(resp.Header.Get("Content-Type")); err != nil || mediaType != "text/event-stream" {
		_ = resp.Body.Close()
		return nil, herr.New(ctx, domain.ErrProviderError, herr.M{
			"message":  string(provider) + " answered a stream request without an event stream",
			"provider": string(provider),
			"fault":    "provider",
		})
	}
	return resp.Body, nil
}

// idleLimitedBody closes the body when a read waits longer than the idle
// limit, the gap Bifrost bounds with StreamIdleTimeoutInSeconds. The clock
// runs only during a read, so a slow caller never counts as Mistral's silence.
type idleLimitedBody struct {
	io.ReadCloser
	limit    time.Duration
	timer    *time.Timer
	timedOut atomic.Bool
}

var errMistralStreamIdle = errors.New("the provider sent no data within the stream idle limit")

func newIdleLimitedBody(body io.ReadCloser, limit time.Duration) *idleLimitedBody {
	b := &idleLimitedBody{ReadCloser: body, limit: limit}
	b.timer = time.AfterFunc(limit, func() {
		b.timedOut.Store(true)
		_ = body.Close()
	})
	b.timer.Stop()
	return b
}

func (b *idleLimitedBody) Read(p []byte) (int, error) {
	b.timer.Reset(b.limit)
	n, err := b.ReadCloser.Read(p)
	b.timer.Stop()
	if b.timedOut.Load() {
		return n, errMistralStreamIdle
	}
	return n, err
}

func (b *idleLimitedBody) Close() error {
	b.timer.Stop()
	return b.ReadCloser.Close()
}

// mistralUpstreamError keeps the provider's status, body, message and retry
// headers, as errFromBifrost does on the Bifrost path (bifrost_error.go).
func mistralUpstreamError(resp *http.Response, provider bfschemas.ModelProvider) *domain.UpstreamError {
	defer func() { _ = resp.Body.Close() }()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	headers := make(map[string]string, len(resp.Header))
	for name := range resp.Header {
		headers[name] = resp.Header.Get(name)
	}
	message := mistralErrorField(raw, "error.message", "message", "detail")
	if message == "" {
		message = fmt.Sprintf("%s HTTP %d", provider, resp.StatusCode)
	}
	return &domain.UpstreamError{
		StatusCode: resp.StatusCode,
		Body:       raw,
		Message:    message,
		Provider:   string(provider),
		ErrorType:  mistralErrorField(raw, "error.type", "type"),
		ErrorCode:  mistralErrorField(raw, "error.code", "code"),
		Headers:    forwardableUpstreamHeaders(headers),
	}
}

// mistralErrorField returns the first non-empty string at the given paths.
func mistralErrorField(raw []byte, paths ...string) string {
	for _, path := range paths {
		if v := gjson.GetBytes(raw, path); v.Type == gjson.String && v.String() != "" {
			return v.String()
		}
	}
	return ""
}

// newMistralStreamClient is the hosted client without an overall deadline:
// a reasoning stream may run longer than one. Only the response head is
// bounded; the request context cancels the rest. The debug outbound proxy
// applies here as it does to Bifrost's providers.
func newMistralStreamClient(policy customerEndpointPolicy) *http.Client {
	client := newHostedProviderClient(policy)
	client.Timeout = 0
	if transport, ok := client.Transport.(*http.Transport); ok {
		transport.ResponseHeaderTimeout = ProviderRequestTimeoutSeconds * time.Second
		transport.TLSHandshakeTimeout = mistralTLSHandshakeTimeout
		if proxy, err := url.Parse(outboundDebugProxy()); err == nil && proxy.Host != "" {
			transport.Proxy = http.ProxyURL(proxy)
		}
	}
	return client
}

// mistralTLSHandshakeTimeout bounds a host that accepts the connection but
// never completes TLS, as the a2a proxy bounds its upstreams.
const mistralTLSHandshakeTimeout = 10 * time.Second

// mistralStreamRequest builds the outbound request with the body a whole call
// sends, so parameters and messages are handled alike.
func (r *BifrostRouter) mistralStreamRequest(ctx context.Context, call mistralStreamCall) (*http.Request, error) {
	chat := mistralChat{bfCtx: call.bfCtx, bfReq: call.bfReq, cred: call.cred, stream: true, inbound: call.inbound, asked: call.asked}
	body, _, err := chat.body(ctx)
	if err != nil {
		return nil, err
	}
	base := mistralEUBaseURL
	if own := credBaseURL(call.cred); own != "" {
		base = normalizeOpenAICompatBaseURL(own)
	} else if r.mistralBaseURL != "" {
		base = r.mistralBaseURL
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, base+"/v1/chat/completions", bytes.NewReader(body))
	if err != nil {
		return nil, herr.New(ctx, domain.ErrProviderConnectionFailed, herr.M{
			"message": "the gateway could not build a request to the provider's address",
			"reason":  err.Error(),
		})
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "text/event-stream")
	if call.cred.APIKey != "" {
		req.Header.Set("Authorization", "Bearer "+call.cred.APIKey)
	}
	return req, nil
}

// run sends one chunk per SSE data line until [DONE], the end of the body,
// an error, or the caller going away.
func (p *mistralPump) run(body io.ReadCloser) {
	defer close(p.ch)
	defer func() { _ = body.Close() }()
	scanner := bufio.NewScanner(body)
	scanner.Buffer(make([]byte, 0, 64*1024), 8<<20)
	for scanner.Scan() {
		chunk, done := mistralChunkFromLine(scanner.Text())
		if chunk != nil {
			p.settle(chunk, body)
		}
		if chunk != nil && !p.emit(chunk) {
			return
		}
		if done {
			return
		}
	}
	if err := scanner.Err(); err != nil && p.ctx.Err() == nil && !p.finished {
		p.emit(mistralStreamError(fmt.Sprintf("%s stream read: %v", p.provider, err)))
	}
}

// settle applies the finish_reason lane's rules to one chunk. Once the answer
// has finished, the stream waits only briefly for its usage, and a break
// then ends it normally. A usage-only chunk gets one empty choice, as
// Bifrost's own last chunk has, so clients that read choices[0] keep working.
func (p *mistralPump) settle(chunk *bfschemas.BifrostStreamChunk, body io.ReadCloser) {
	resp := chunk.BifrostChatResponse
	if p.afterFinish == 0 || resp == nil {
		return
	}
	if len(resp.Choices) == 0 && resp.Usage != nil {
		resp.Choices = []bfschemas.BifrostResponseChoice{{ChatStreamResponseChoice: &bfschemas.ChatStreamResponseChoice{Delta: &bfschemas.ChatStreamResponseChoiceDelta{}}}}
	}
	if !p.finished && chatFinished(resp) {
		p.finished = true
		if idle, ok := body.(*idleLimitedBody); ok {
			idle.limit = p.afterFinish
		}
	}
}

// chatFinished reports whether a chat chunk carries a finish_reason.
func chatFinished(resp *bfschemas.BifrostChatResponse) bool {
	for _, choice := range resp.Choices {
		if choice.FinishReason != nil && *choice.FinishReason != "" {
			return true
		}
	}
	return false
}

// mistralPump stamps each chunk the way Bifrost's handler does and hands it
// to the iterator, giving up when the caller has gone.
type mistralPump struct {
	ctx      context.Context
	ch       chan<- *bfschemas.BifrostStreamChunk
	model    string
	provider bfschemas.ModelProvider
	started  time.Time
	index    int
	// afterFinish is how long the finish_reason lane waits for the usage once
	// the answer has finished; zero keeps the Mistral lane's reading.
	afterFinish time.Duration
	finished    bool
}

func (p *mistralPump) emit(chunk *bfschemas.BifrostStreamChunk) bool {
	if chunk.BifrostError != nil {
		chunk.BifrostError.ExtraFields.RoutingInfo.Provider = p.provider
	}
	if resp := chunk.BifrostChatResponse; resp != nil {
		resp.ExtraFields = bfschemas.BifrostResponseExtraFields{
			RequestType: bfschemas.ChatCompletionStreamRequest,
			ChunkIndex:  p.index,
			Latency:     time.Since(p.started).Milliseconds(),
		}
		stamped := bfschemas.BifrostResponse{ChatResponse: resp}
		stamped.PopulateRoutingInfo(bfschemas.RoutingInfo{Provider: p.provider, Model: p.model})
		p.index++
	}
	select {
	case p.ch <- chunk:
		return true
	case <-p.ctx.Done():
		return false
	}
}

// mistralChunkFromLine reads one SSE line. done ends the stream: [DONE], an
// in-band error object (sent as an error, as Bifrost's handler does) or an
// unreadable chunk.
func mistralChunkFromLine(line string) (chunk *bfschemas.BifrostStreamChunk, done bool) {
	payload, ok := strings.CutPrefix(line, "data:")
	payload = strings.TrimSpace(payload)
	switch {
	case !ok || payload == "":
		return nil, false
	case payload == "[DONE]":
		return nil, true
	}
	if errField := gjson.Get(payload, "error"); errField.Exists() {
		return mistralInBandError(errField), true
	}
	var resp bfschemas.BifrostChatResponse
	if err := sonic.UnmarshalString(foldMistralContentParts(payload), &resp); err != nil {
		return mistralStreamError(fmt.Sprintf("unreadable provider stream chunk: %v", err)), true
	}
	return &bfschemas.BifrostStreamChunk{BifrostChatResponse: &resp}, false
}

// mistralInBandError keeps the message, type and code of an error object
// Mistral sent inside the stream.
func mistralInBandError(errField gjson.Result) *bfschemas.BifrostStreamChunk {
	if errField.Type == gjson.String {
		return mistralStreamError(errField.String())
	}
	chunk := mistralStreamError(errField.Get("message").String())
	if v := errField.Get("type").String(); v != "" {
		chunk.BifrostError.Error.Type = bfschemas.Ptr(v)
	}
	if v := errField.Get("code").String(); v != "" {
		chunk.BifrostError.Error.Code = bfschemas.Ptr(v)
	}
	return chunk
}

func mistralStreamError(message string) *bfschemas.BifrostStreamChunk {
	return &bfschemas.BifrostStreamChunk{BifrostError: &bfschemas.BifrostError{
		Error:       &bfschemas.ErrorField{Message: message},
		ExtraFields: bfschemas.BifrostErrorExtraFields{RoutingInfo: bfschemas.RoutingInfo{Provider: bfschemas.Mistral}},
	}}
}

// foldMistralContentParts rewrites every list-valued delta.content in one
// chunk into a content string and, when there is thinking, a reasoning
// string. A chunk whose content is already a string is returned unchanged.
func foldMistralContentParts(payload string) string {
	for i := range gjson.Get(payload, "choices").Array() {
		payload = foldMistralParts(payload, fmt.Sprintf("choices.%d.delta.", i))
	}
	return payload
}

// foldMistralParts folds the content list of the message found at the prefix.
func foldMistralParts(payload, prefix string) string {
	parts := gjson.Get(payload, prefix+"content")
	if !parts.IsArray() {
		return payload
	}
	text, thinking := splitMistralParts(parts)
	payload, _ = sjson.Set(payload, prefix+"content", text)
	if thinking != "" {
		payload, _ = sjson.Set(payload, prefix+"reasoning", thinking)
	}
	return payload
}

// splitMistralParts joins the text parts and the thinking parts of one list.
// A thinking part holds its steps as a list of text parts or, rarely, a string.
func splitMistralParts(parts gjson.Result) (text, thinking string) {
	var textB, thinkB strings.Builder
	for _, part := range parts.Array() {
		switch part.Get("type").String() {
		case "text":
			textB.WriteString(part.Get("text").String())
		case "thinking":
			thinkB.WriteString(joinThinking(part.Get("thinking")))
		}
	}
	return textB.String(), thinkB.String()
}

func joinThinking(steps gjson.Result) string {
	if steps.Type == gjson.String {
		return steps.String()
	}
	var b strings.Builder
	for _, step := range steps.Array() {
		b.WriteString(step.Get("text").String())
	}
	return b.String()
}
