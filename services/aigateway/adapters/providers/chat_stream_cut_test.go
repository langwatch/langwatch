package providers

import (
	"context"
	"testing"

	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func chatTextChunk(text string, usage *bfschemas.BifrostLLMUsage) *bfschemas.BifrostStreamChunk {
	return &bfschemas.BifrostStreamChunk{BifrostChatResponse: &bfschemas.BifrostChatResponse{
		ID:     "chatcmpl-cut",
		Object: "chat.completion.chunk",
		Model:  "claude-cut",
		Choices: []bfschemas.BifrostResponseChoice{{
			Index: 0,
			ChatStreamResponseChoice: &bfschemas.ChatStreamResponseChoice{
				Delta: &bfschemas.ChatStreamResponseChoiceDelta{Content: &text},
			},
		}},
		Usage: usage,
	}}
}

func chatFinishChunk(reason string) *bfschemas.BifrostStreamChunk {
	return &bfschemas.BifrostStreamChunk{BifrostChatResponse: &bfschemas.BifrostChatResponse{
		ID:     "chatcmpl-cut",
		Object: "chat.completion.chunk",
		Model:  "claude-cut",
		Choices: []bfschemas.BifrostResponseChoice{{
			Index:        0,
			FinishReason: &reason,
		}},
	}}
}

// @scenario "a chat stream the provider cuts off before its finish reason ends with an error"
func TestChatStream_WithoutAFinishReasonEndsWithAnError(t *testing.T) {
	t.Run("a cut stream ends with an error and keeps the reported usage", func(t *testing.T) {
		ch := make(chan *bfschemas.BifrostStreamChunk, 3)
		ch <- chatTextChunk("Hel", nil)
		ch <- chatTextChunk("lo", &bfschemas.BifrostLLMUsage{PromptTokens: 20, CompletionTokens: 1, TotalTokens: 21})
		close(ch)

		iter := &bifrostStreamIterator{ch: ch}
		var frames int
		for iter.Next(context.Background()) {
			frames++
		}

		assert.Equal(t, 2, frames)
		require.Error(t, iter.Err())
		assert.Equal(t, errStreamEndedEarly, iter.Err())
		assert.Equal(t, 20, iter.Usage().PromptTokens)
		assert.Equal(t, 1, iter.Usage().CompletionTokens)
	})

	t.Run("a stream that ends with a finish reason ends normally", func(t *testing.T) {
		ch := make(chan *bfschemas.BifrostStreamChunk, 3)
		ch <- chatTextChunk("Hello", nil)
		ch <- chatFinishChunk("stop")
		close(ch)

		iter := &bifrostStreamIterator{ch: ch}
		var frames int
		for iter.Next(context.Background()) {
			frames++
		}

		assert.Equal(t, 2, frames)
		assert.NoError(t, iter.Err())
	})
}
