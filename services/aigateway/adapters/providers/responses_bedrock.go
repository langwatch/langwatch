package providers

import (
	"context"
	"fmt"
	"net/http"

	"github.com/aws/aws-sdk-go-v2/service/bedrockruntime"
	bfschemas "github.com/maximhq/bifrost/core/schemas"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// converseResponses is one /v1/responses call sent through the pinned AWS
// client: a credential with a private endpoint, or an OpenAI model on Bedrock,
// on the same terms as chat (see bedrockConverseEndpoint).
type converseResponses struct {
	call     translatedResponses
	bfReq    *bfschemas.BifrostResponsesRequest
	endpoint string
}

func (c converseResponses) input(ctx context.Context) (*bedrockruntime.ConverseInput, error) {
	chat := c.bfReq.ToChatRequest()
	if chat == nil {
		return nil, classifyRequestBuildError(ctx, fmt.Errorf("responses body could not be converted for Bedrock"))
	}
	return converseInputFromChat(ctx, chat, c.call.model, c.call.cred)
}

func dispatchResponsesConverse(ctx context.Context, c converseResponses) (*domain.Response, error) {
	input, err := c.input(ctx)
	if err != nil {
		return nil, err
	}
	out, err := newBedrockRuntimeClient(c.call.cred, c.endpoint).Converse(ctx, input)
	if err != nil {
		return nil, wrapBedrockError(ctx, err)
	}
	return &domain.Response{
		Body:       publicWireBody(converseOutputToBifrost(out, c.call.model).ToBifrostResponsesResponse()),
		StatusCode: http.StatusOK,
		Usage:      bedrockUsage(out.Usage),
	}, nil
}

func dispatchResponsesConverseStream(ctx context.Context, c converseResponses) (domain.StreamIterator, error) {
	input, err := c.input(ctx)
	if err != nil {
		return nil, err
	}
	out, err := newBedrockRuntimeClient(c.call.cred, c.endpoint).ConverseStream(ctx, converseStreamInput(input))
	if err != nil {
		return nil, wrapBedrockError(ctx, err)
	}
	ch := make(chan *bfschemas.BifrostStreamChunk, 8)
	go pumpBedrockChunksAsResponsesEvents(ctx, &bedrockStreamIterator{ctx: ctx, stream: out.GetStream(), model: c.call.model}, ch)
	return newTranslatedResponsesIterator(ch, c.call.model), nil
}
