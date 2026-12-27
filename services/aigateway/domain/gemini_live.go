package domain

import "strings"

// geminiLiveDuplexPrefix is the family billed by the second of open session.
// Google's other live models are billed by token and stay on their own routes.
const geminiLiveDuplexPrefix = "gemini-live-duplex"

// The parts of a Live Interactions session that are not priced as a second of
// audio. Each is rated under a catalog id of its own.
const (
	GeminiLiveVideoRate    = "video"
	GeminiLiveStandbyRate  = "standby"
	GeminiLiveThinkingRate = "thinking"
)

// IsGeminiLiveDuplexModel reports whether a resolved model is one the Live
// Interactions relay can meter.
func IsGeminiLiveDuplexModel(model string) bool {
	return strings.HasPrefix(bareGeminiModel(model), geminiLiveDuplexPrefix)
}

// GeminiLiveRateID is the catalog id one part of a session is rated under.
func GeminiLiveRateID(model, rate string) string {
	return string(ProviderGemini) + "/" + bareGeminiModel(model) + ":" + rate
}

func bareGeminiModel(model string) string {
	return strings.TrimPrefix(strings.TrimPrefix(model, string(ProviderGemini)+"/"), "models/")
}

// GeminiInteractionsSurface is GET /v1beta/interactions/live, served only by a
// Gemini credential: the events are Google's own.
func GeminiInteractionsSurface() Surface {
	return Surface{Name: "/v1beta/interactions/live", Providers: []ProviderID{ProviderGemini}}
}
