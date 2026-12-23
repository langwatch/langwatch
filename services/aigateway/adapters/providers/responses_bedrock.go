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
	if hasToolResultMedia(c.bfReq.Input) {
		return nil, classifyRequestBuildError(ctx, refusedFunctionally("input", translatedLabel(c.call), "the tool result's image or file would silently be missing"))
	}
	chat := c.bfReq.ToChatRequest()
	if chat == nil {
		return nil, classifyRequestBuildError(ctx, fmt.Errorf("responses body could not be converted for Bedrock"))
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

// hasToolResultMedia reports whether a tool result holds more than text, which
// the Converse mapping reads alone.
func hasToolResultMedia(input []bfschemas.ResponsesMessage) bool {
	for i := range input {
		tool := input[i].ResponsesToolMessage
		if tool == nil || tool.Output == nil {
			continue
		}
		for _, part := range tool.Output.ResponsesFunctionToolCallOutputBlocks {
			if part.ResponsesInputMessageContentBlockImage != nil || part.ResponsesInputMessageContentBlockFile != nil {
				return true
			}
		}
	}
	return false
}
