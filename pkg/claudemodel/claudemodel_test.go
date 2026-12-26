package claudemodel

import (
	"testing"

	"github.com/stretchr/testify/assert"
)

func TestRefusesForcedTools(t *testing.T) {
	for model, want := range map[string]bool{
		"bedrock/eu.anthropic.claude-opus-5-5":                       true,
		"bedrock/eu.anthropic.claude-sonnet-5-5-20260930-v1:0":       true,
		"bedrock/global.anthropic.claude-opus-5-6":                   true,
		"claude-opus-5-5@20261001":                                   true,
		"anthropic/claude-opus-5.5":                                  true,
		"claude-fable-5-1":                                           true,
		"bedrock/eu.anthropic.claude-haiku-5-5":                      false,
		"bedrock/eu.anthropic.claude-opus-5":                         false,
		"claude-sonnet-5-20260601":                                   false,
		"bedrock/us.anthropic.claude-haiku-4-5-20251001-v1:0":        false,
		"bedrock/us.anthropic.claude-sonnet-4-20250514-v1:0":         false,
		"bedrock/us.anthropic.claude-3-5-sonnet-20241022-v2:0":       false,
		"bedrock/arn:aws:bedrock:eu-central-1:1:inference-profile/x": false,
	} {
		assert.Equal(t, want, RefusesForcedTools(model), model)
	}
}
