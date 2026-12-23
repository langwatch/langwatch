package litellm

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
)

// InlineCredentials is the JSON payload nlpgo sends in the
// X-LangWatch-Inline-Credentials header. The consuming side is
// services/nlpgo/adapters/dispatcheradapter (credentialFromHeaders),
// which mirrors this shape — keep them in sync. Only the slot for the
// active provider should be populated; the rest should be omitted.
type InlineCredentials struct {
	Provider  string            `json:"provider"`
	OpenAI    map[string]string `json:"openai,omitempty"`
	Anthropic map[string]string `json:"anthropic,omitempty"`
	Azure     map[string]any    `json:"azure,omitempty"`
	Bedrock   map[string]string `json:"bedrock,omitempty"`
	VertexAI  map[string]string `json:"vertex_ai,omitempty"`
	Gemini    map[string]string `json:"gemini,omitempty"`
	Custom    map[string]string `json:"custom,omitempty"`
	// Generic holds credentials for plain api-key providers (xai, groq,
	// cerebras, deepseek, doubleword) that need no provider-specific fields;
	// Provider disambiguates which one. Dedicated slots exist only
	// where the shapes genuinely differ (azure, bedrock, vertex).
	Generic map[string]string `json:"generic,omitempty"`
}

// Encode returns the base64-JSON header value for the inline-credentials
// blob. Empty provider is rejected — sending an unset blob to the gateway
// would 401 anyway.
func (ic InlineCredentials) Encode() (string, error) {
	if ic.Provider == "" {
		return "", errors.New("inline credentials: provider is required")
	}
	b, err := json.Marshal(ic)
	if err != nil {
		return "", fmt.Errorf("marshal inline credentials: %w", err)
	}
	return base64.StdEncoding.EncodeToString(b), nil
}

// FromLiteLLMParams maps a `litellm_params` dict into the inline-credentials
// shape, dispatching by `provider` (parsed from the model id by the caller).
//
// Unknown fields in `params` are ignored — the source-of-truth fields are
// dictated by modules/model-provider/process/src/adapters/legacy-model-provider.adapter.ts:225
// (prepareLitellmParams). Adding a new field there means adding it here.
func FromLiteLLMParams(provider string, params map[string]any) (InlineCredentials, error) {
	switch provider {
	case "openai":
		return InlineCredentials{
			Provider: "openai",
			OpenAI:   pickStrings(params, "api_key", "api_base", "organization"),
		}, nil
	case "anthropic":
		return InlineCredentials{
			Provider:  "anthropic",
			Anthropic: pickStrings(params, "api_key", "api_base"),
		}, nil
	case "azure":
		return InlineCredentials{
			Provider: "azure",
			Azure: pickAny(params,
				"api_key", "api_base", "api_version",
				"deployment", "use_azure_gateway", "extra_headers",
			),
		}, nil
	case "bedrock":
		return InlineCredentials{
			Provider: "bedrock",
			Bedrock: pickStrings(params,
				"aws_access_key_id", "aws_secret_access_key",
				"aws_session_token", "aws_region_name",
				"aws_bedrock_runtime_endpoint", "api_base",
			),
		}, nil
	case "vertex_ai", "vertex":
		return InlineCredentials{
			Provider: "vertex_ai",
			VertexAI: pickStrings(params,
				"vertex_credentials", "vertex_project", "vertex_location", "api_base",
			),
		}, nil
	case "gemini":
		// project_id + region are Gemini's second door: present, they mark
		// an Agent Platform credential and the gateway dispatches to
		// aiplatform.googleapis.com at the path they name. Absent, the
		// credential is an AI Studio key for the Gemini API.
		return InlineCredentials{
			Provider: "gemini",
			Gemini:   pickStrings(params, "api_key", "project_id", "region", "api_base"),
		}, nil
	case "xai", "groq", "cerebras", "mistral", "deepseek", "doubleword":
		return InlineCredentials{
			Provider: provider,
			Generic:  pickStrings(params, "api_key", "api_base"),
		}, nil
	case "custom":
		// Custom routes to OpenAI-compat at the gateway, but at the inline-
		// credentials boundary we keep "custom" so the gateway middleware
		// can apply its own custom-→-openai mapping with the correct field
		// names. See the gateway-side parseInlineCredentials.
		return InlineCredentials{
			Provider: "custom",
			Custom:   pickStrings(params, "api_key", "api_base"),
		}, nil
	case "openrouter":
		return InlineCredentials{
			Provider: "custom",
			Custom:   OpenRouterCredential(params["api_key"], params["api_base"]),
		}, nil
	case "":
		return InlineCredentials{}, errors.New("provider is required")
	default:
		return InlineCredentials{}, fmt.Errorf("unsupported provider: %q", provider)
	}
}

// OpenRouterBaseURL is OpenRouter's OpenAI-compatible API. The gateway sends
// an OpenRouter credential to it as a custom endpoint
// (modules/gateway/contract/src/virtual-key-provider-credential.ts), and
// nlpgo sends OpenRouter calls the same way.
const OpenRouterBaseURL = "https://openrouter.ai/api/v1"

// OpenRouterCredential is the custom-endpoint credential an OpenRouter key
// dispatches as: its api_base when one is configured, else OpenRouter's.
func OpenRouterCredential(apiKey, apiBase any) map[string]string {
	cred := pickStrings(map[string]any{"api_key": apiKey, "api_base": apiBase}, "api_key", "api_base")
	if cred == nil {
		cred = map[string]string{}
	}
	if cred["api_base"] == "" {
		cred["api_base"] = OpenRouterBaseURL
	}
	return cred
}

// EnsureReasoningMaxTokens floors max_tokens at reasoningMaxTokensFloor
// when the request has any reasoning effort set, regardless of model
// class. Mirrors langwatch_nlp's has_reasoning_enabled + max_tokens
// floor behavior (see langwatch_nlp/studio/utils.py, regression
// ead6141a4): when extended thinking is enabled, the upstream provider
// may auto-set budget_tokens that exceeds a low max_tokens, causing
// the API (especially Anthropic) to 400. The floor only raises an
// already-set max_tokens; if max_tokens is absent it inserts the
// default. Provider-specific renames (e.g. max_tokens →
// max_completion_tokens for OpenAI reasoning) happen later in
// ApplyReasoningOverrides — this helper only enforces the floor and
// is provider-agnostic. Call after NormalizeReasoningEffort so the
// canonical key is the only one inspected. Returns true if it
// mutated body.
func EnsureReasoningMaxTokens(body map[string]any) bool {
	effort, _ := body["reasoning_effort"].(string)
	if effort == "" {
		return false
	}
	existing, present := body["max_tokens"]
	if !present {
		body["max_tokens"] = reasoningMaxTokensFloor
		return true
	}
	switch n := existing.(type) {
	case int:
		if n >= reasoningMaxTokensFloor {
			return false
		}
	case int64:
		if int(n) >= reasoningMaxTokensFloor {
			return false
		}
	case float64:
		if int(n) >= reasoningMaxTokensFloor {
			return false
		}
	}
	body["max_tokens"] = reasoningMaxTokensFloor
	return true
}

// OutputTokensLookup reports which request parameter a model takes its
// output token limit as, and whether it knows the model at all. The model
// catalog (adapters/modelcatalog) implements it.
type OutputTokensLookup interface {
	OutputTokensParameter(modelID string) (param string, known bool)
}

// takesMaxCompletionTokens is whether the output token limit goes out as
// max_completion_tokens: the catalog marks the model, or the name rule the
// engine has always applied recognizes it. The catalog only adds models; an
// entry left at the default never takes a rename the name rule gave.
func takesMaxCompletionTokens(modelID string, catalog OutputTokensLookup) bool {
	if IsReasoningModel(modelID) {
		return true
	}
	if catalog == nil {
		return false
	}
	param, known := catalog.OutputTokensParameter(modelID)
	return known && param == "max_completion_tokens"
}

// NeedsReasoningOverrides is whether ApplyReasoningOverrides would change a
// request for modelID, so a caller holding raw bytes can skip the decode.
func NeedsReasoningOverrides(modelID string, catalog OutputTokensLookup) bool {
	return takesMaxCompletionTokens(modelID, catalog)
}

// ApplyReasoningOverrides mutates the provider request body in place. It
// sends the output token limit as max_completion_tokens when the model takes
// it under that name: OpenAI's reasoning models refuse max_tokens with HTTP
// 400 ("Unsupported parameter: 'max_tokens' is not supported with this model.
// Use 'max_completion_tokens' instead."). For reasoning-class models it also
// pins temperature to 1.0 and floors the limit at reasoningMaxTokensFloor.
// Returns true if any override was applied (so the caller can log it for
// diagnostics).
//
// modelID is the ALREADY-translated id (post TranslateModelID) so the
// regex matches consistently across `openai/o3` and bare `o3`, and the
// catalog is asked by the provider-prefixed id.
func ApplyReasoningOverrides(modelID string, body map[string]any, catalog OutputTokensLookup) bool {
	if !takesMaxCompletionTokens(modelID, catalog) {
		return false
	}
	moveMaxTokensToMaxCompletionTokens(body)
	if IsReasoningModel(modelID) {
		body["temperature"] = float64(1.0)
		floorOutputTokens(body)
	}
	return true
}

// moveMaxTokensToMaxCompletionTokens sends the limit under the name OpenAI's
// reasoning models take. A max_completion_tokens the caller set wins.
func moveMaxTokensToMaxCompletionTokens(body map[string]any) {
	limit, present := body["max_tokens"]
	if !present {
		return
	}
	delete(body, "max_tokens")
	if _, set := body["max_completion_tokens"]; !set {
		body["max_completion_tokens"] = limit
	}
}

// floorOutputTokens raises max_completion_tokens to reasoningMaxTokensFloor,
// keeping a higher one.
func floorOutputTokens(body map[string]any) {
	floor := reasoningMaxTokensFloor
	if n, ok := intValue(body["max_completion_tokens"]); ok && n > floor {
		floor = n
	}
	body["max_completion_tokens"] = floor
}

func intValue(v any) (int, bool) {
	switch n := v.(type) {
	case int:
		return n, true
	case int64:
		return int(n), true
	case float64:
		return int(n), true
	}
	return 0, false
}

// ClampAnthropicTemperature pins temperature to [0, 1] for anthropic
// models. The Anthropic API rejects > 1 with a 400, so we clamp instead
// of forwarding and 400-ing — preserves customer-workflow behavior that
// passed inflated temperatures via DSPy without issue.
func ClampAnthropicTemperature(provider string, body map[string]any) {
	if provider != "anthropic" {
		return
	}
	v, ok := body["temperature"]
	if !ok {
		return
	}
	switch n := v.(type) {
	case float64:
		if n < 0 {
			body["temperature"] = float64(0)
		} else if n > 1 {
			body["temperature"] = float64(1)
		}
	case int:
		if n < 0 {
			body["temperature"] = float64(0)
		} else if n > 1 {
			body["temperature"] = float64(1)
		}
	}
}

// NormalizeReasoningEffort collapses any of `reasoning`, `reasoning_effort`,
// `thinkingLevel`, `effort` into a single canonical key `reasoning_effort`.
// LiteLLM-era code paths have all four spellings in the wild — pick the
// first one we find, drop the rest. Only string values are honored; nested
// dicts (a future shape) pass through untouched on `reasoning`.
func NormalizeReasoningEffort(body map[string]any) {
	candidates := []string{"reasoning_effort", "reasoning", "thinkingLevel", "effort"}
	var picked any
	for _, k := range candidates {
		v, ok := body[k]
		if !ok {
			continue
		}
		if s, isString := v.(string); isString && s != "" {
			picked = s
			break
		}
		if picked == nil {
			picked = v
		}
	}
	if picked == nil {
		return
	}
	for _, k := range candidates {
		delete(body, k)
	}
	body["reasoning_effort"] = picked
}

// pickStrings copies the named keys from `in` into a new map[string]string,
// converting numeric/bool values via fmt.Sprint when they show up. Returns
// nil for an empty result so the JSON marshaling drops the slot via
// `omitempty`.
func pickStrings(in map[string]any, keys ...string) map[string]string {
	out := make(map[string]string, len(keys))
	for _, k := range keys {
		v, ok := in[k]
		if !ok || v == nil {
			continue
		}
		switch t := v.(type) {
		case string:
			if t != "" {
				out[k] = t
			}
		default:
			out[k] = fmt.Sprint(t)
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// pickAny copies the named keys from `in` into a new map preserving non-
// string values (so e.g. Azure's `extra_headers` JSON object survives as
// a nested map; the gateway middleware re-marshals it back to JSON before
// dispatch). Returns nil on empty.
func pickAny(in map[string]any, keys ...string) map[string]any {
	out := make(map[string]any, len(keys))
	for _, k := range keys {
		v, ok := in[k]
		if !ok || v == nil {
			continue
		}
		out[k] = v
	}
	if len(out) == 0 {
		return nil
	}
	return out
}
