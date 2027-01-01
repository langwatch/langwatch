package providers

import (
	"context"
	"errors"
	"net/http"

	bfschemas "github.com/maximhq/bifrost/core/schemas"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// messagesCall is one /v1/messages call on its way to another provider.
type messagesCall struct {
	bfCtx *bfschemas.BifrostContext
	bfReq *bfschemas.BifrostResponsesRequest
	req   *domain.Request
	model string
	cred  domain.Credential
}

// mistralChat is the call as the chat completion Mistral reads. The conversion
// to chat leaves the stop sequences among the extra parameters, which only a
// base URL gets. A Cerebras call keeps them there, as Bifrost sends it.
func (c messagesCall) mistralChat(chat *bfschemas.BifrostChatRequest) mistralChat {
	if chat.Params != nil && c.cred.ProviderID == domain.ProviderMistral && credBaseURL(c.cred) == "" {
		if stop, ok := chat.Params.ExtraParams["stop"].([]string); ok {
			chat.Params.Stop = stop
		}
	}
	return mistralChat{bfCtx: c.bfCtx, bfReq: chat, cred: c.cred, asked: c.req.Body}
}

// dispatchMistralMessagesStream reads a Mistral or Cerebras stream for
// /v1/messages as chat and /v1/responses do (#10985, #11194). The chat chunks
// become Responses events the way /v1/responses makes them, then Anthropic's.
func (r *BifrostRouter) dispatchMistralMessagesStream(ctx context.Context, call messagesCall) (domain.StreamIterator, error) {
	chat, err := chatFromResponses(ctx, call.bfReq)
	if err != nil {
		return nil, refusedBeforeDial(refusalText(err))
	}
	laneCtx, cancel := context.WithCancel(ctx)
	ch, stop, err := r.openMistralMessagesChat(laneCtx, call.mistralChat(chat))
	if err != nil {
		cancel()
		return nil, anthropicStreamOpenError(err)
	}
	out := make(chan *bfschemas.BifrostStreamChunk, bfschemas.DefaultStreamBufferSize)
	go pumpResponsesChunks(laneCtx, newTranslatedResponsesIterator(ch, call.model), out)
	return &anthropicTranslatedStreamIterator{
		ch:     out,
		cancel: func() { stop(); cancel() },
		bfCtx:  call.bfCtx,
		framer: newAnthropicStreamFramer("", modelForClient(call.req, call.model)),
		logger: r.logger,
	}, nil
}

// openMistralMessagesChat opens the chat stream: through the Mistral or the
// finish_reason lane, or through Bifrost for a credential bound to a private
// endpoint, whose address Bifrost pins.
func (r *BifrostRouter) openMistralMessagesChat(ctx context.Context, c mistralChat) (chan *bfschemas.BifrostStreamChunk, context.CancelFunc, error) {
	if usesMistralStreamLane(c.cred, c.bfReq.Provider) {
		return r.startMistralChat(ctx, mistralStreamCall{bfCtx: c.bfCtx, bfReq: c.bfReq, cred: c.cred, asked: c.asked})
	}
	if err := c.settleStream(ctx); err != nil {
		return nil, nil, err
	}
	if usesFinishReasonStreamLane(c.bfCtx, c.cred, c.bfReq) {
		return r.startFinishReasonStream(ctx, finishReasonCall{bfCtx: c.bfCtx, cred: c.cred, bfReq: c.bfReq})
	}
	ch, berr := r.bf.ChatCompletionStreamRequest(c.bfCtx, c.bfReq)
	if cutRead(berr) {
		return nil, nil, emptyMessagesStream(nil)
	}
	if berr != nil {
		return nil, nil, errFromBifrost(ctx, berr, bifrostResponseHeaders(c.bfCtx))
	}
	if err := emptyMessagesStream(ch); err != nil {
		return nil, nil, err
	}
	return ch, func() {}, nil
}

// pumpResponsesChunks hands a converted Responses stream to the Messages
// framer. An error that ends the stream arrives as an error chunk; a caller
// who went away gets nothing more.
func pumpResponsesChunks(ctx context.Context, events *translatedResponsesIterator, out chan<- *bfschemas.BifrostStreamChunk) {
	defer close(out)
	send := func(chunk *bfschemas.BifrostStreamChunk) bool {
		select {
		case out <- chunk:
			return true
		case <-ctx.Done():
			return false
		}
	}
	for chunk := events.nextChunk(ctx); chunk != nil; chunk = events.nextChunk(ctx) {
		if !send(chunk) {
			return
		}
	}
	if err := events.Err(); err != nil && ctx.Err() == nil {
		send(&bfschemas.BifrostStreamChunk{BifrostError: streamEndError(err)})
	}
}

// streamEndError carries an error that ended a converted stream, with its
// status when the provider gave one.
func streamEndError(err error) *bfschemas.BifrostError {
	berr := &bfschemas.BifrostError{Error: &bfschemas.ErrorField{Message: refusalText(err)}}
	var upstream *domain.UpstreamError
	if errors.As(err, &upstream) && upstream.StatusCode > 0 {
		berr.Error.Message = upstream.Message
		berr.StatusCode = bfschemas.Ptr(upstream.StatusCode)
	}
	return berr
}

// anthropicStreamOpenError words a failure to open a Mistral stream for
// /v1/messages in Anthropic's envelope. A caller who went away keeps its own
// code, so it never counts against the credential.
func anthropicStreamOpenError(err error) error {
	if herr.IsCode(err, domain.ErrRequestAbandoned) {
		return err
	}
	if herr.IsCode(err, domain.ErrBadRequest) || herr.IsCode(err, domain.ErrUnsupportedParameter) {
		return refusedBeforeDial(refusalText(err))
	}
	if shaped, ok := anthropicErrorFromCodex(err).(*domain.UpstreamError); ok {
		return shaped
	}
	return anthropicUpstreamError(http.StatusBadGateway, refusalText(err))
}
