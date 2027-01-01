package claudemodel

import (
	"testing"

	"github.com/stretchr/testify/assert"
)

func TestTakesEffort(t *testing.T) {
	for model, want := range map[string]bool{
		"claude-opus-5-5":   true,
		"claude-sonnet-5-5": true,
		"claude-haiku-5-5":  true,
		"eu.anthropic.claude-haiku-5-5-20261001-v1:0": true,
		"claude-fable-5":             true,
		"claude-opus-4-7":            true,
		"claude-opus-4-5-20251101":   true,
		"claude-sonnet-4-6":          true,
		"claude-sonnet-4-5":          false,
		"claude-haiku-4-5":           false,
		"claude-opus-4-1":            false,
		"claude-3-7-sonnet-20250219": false,
		"gpt-6-luna":                 false,
	} {
		assert.Equal(t, want, TakesEffort(model), model)
	}
}
