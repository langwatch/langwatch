package providers

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/bytedance/sonic"
	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Spec: specs/ai-gateway/managed-bedrock-vpce-endpoint.feature

// linkedConversation has the given number of image links in one tool result.
func linkedConversation(t *testing.T, links int) []bfschemas.ChatMessage {
	t.Helper()
	var parts []string
	for i := range links {
		parts = append(parts, fmt.Sprintf(`{"type":"image_url","image_url":{"url":"https://example.com/%d.png"}}`, i))
	}
	var in []bfschemas.ChatMessage
	require.NoError(t, sonic.Unmarshal([]byte(`[{"role":"user","content":[{"type":"image_url","image_url":{"url":"https://example.com/user.png"}}]},
		{"role":"tool","tool_call_id":"c1","content":[`+strings.Join(parts, ",")+`]}]`), &in))
	return in
}

func fakeLinks(fetch func(ctx context.Context, url string) (string, string, error)) (context.Context, *toolAttachmentTries) {
	tries := newToolAttachmentTries()
	tries.links.fetch = fetch
	return context.WithValue(context.Background(), toolAttachmentTriesKey{}, tries), tries
}

func TestAttachmentLinks(t *testing.T) {
	red := base64.StdEncoding.EncodeToString([]byte("red"))

	/** @scenario "Links in tool results do not hold up the conversation" */
	t.Run("dead links are given up together", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			ctx, _ := fakeLinks(func(ctx context.Context, url string) (string, string, error) {
				if strings.HasSuffix(url, "user.png") {
					return "image/png", red, nil
				}
				select {
				case <-time.After(20 * time.Second):
					return "", "", errors.New("timed out")
				case <-ctx.Done():
					return "", "", ctx.Err()
				}
			})
			began := time.Now()
			_, messages, err := mapBedrockMessages(ctx, linkedConversation(t, 40), converseModelFor(claudeID, claudeID))
			require.NoError(t, err)
			assert.Equal(t, toolLinksTimeout, time.Since(began))
			lines := describeBlocks(t, messages[0].Content)
			assert.Equal(t, "image red", lines[0])
			assert.Len(t, lines, 41)
			assert.Contains(t, lines[40], "could not be loaded")
		})
	})

	t.Run("what is over the total size is named as not loaded", func(t *testing.T) {
		large := base64.StdEncoding.EncodeToString(make([]byte, 10<<20))
		ctx, _ := fakeLinks(func(context.Context, string) (string, string, error) { return "image/png", large, nil })
		_, messages, err := mapBedrockMessages(ctx, linkedConversation(t, 3), converseModelFor(claudeID, claudeID))
		require.NoError(t, err)
		missing := 0
		for _, line := range describeBlocks(t, messages[0].Content) {
			if strings.Contains(line, "could not be loaded") {
				missing++
			}
		}
		assert.Equal(t, 1, missing)
	})

	t.Run("a second try loads nothing again", func(t *testing.T) {
		var mu sync.Mutex
		loaded := map[string]int{}
		ctx, tries := fakeLinks(func(_ context.Context, url string) (string, string, error) {
			mu.Lock()
			defer mu.Unlock()
			loaded[url]++
			return "image/png", red, nil
		})
		for range 2 {
			_, _, err := mapBedrockMessages(ctx, linkedConversation(t, 1), converseModelFor(claudeID, claudeID))
			require.NoError(t, err)
			tries.refused = true
		}
		assert.Equal(t, map[string]int{"https://example.com/user.png": 1, "https://example.com/0.png": 1}, loaded)
	})
}
