package providers

import (
	"context"
	"net/http"

	"github.com/aws/aws-sdk-go-v2/service/bedrockruntime"
	brtypes "github.com/aws/aws-sdk-go-v2/service/bedrockruntime/types"
	bfschemas "github.com/maximhq/bifrost/core/schemas"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// converseResponses is one /v1/responses call sent through the pinned AWS
// client: a credential with a private endpoint, or an OpenAI model on Bedrock,
// on the same terms as chat (see bedrockConverseEndpoint).
type converseResponses struct {
	call     translatedResponses
	bfReq    *bfschemas.BifrostResponsesRequest
	endpoint bedrockEndpoint
}

func (c converseResponses) input(ctx context.Context) (*bedrockruntime.ConverseInput, error) {
	chat, err := chatFromResponses(ctx, c.bfReq)
	if err != nil {
		return nil, err
	}
	return converseInputFromChat(ctx, chat, c.call.cred)
}

func dispatchResponsesConverse(ctx context.Context, c converseResponses) (*domain.Response, error) {
	input, err := c.input(ctx)
	if err != nil {
		return nil, err
	}
	client, err := newBedrockRuntimeClient(ctx, c.call.cred, c.endpoint)
	if err != nil {
		return nil, err
	}
	out, err := client.Converse(ctx, input)
	if err != nil {
		return nil, wrapBedrockError(ctx, err)
	}
	resp := responsesFromChat(converseOutputToBifrost(out, c.call.model))
	// Bedrock's own word: chat has none for a blocked or unreadable answer.
	resp.StopReason, resp.Status, resp.IncompleteDetails = converseStop(resp.StopReason, out.StopReason), nil, nil
	settleResponse(resp)
	return &domain.Response{
		Body:       publicWireBody(resp),
		StatusCode: http.StatusOK,
		Usage:      bedrockUsage(out.Usage),
	}, nil
}

// converseStop is Bedrock's stop reason when it left the answer unfinished, and
// chat's word for it otherwise.
func converseStop(chat *string, own brtypes.StopReason) *string {
	if _, unfinished := answerEndings[string(own)]; unfinished {
		return bfschemas.Ptr(string(own))
	}
	return chat
}

func dispatchResponsesConverseStream(ctx context.Context, c converseResponses) (domain.StreamIterator, error) {
	input, err := c.input(ctx)
	if err != nil {
		return nil, err
	}
	client, err := newBedrockRuntimeClient(ctx, c.call.cred, c.endpoint)
	if err != nil {
		return nil, err
	}
	streamCtx, cancel := context.WithCancel(ctx)
	out, err := client.ConverseStream(streamCtx, converseStreamInput(input))
	if err != nil {
		cancel()
		return nil, wrapBedrockError(ctx, err)
	}
	ch := make(chan *bfschemas.BifrostStreamChunk, 8)
	go newConverseEvents(out.GetStream(), c.call.model).pump(streamCtx, ch)
	it := newTranslatedResponsesIterator(ch, c.call.model)
	it.cancel = cancel
	return it, nil
}
