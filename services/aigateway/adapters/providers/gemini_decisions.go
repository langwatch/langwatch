package providers

import (
	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// geminiDecisionsPath is Google's Decisions API route. Bifrost's Gemini
// passthrough joins it to the provider's base URL, which already ends in
// /v1beta (https://generativelanguage.googleapis.com/v1beta by default).
// dispatchDecisions sends a Gemini credential's call here.
const geminiDecisionsPath = "/decisions"

// geminiDecisionsUsage reads the token count a Gemini Decisions answer
// reports: usage.total_input_tokens, with the shared input billed once.
// Google bills no output on a decision, so the completion side stays zero.
func geminiDecisionsUsage(body []byte) domain.Usage {
	in := int(gjson.GetBytes(body, "usage.total_input_tokens").Int())
	return domain.Usage{PromptTokens: in, TotalTokens: in}
}
