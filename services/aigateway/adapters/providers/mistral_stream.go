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
	bfopenai "github.com/maximhq/bifrost/core/providers/openai"
	bfutils "github.com/maximhq/bifrost/core/providers/utils"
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
	body, err := r.openMistralStream(ctx, req)
	if err != nil {
		cancel()
		return nil, nil, err
	}
	ch := make(chan *bfschemas.BifrostStreamChunk, bfschemas.DefaultStreamBufferSize)
	pump := &mistralPump{ctx: laneCtx, ch: ch, model: call.bfReq.Model, started: time.Now()}
	go pump.run(body)
	return ch, cancel, nil
}

// openMistralStream sends the request and returns the event-stream body,
// wrapped so a silence longer than the idle limit ends it. Anything else
// Mistral answers comes back as an error, as Bifrost's handler reports it.
func (r *BifrostRouter) openMistralStream(ctx context.Context, req *http.Request) (io.ReadCloser, error) {
	resp, err := r.mistralClient.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil, herr.New(ctx, domain.ErrRequestAbandoned, herr.M{
				"message": "the caller went away before the provider answered",
			})
		}
		return nil, herr.New(ctx, domain.ErrProviderConnectionFailed, herr.M{
			"message": "the gateway could not connect to the provider",
			"reason":  fmt.Sprintf("mistral stream dispatch: %v", err),
			"fault":   "provider",
		})
	}
	resp.Body = newIdleLimitedBody(resp.Body, r.mistralIdleTimeout)
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, mistralUpstreamError(resp)
	}
	if mediaType, _, err := mime.ParseMediaType(resp.Header.Get("Content-Type")); err != nil || mediaType != "text/event-stream" {
		_ = resp.Body.Close()
		return nil, herr.New(ctx, domain.ErrProviderError, herr.M{
			"message":  "mistral answered a stream request without an event stream",
			"provider": string(bfschemas.Mistral),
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

var errMistralStreamIdle = errors.New("mistral sent no data within the stream idle limit")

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

// mistralUpstreamError keeps Mistral's status, body, message and retry
// headers, as errFromBifrost does on the Bifrost path (bifrost_error.go).
func mistralUpstreamError(resp *http.Response) *domain.UpstreamError {
	defer func() { _ = resp.Body.Close() }()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	headers := make(map[string]string, len(resp.Header))
	for name := range resp.Header {
		headers[name] = resp.Header.Get(name)
	}
	message := mistralErrorField(raw, "error.message", "message", "detail")
	if message == "" {
		message = fmt.Sprintf("mistral HTTP %d", resp.StatusCode)
	}
	return &domain.UpstreamError{
		StatusCode: resp.StatusCode,
		Body:       raw,
		Message:    message,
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

// mistralStreamRequest builds the outbound request from Bifrost's own OpenAI
// conversion, so parameter handling matches the non-streaming call.
func (r *BifrostRouter) mistralStreamRequest(ctx context.Context, call mistralStreamCall) (*http.Request, error) {
	body, err := mistralStreamBody(ctx, call)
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

// mistralStreamBody is a raw-forwarded chat (a saved base URL, Bifrost's vLLM
// route) as the caller sent it, and anything else through Bifrost's OpenAI
// conversion, with the extra parameters Bifrost's vLLM route passed through.
func mistralStreamBody(ctx context.Context, call mistralStreamCall) ([]byte, error) {
	if raw, ok := bfutils.CheckAndGetRawRequestBody(call.bfCtx, call.bfReq); ok {
		return raw, nil
	}
	wire := bfopenai.ToOpenAIChatRequest(call.bfCtx, call.bfReq)
	if wire == nil {
		return nil, herr.New(ctx, domain.ErrBadRequest, herr.M{"reason": "chat request could not be converted for mistral"})
	}
	wire.Stream = bfschemas.Ptr(true)
	wire.StreamOptions = &bfschemas.ChatStreamOptions{IncludeUsage: bfschemas.Ptr(true)}
	body, err := sonic.Marshal(wire)
	if extra := wire.GetExtraParams(); err == nil && len(extra) > 0 && call.bfReq.Provider == bfschemas.VLLM {
		body, err = bfutils.MergeExtraParamsIntoJSON(body, extra)
	}
	if err != nil {
		return nil, herr.New(ctx, domain.ErrBadRequest, herr.M{"reason": err.Error()})
	}
	return body, nil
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
		if chunk != nil && !p.emit(chunk) {
			return
		}
		if done {
			return
		}
	}
	if err := scanner.Err(); err != nil && p.ctx.Err() == nil {
		p.emit(mistralStreamError(fmt.Sprintf("mistral stream read: %v", err)))
	}
}

// mistralPump stamps each chunk the way Bifrost's handler does and hands it
// to the iterator, giving up when the caller has gone.
type mistralPump struct {
	ctx     context.Context
	ch      chan<- *bfschemas.BifrostStreamChunk
	model   string
	started time.Time
	index   int
}

func (p *mistralPump) emit(chunk *bfschemas.BifrostStreamChunk) bool {
	if resp := chunk.BifrostChatResponse; resp != nil {
		resp.ExtraFields = bfschemas.BifrostResponseExtraFields{
			RequestType: bfschemas.ChatCompletionStreamRequest,
			ChunkIndex:  p.index,
			Latency:     time.Since(p.started).Milliseconds(),
		}
		stamped := bfschemas.BifrostResponse{ChatResponse: resp}
		stamped.PopulateRoutingInfo(bfschemas.RoutingInfo{Provider: bfschemas.Mistral, Model: p.model})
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
		return mistralStreamError(fmt.Sprintf("unreadable mistral stream chunk: %v", err)), true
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
	for i, choice := range gjson.Get(payload, "choices").Array() {
		parts := choice.Get("delta.content")
		if !parts.IsArray() {
			continue
		}
		text, thinking := splitMistralParts(parts)
		prefix := fmt.Sprintf("choices.%d.delta.", i)
		payload, _ = sjson.Set(payload, prefix+"content", text)
		if thinking != "" {
			payload, _ = sjson.Set(payload, prefix+"reasoning", thinking)
		}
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
