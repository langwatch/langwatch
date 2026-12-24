package providers

import (
	"context"
	"errors"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/bedrockruntime"
	brtypes "github.com/aws/aws-sdk-go-v2/service/bedrockruntime/types"
	bfbedrock "github.com/maximhq/bifrost/core/providers/bedrock"
	bfschemas "github.com/maximhq/bifrost/core/schemas"
)

// converseEvents turns a ConverseStream into Responses events with bifrost's own
// Bedrock converter, so a private endpoint streams text, tool calls and signed
// reasoning exactly as the public lane does.
type converseEvents struct {
	stream   *bedrockruntime.ConverseStreamEventStream
	state    *bfbedrock.BedrockResponsesStreamState
	usage    *bfschemas.ResponsesResponseUsage
	finished bool
}

func newConverseEvents(stream *bedrockruntime.ConverseStreamEventStream, model string) *converseEvents {
	state := bfbedrock.NewBedrockResponsesStreamState()
	state.Model = &model
	return &converseEvents{stream: stream, state: state}
}

// pump feeds the stream's events to a translated iterator's channel. A stream
// that breaks off before messageStop gets no final event: each iterator ends
// such an answer in its own envelope.
func (c *converseEvents) pump(ctx context.Context, ch chan<- *bfschemas.BifrostStreamChunk) {
	defer close(ch)
	defer func() { _ = c.stream.Close() }()

	send := func(chunks ...*bfschemas.BifrostStreamChunk) {
		for _, chunk := range chunks {
			select {
			case ch <- chunk:
			case <-ctx.Done():
				return
			}
		}
	}
	for event := range c.stream.Events() {
		send(c.convert(event)...)
		if ctx.Err() != nil {
			return
		}
	}
	err := c.stream.Err()
	switch {
	case err == nil:
		send(c.finish()...)
	case !errors.Is(err, context.Canceled):
		send(&bfschemas.BifrostStreamChunk{BifrostError: bedrockStreamBifrostError(bedrockStreamError(err))})
	}
}

func (c *converseEvents) convert(event brtypes.ConverseStreamOutput) []*bfschemas.BifrostStreamChunk {
	mapped := &bfbedrock.BedrockStreamEvent{}
	switch e := event.(type) {
	case *brtypes.ConverseStreamOutputMemberMessageStart:
		mapped.Role = aws.String(string(e.Value.Role))
	case *brtypes.ConverseStreamOutputMemberContentBlockStart:
		mapped.ContentBlockIndex = aws.Int(int32Value(e.Value.ContentBlockIndex))
		mapped.Start = converseBlockStart(e.Value.Start)
	case *brtypes.ConverseStreamOutputMemberContentBlockDelta:
		mapped.ContentBlockIndex = aws.Int(int32Value(e.Value.ContentBlockIndex))
		mapped.Delta = converseBlockDelta(e.Value.Delta)
	case *brtypes.ConverseStreamOutputMemberMessageStop:
		c.finished = true
		mapped.StopReason = aws.String(string(e.Value.StopReason))
	case *brtypes.ConverseStreamOutputMemberMetadata:
		c.usage = bedrockLLMUsage(e.Value.Usage).ToResponsesResponseUsage()
		return nil
	default:
		return nil
	}
	responses, _, _ := mapped.ToBifrostResponsesStream(0, c.state)
	return responsesChunks(responses)
}

// finish closes the open items and sends the final event with the usage, which
// Bedrock reports after messageStop.
func (c *converseEvents) finish() []*bfschemas.BifrostStreamChunk {
	if !c.finished {
		return nil
	}
	responses := bfbedrock.FinalizeBedrockStream(c.state, 0, &bfschemas.ResponsesResponseUsage{}, nil)
	// The last event ends the answer, whether it is complete or cut off.
	if len(responses) > 0 && responses[len(responses)-1].Response != nil {
		responses[len(responses)-1].Response.Usage = c.usage
	}
	return responsesChunks(responses)
}

func converseBlockStart(start brtypes.ContentBlockStart) *bfbedrock.BedrockContentBlockStart {
	use, ok := start.(*brtypes.ContentBlockStartMemberToolUse)
	if !ok {
		return nil
	}
	return &bfbedrock.BedrockContentBlockStart{ToolUse: &bfbedrock.BedrockToolUseStart{
		ToolUseID: aws.ToString(use.Value.ToolUseId), Name: aws.ToString(use.Value.Name),
	}}
}

func converseBlockDelta(delta brtypes.ContentBlockDelta) *bfbedrock.BedrockContentBlockDelta {
	switch d := delta.(type) {
	case *brtypes.ContentBlockDeltaMemberText:
		// gpt-oss opens with an empty piece, which would become an empty message.
		if d.Value == "" {
			return nil
		}
		return &bfbedrock.BedrockContentBlockDelta{Text: &d.Value}
	case *brtypes.ContentBlockDeltaMemberToolUse:
		return &bfbedrock.BedrockContentBlockDelta{ToolUse: &bfbedrock.BedrockToolUseDelta{Input: aws.ToString(d.Value.Input)}}
	case *brtypes.ContentBlockDeltaMemberReasoningContent:
		reasoning := &bfbedrock.BedrockReasoningContentText{}
		switch r := d.Value.(type) {
		case *brtypes.ReasoningContentBlockDeltaMemberText:
			reasoning.Text = &r.Value
		case *brtypes.ReasoningContentBlockDeltaMemberSignature:
			reasoning.Signature = &r.Value
		default:
			return nil
		}
		return &bfbedrock.BedrockContentBlockDelta{ReasoningContent: reasoning}
	default:
		return nil
	}
}

func responsesChunks(responses []*bfschemas.BifrostResponsesStreamResponse) []*bfschemas.BifrostStreamChunk {
	var chunks []*bfschemas.BifrostStreamChunk
	for _, response := range responses {
		if response != nil {
			chunks = append(chunks, &bfschemas.BifrostStreamChunk{BifrostResponsesStreamResponse: response})
		}
	}
	return chunks
}
