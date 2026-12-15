package providers

import (
	"context"
	"testing"

	bfanthropic "github.com/maximhq/bifrost/core/providers/anthropic"
	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// @scenario "Per-message cache markers on the chat dialect reach the provider instead of the default"
func TestParseOpenAIChatRequest_LiftsMessageCacheControlOntoLastBlock(t *testing.T) {
	hour := `{"type":"ephemeral","ttl":"1h"}`
	cases := []struct {
		name       string
		message    string
		wantBlocks []string // expected cache_control.ttl per block, "-" for no marker
		wantText   []string
	}{
		{
			name:       "string content becomes one marked text block",
			message:    `{"role":"system","content":"rubric","cache_control":` + hour + `}`,
			wantBlocks: []string{"1h"},
			wantText:   []string{"rubric"},
		},
		{
			name:       "block array marks only its last block",
			message:    `{"role":"user","content":[{"type":"text","text":"a"},{"type":"text","text":"b"}],"cache_control":` + hour + `}`,
			wantBlocks: []string{"-", "1h"},
			wantText:   []string{"a", "b"},
		},
		{
			name:       "a last block with its own marker keeps it",
			message:    `{"role":"user","content":[{"type":"text","text":"a"},{"type":"text","text":"b","cache_control":{"type":"ephemeral","ttl":"5m"}}],"cache_control":` + hour + `}`,
			wantBlocks: []string{"-", "5m"},
			wantText:   []string{"a", "b"},
		},
		{
			name:       "a message without a marker is left as a string",
			message:    `{"role":"user","content":"plain"}`,
			wantBlocks: nil,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			messages, _, err := parseOpenAIChatRequest([]byte(`{"model":"m","messages":[` + tc.message + `]}`))
			require.NoError(t, err)
			require.Len(t, messages, 1)
			assertLiftedBlocks(t, messages[0].Content, tc.wantBlocks, tc.wantText)
		})
	}
}

// assertLiftedBlocks checks a parsed message content against the expected
// block texts and cache TTLs ("-" for no marker); nil wantBlocks means the
// content stays a string.
func assertLiftedBlocks(t *testing.T, content *bfschemas.ChatMessageContent, wantBlocks, wantText []string) {
	t.Helper()
	require.NotNil(t, content)
	if wantBlocks == nil {
		require.NotNil(t, content.ContentStr)
		assert.Nil(t, content.ContentBlocks)
		return
	}
	assert.Nil(t, content.ContentStr)
	require.Len(t, content.ContentBlocks, len(wantBlocks))
	for i, want := range wantBlocks {
		block := content.ContentBlocks[i]
		require.NotNil(t, block.Text)
		assert.Equal(t, wantText[i], *block.Text)
		if want == "-" {
			assert.Nil(t, block.CacheControl, "block %d", i)
			continue
		}
		require.NotNil(t, block.CacheControl, "block %d", i)
		assert.Equal(t, bfschemas.CacheControlTypeEphemeral, block.CacheControl.Type)
		require.NotNil(t, block.CacheControl.TTL)
		assert.Equal(t, want, *block.CacheControl.TTL)
	}
}

func TestParseOpenAIChatRequest_EmptyStringContentGetsNoBlock(t *testing.T) {
	messages, _, err := parseOpenAIChatRequest([]byte(`{"messages":[{"role":"assistant","content":"","cache_control":{"type":"ephemeral"}}]}`))
	require.NoError(t, err)
	require.NotNil(t, messages[0].Content.ContentStr)
	assert.Nil(t, messages[0].Content.ContentBlocks, "an empty text block would be refused by Anthropic")
}

// @scenario "Per-message cache markers on the chat dialect reach the provider instead of the default"
func TestBuildChatRequest_MessageCacheControlReachesAnthropicBlocks(t *testing.T) {
	body := `{"model":"claude-sonnet-4-5","max_tokens":16,"messages":[
		{"role":"system","content":"judge rubric","cache_control":{"type":"ephemeral","ttl":"1h"}},
		{"role":"user","content":"trace to grade","cache_control":{"type":"ephemeral","ttl":"1h"}}
	]}`
	req := &domain.Request{Type: domain.RequestTypeChat, Model: "claude-sonnet-4-5", Body: []byte(body)}
	bfReq, _, err := buildChatRequest(context.Background(), req, bfschemas.Anthropic, "claude-sonnet-4-5")
	require.NoError(t, err)

	anthReq, err := bfanthropic.ToAnthropicChatRequest(bfschemasNewCtx(), bfReq)
	require.NoError(t, err)
	encoded, err := bfschemas.MarshalSorted(anthReq)
	require.NoError(t, err)
	sent := gjson.ParseBytes(encoded)

	assert.Equal(t, "judge rubric", sent.Get("system.0.text").String())
	assert.Equal(t, "ephemeral", sent.Get("system.0.cache_control.type").String())
	assert.Equal(t, "1h", sent.Get("system.0.cache_control.ttl").String())
	assert.Equal(t, "trace to grade", sent.Get("messages.0.content.0.text").String())
	assert.Equal(t, "1h", sent.Get("messages.0.content.0.cache_control.ttl").String())
	assert.False(t, sent.Get("messages.0.cache_control").Exists(), "the marker lives on the block, not the message")
}
