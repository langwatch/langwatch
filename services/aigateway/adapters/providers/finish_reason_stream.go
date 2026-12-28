package providers

import (
	"bytes"
	"context"
	"net/http"
	"strings"
	"time"

	bfbedrock "github.com/maximhq/bifrost/core/providers/bedrock"
	bfopenai "github.com/maximhq/bifrost/core/providers/openai"
	bfutils "github.com/maximhq/bifrost/core/providers/utils"
	bfschemas "github.com/maximhq/bifrost/core/schemas"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Bifrost ends a chat stream at finish_reason for a provider it marks as
// sending no [DONE], and never reads the usage piece that can follow, so the
// call is recorded with no tokens (#11194). This lane sends the request
// Bifrost would and reads the stream to its end through the Mistral pump.

// usageGraceAfterFinish is how long the lane waits for the usage piece once
// the answer has finished, before it ends the stream as complete.
const usageGraceAfterFinish = 5 * time.Second

// usageGrace is usageGraceAfterFinish, or the router's test override.
func (r *BifrostRouter) usageGrace() time.Duration {
	if r.finishReasonUsageGrace > 0 {
		return r.finishReasonUsageGrace
	}
	return usageGraceAfterFinish
}

// cerebrasChatURL is the chat route Bifrost's Cerebras provider calls.
const cerebrasChatURL = "https://api.cerebras.ai/v1/chat/completions"

// usesFinishReasonStreamLane reports whether Bifrost would read this chat
// stream only up to finish_reason: Cerebras, and the models Bifrost sends to
// Bedrock's OpenAI-compatible endpoint. A pinned provider stays on Bifrost.
func usesFinishReasonStreamLane(ctx *bfschemas.BifrostContext, cred domain.Credential, req *bfschemas.BifrostChatRequest) bool {
	if bfutils.ProviderSendsDoneMarker(req.Provider) {
		return false
	}
	switch req.Provider {
	case bfschemas.Cerebras:
		return true
	case bfschemas.Bedrock:
		return bedrockMantleChatModel(ctx, bedrockModelID(req.Model, cred))
	default:
		return false
	}
}

// bedrockMantleChatModel is Bifrost's own test for the bedrock-mantle
// endpoint: OpenAI models and Gemma 4.
func bedrockMantleChatModel(ctx *bfschemas.BifrostContext, model string) bool {
	return bfschemas.IsOpenAIModelFamily(ctx, model) || strings.Contains(model, "gemma-4")
}

// finishReasonCall is one chat stream for this lane, with what the chat
// route's iterator carries: the policy drop list and an asked schema tool.
type finishReasonCall struct {
	bfCtx   *bfschemas.BifrostContext
	cred    domain.Credential
	bfReq   *bfschemas.BifrostChatRequest
	dropped []string
	asked   *askedChatStream
}

// startFinishReasonStream opens the stream and returns its chunks with the
// function that ends it. /v1/responses reads the same chunks.
func (r *BifrostRouter) startFinishReasonStream(ctx context.Context, call finishReasonCall) (chan *bfschemas.BifrostStreamChunk, context.CancelFunc, error) {
	laneCtx, cancel := context.WithCancel(ctx)
	req, err := finishReasonStreamRequest(laneCtx, call)
	if err != nil {
		cancel()
		return nil, nil, err
	}
	return r.pumpChatStream(ctx, laneStream{req: req, provider: call.bfReq.Provider, model: call.bfReq.Model, laneCtx: laneCtx, cancel: cancel, afterFinish: r.usageGrace()})
}

// dispatchFinishReasonStream is the chat route's iterator over that stream.
func (r *BifrostRouter) dispatchFinishReasonStream(ctx context.Context, call finishReasonCall) (domain.StreamIterator, error) {
	ch, cancel, err := r.startFinishReasonStream(ctx, call)
	if err != nil {
		return nil, err
	}
	return &bifrostStreamIterator{ch: ch, paramsDropped: call.dropped, asked: call.asked, cancel: cancel}, nil
}

// finishReasonStreamRequest builds the request Bifrost's provider sends: the
// same body, address and authentication.
func finishReasonStreamRequest(ctx context.Context, call finishReasonCall) (*http.Request, error) {
	bfCtx, cred, bfReq := call.bfCtx, call.cred, call.bfReq
	wireReq := *bfReq
	key := credentialToBifrostKey(cred, bfReq.Provider, nil)
	if bfReq.Provider == bfschemas.Bedrock {
		wireReq.Model = bedrockModelID(bfReq.Model, cred)
	}
	body, berr := bfutils.CheckContextAndGetRequestBody(bfCtx, &wireReq, func() (bfutils.RequestBodyWithExtraParams, error) {
		wire := bfopenai.ToOpenAIChatRequest(bfCtx, &wireReq)
		if wire == nil {
			return nil, nil
		}
		wire.Stream = bfschemas.Ptr(true)
		wire.StreamOptions = &bfschemas.ChatStreamOptions{IncludeUsage: bfschemas.Ptr(true)}
		return wire, nil
	})
	if berr != nil {
		return nil, herr.New(ctx, domain.ErrBadRequest, herr.M{"reason": bfErrorMsg(berr)})
	}
	url, headers := cerebrasChatURL, map[string]string{"Authorization": "Bearer " + key.Value.GetValue()}
	if bfReq.Provider == bfschemas.Bedrock {
		var err error
		if url, headers, err = call.bedrockMantleTarget(ctx, key, mantleWire{model: wireReq.Model, body: body}); err != nil {
			return nil, err
		}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return nil, herr.New(ctx, domain.ErrProviderConnectionFailed, herr.M{
			"message": "the gateway could not build a request to the provider's address",
			"reason":  err.Error(),
		})
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "text/event-stream")
	req.Header.Set("Cache-Control", "no-cache")
	for name, value := range headers {
		req.Header.Set(name, value)
	}
	return req, nil
}

// mantleWire is the deployed model and the exact body sent to bedrock-mantle.
type mantleWire struct {
	model string
	body  []byte
}

// bedrockMantleTarget is the bedrock-mantle chat address for the model and
// the headers that authenticate it: SigV4 over the exact body, as Bifrost
// signs it. A gateway Bedrock key never carries a bearer value.
func (c finishReasonCall) bedrockMantleTarget(ctx context.Context, key bfschemas.Key, wire mantleWire) (string, map[string]string, error) {
	region, base := mantleRegion(wire.model, c.cred), "v1"
	if strings.Contains(wire.model, "gemma-4") {
		base = "openai/v1"
	}
	url := "https://bedrock-mantle." + region + ".api.aws/" + base + "/chat/completions"
	headers := map[string]string{}
	signed, berr := bfbedrock.SignMantleV4Headers(c.bfCtx, wire.body, url, "text/event-stream", key, region, nil)
	if berr != nil {
		return "", nil, errFromBifrost(ctx, berr, nil)
	}
	for name, value := range signed {
		headers[name] = value
	}
	return url, headers, nil
}

// mantleRegion is the region Bifrost resolves: a region prefix on the model
// id ("us-west-2/google.gemma-4-31b-it"), else the credential's.
func mantleRegion(model string, cred domain.Credential) string {
	if prefix, _, ok := strings.Cut(model, "/"); ok && awsRegion.MatchString(prefix) {
		return prefix
	}
	return bedrockRegion(cred)
}
