package otelrelay

import (
	"encoding/json"
	"net/http"

	"github.com/langwatch/langwatch/pkg/customertracebridge"
)

// The metadata keys the control plane reads off a Langy call's spend record to
// add the call's cost to its turn (ADR-232 decision 20).
const (
	metadataLangyConversationID = "langy_conversation_id"
	metadataLangyTurnID         = "langy_turn_id"
)

// stampLangyTurnMetadata names the call's conversation and turn in the gateway
// metadata header, merged over what the worker sent. The worker never names a
// turn: its langy_ keys are always dropped. When the merge is something the
// gateway would drop (not an object, or over its cap), only the relay's keys go.
func stampLangyTurnMetadata(h http.Header, conversationID, turnID string) {
	merged := map[string]json.RawMessage{}
	if raw := h.Get(customertracebridge.HeaderRequestMetadata); raw != "" {
		// A JSON null decodes to a nil map without an error.
		if err := json.Unmarshal([]byte(raw), &merged); err != nil || merged == nil {
			merged = map[string]json.RawMessage{}
		}
	}
	delete(merged, metadataLangyConversationID)
	delete(merged, metadataLangyTurnID)

	var own map[string]json.RawMessage
	if conversationID != "" && turnID != "" {
		own = map[string]json.RawMessage{
			metadataLangyConversationID: jsonString(conversationID),
			metadataLangyTurnID:         jsonString(turnID),
		}
	}
	for key, value := range own {
		merged[key] = value
	}

	encoded := encodeMetadata(merged)
	if customertracebridge.ValidateRequestMetadataJSON(encoded) == "" {
		encoded = encodeMetadata(own)
	}
	if encoded == "" {
		h.Del(customertracebridge.HeaderRequestMetadata)
		return
	}
	h.Set(customertracebridge.HeaderRequestMetadata, encoded)
}

// encodeMetadata is the header value for fields, empty when there are none.
func encodeMetadata(fields map[string]json.RawMessage) string {
	if len(fields) == 0 {
		return ""
	}
	b, err := json.Marshal(fields)
	if err != nil {
		return ""
	}
	return string(b)
}

func jsonString(s string) json.RawMessage {
	b, _ := json.Marshal(s)
	return b
}
