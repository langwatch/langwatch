package controlplane

import (
	"encoding/json"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/pkg/aitrace"
)

// Spec: specs/ai-gateway/trace-content.feature

// @scenario "The gateway reads the trace content off the bundle"
func TestConfigWire_TraceContentTravels(t *testing.T) {
	t.Run("when the control plane says structural", func(t *testing.T) {
		var wire configWire
		require.NoError(t, json.Unmarshal([]byte(`{"trace_content":"structural"}`), &wire))

		assert.Equal(t, aitrace.TraceContentStructural, wire.toDomain().TraceContent)
	})

	t.Run("when a control plane older than the field says nothing", func(t *testing.T) {
		var wire configWire
		require.NoError(t, json.Unmarshal([]byte(`{}`), &wire))

		assert.Empty(t, wire.toDomain().TraceContent, "absent reads as content, as before")
	})
}
