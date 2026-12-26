package claudemodel

import (
	"testing"

	"github.com/stretchr/testify/assert"
)

func TestThinking(t *testing.T) {
	for model, want := range map[string]struct {
		claude5 bool
		off     string
	}{
		"eu.anthropic.claude-opus-5-5":                 {true, ""},
		"global.anthropic.claude-opus-5-6":             {true, ""},
		"claude-sonnet-5-6":                            {true, ""},
		"claude-fable-5":                               {true, ""},
		"claude-mythos-5-2":                            {true, ""},
		"eu.anthropic.claude-sonnet-5-5-20260930-v1:0": {true, "between_tools"},
		"claude-sonnet-5@20260601":                     {true, "disabled"},
		"claude-opus-5-20260601":                       {true, "disabled"},
		"eu.anthropic.claude-haiku-5-5":                {true, "disabled"},
		"eu.anthropic.claude-opus-4-8":                 {false, "disabled"},
		"claude-sonnet-4-6":                            {false, "disabled"},
		"eu.anthropic.claude-haiku-4-5-20251001-v1:0":  {false, "disabled"},
		"anthropic.claude-3-5-sonnet-20241022-v2:0":    {false, "disabled"},
		"claude-mythos-preview":                        {false, "disabled"},
		"gpt-6-luna":                                   {false, "disabled"},
	} {
		assert.Equal(t, want.claude5, IsClaude5(model), model)
		assert.Equal(t, want.off, ThinkingOff(model), model)
		assert.Equal(t, want.off == "", AlwaysThinks(model), model)
	}
}
