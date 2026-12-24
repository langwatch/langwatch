// Package gatewayproxy implements the /go/proxy/v1/* OpenAI-shape
// pass-through that the LangWatch Prompt Playground uses today via the
// Python LiteLLM proxy. The Go side reads the `x-litellm-*` credential
// headers the TS app already sends, builds an in-process
// domain.Credential, and forwards the call to the gateway dispatcher.
//
// Three TS callsites talk to /proxy/v1/*:
//   - modules/model-provider/process/src/transport/api-rest/playground.api.ts
//   - langwatch/src/server/modelProviders/model.factory.ts
//   - modules/model-provider/process/src/services/model-provider-execution-handle.service.ts
//
// All three send the customer's provider credentials as
// `x-litellm-<field>` headers. This file owns the header → Credential
// mapping that lets nlpgo speak the same shape without LiteLLM.
package gatewayproxy

import (
	"errors"
	"net/http"
	"strings"

	"github.com/langwatch/langwatch/services/aigateway/domain"
	"github.com/langwatch/langwatch/services/nlpgo/adapters/litellm"
)

// Header names — case-insensitive on the wire (Go canonicalizes via
// http.Header.Get / textproto.CanonicalMIMEHeaderKey).
const (
	headerPrefix            = "x-litellm-"
	headerModel             = "x-litellm-model"
	headerCustomLLMProvider = "x-litellm-custom_llm_provider"

	// Provider-specific
	headerAPIKey       = "x-litellm-api_key"
	headerAPIBase      = "x-litellm-api_base"
	headerOrganization = "x-litellm-organization"
	headerAPIVersion   = "x-litellm-api_version"
	headerDeployment   = "x-litellm-deployment"

	headerAWSAccessKeyID     = "x-litellm-aws_access_key_id"
	headerAWSSecretAccessKey = "x-litellm-aws_secret_access_key"
	headerAWSSessionToken    = "x-litellm-aws_session_token"
	headerAWSRegion          = "x-litellm-aws_region_name"
	headerAWSRuntimeEndpoint = "x-litellm-aws_bedrock_runtime_endpoint"

	headerVertexCredentials = "x-litellm-vertex_credentials"
	headerVertexProject     = "x-litellm-vertex_project"
	headerVertexLocation    = "x-litellm-vertex_location"

	// Gemini's second door: present together, they mark an Agent Platform
	// credential and the gateway dispatches to aiplatform.googleapis.com
	// at the path they name. See
	// specs/model-providers/google-agent-platform.feature.
	headerGeminiProject  = "x-litellm-project_id"
	headerGeminiLocation = "x-litellm-region"

	headerExtraHeaders = "x-litellm-extra_headers"
	headerUseAzureGW   = "x-litellm-use_azure_gateway"
)

// ParseCredentialFromHeaders builds a domain.Credential from the
// x-litellm-* headers the TS app sends with /proxy/v1/* requests.
//
// Returns an ErrMissingProvider when neither x-litellm-model nor
// x-litellm-custom_llm_provider lets us infer the provider — without
// a provider the dispatcher can't route, and we'd rather surface a
// clear 400 to the caller than panic in the dispatcher chain.
func ParseCredentialFromHeaders(h http.Header) (domain.Credential, error) {
	model := h.Get(headerModel)
	customProvider := strings.ToLower(strings.TrimSpace(h.Get(headerCustomLLMProvider)))
	if namesOpenRouter(model, customProvider) {
		return openRouterCredential(h), nil
	}

	provider, ok := inferProvider(model, customProvider)
	if !ok {
		return domain.Credential{}, ErrMissingProvider
	}

	cred := domain.Credential{
		ID:         "playground-inline-" + string(provider),
		ProviderID: provider,
		Extra:      make(map[string]string),
	}

	// Only the provider shapes that ship credentials inline today are mapped;
	// others (e.g. ProviderVoyage) fall through with an empty Extra.
	switch provider {
	case domain.ProviderOpenAI, domain.ProviderAnthropic, domain.ProviderGemini,
		domain.ProviderXAI, domain.ProviderGroq, domain.ProviderCerebras,
		domain.ProviderMistral, domain.ProviderDeepSeek, domain.ProviderDoubleword:
		cred.APIKey = h.Get(headerAPIKey)
		if base := h.Get(headerAPIBase); base != "" {
			cred.Extra["api_base"] = base
		}
		if provider == domain.ProviderOpenAI {
			if org := h.Get(headerOrganization); org != "" {
				cred.Extra["organization"] = org
			}
		}
		if provider == domain.ProviderGemini {
			// Both or neither — one without the other names no door, and
			// the gateway's agent-platform detection requires the pair.
			project := h.Get(headerGeminiProject)
			location := h.Get(headerGeminiLocation)
			if project != "" && location != "" {
				cred.Extra["project_id"] = project
				cred.Extra["region"] = location
			}
		}
	case domain.ProviderAzure:
		cred.APIKey = h.Get(headerAPIKey)
		// api_base carries the Azure resource endpoint and is required for
		// routing; api_version is optional — when the provider has none
		// configured we leave the key unset so the adapter can fall back to
		// Bifrost's own default (an empty value here would defeat it). We
		// don't validate at this layer — let the provider adapter surface a
		// typed error if the customer has misconfigured.
		if base := h.Get(headerAPIBase); base != "" {
			cred.Extra["api_base"] = base
		}
		if ver := h.Get(headerAPIVersion); ver != "" {
			cred.Extra["api_version"] = ver
		}
		if extra := h.Get(headerExtraHeaders); extra != "" {
			cred.Extra["extra_headers"] = extra
		}
		if v := h.Get(headerUseAzureGW); v != "" {
			cred.Extra["use_azure_gateway"] = v
		}
		// The control plane forwards an explicit Azure deployment name (when
		// the deployment differs from the model id) as x-litellm-deployment.
		// WithDeploymentSelfMap below honors it; default is deployment == model.
		if dep := h.Get(headerDeployment); dep != "" {
			cred.Extra["deployment"] = dep
		}
	case domain.ProviderBedrock:
		// Bedrock uses AWS access keys, not api_key.
		cred.Extra["aws_access_key_id"] = h.Get(headerAWSAccessKeyID)
		cred.Extra["aws_secret_access_key"] = h.Get(headerAWSSecretAccessKey)
		if v := h.Get(headerAWSSessionToken); v != "" {
			cred.Extra["aws_session_token"] = v
		}
		if v := h.Get(headerAWSRegion); v != "" {
			cred.Extra["aws_region_name"] = v
		}
		if v := h.Get(headerAWSRuntimeEndpoint); v != "" {
			cred.Extra["aws_bedrock_runtime_endpoint"] = v
		}
	case domain.ProviderVertex:
		// Vertex: no api_key. Service-account JSON is inline, project
		// + location identify the GCP project.
		if v := h.Get(headerVertexCredentials); v != "" {
			cred.Extra["vertex_credentials"] = v
		}
		if v := h.Get(headerVertexProject); v != "" {
			cred.Extra["vertex_project"] = v
		}
		if v := h.Get(headerVertexLocation); v != "" {
			cred.Extra["vertex_location"] = v
		}
	default:
		// No inline credentials to map (see the comment above the switch).
	}

	// Populate the Azure / Bedrock / Vertex deployment map from the requested
	// model so Bifrost resolves a deployment on this path too. The sibling
	// dispatcheradapter path already does this; /go/proxy did not, so Azure
	// calls that cleared the endpoint check then failed deployment resolution
	// ("deployment not found for model X") (#5760).
	cred = domain.WithDeploymentSelfMap(cred, BareModel(model))

	return cred, nil
}

// namesOpenRouter reports whether the request is for an OpenRouter model,
// with the same precedence inferProvider gives the two headers.
func namesOpenRouter(model, customProvider string) bool {
	if _, ok := providerForPrefix(customProvider); ok {
		return false
	}
	if customProvider == "openrouter" {
		return true
	}
	i := strings.IndexByte(model, '/')
	return i > 0 && strings.EqualFold(model[:i], "openrouter")
}

// openRouterCredential is OpenRouter as an OpenAI-compatible endpoint, the
// way the engine's workflow path sends it (litellm.OpenRouterCredential).
func openRouterCredential(h http.Header) domain.Credential {
	fields := litellm.OpenRouterCredential(h.Get(headerAPIKey), h.Get(headerAPIBase))
	return domain.Credential{
		ID:         "playground-inline-openrouter",
		ProviderID: domain.ProviderOpenAI,
		APIKey:     fields["api_key"],
		Extra:      map[string]string{"api_base": fields["api_base"]},
	}
}

// ErrMissingProvider is returned when ParseCredentialFromHeaders can't
// figure out which provider should serve a request.
var ErrMissingProvider = errors.New("gatewayproxy: missing provider — supply x-litellm-model with provider prefix or x-litellm-custom_llm_provider")

// inferProvider derives the provider id from the explicit
// custom_llm_provider header, falling back to the model header's
// prefix (e.g. "openai/gpt-5-mini" → "openai"). Returns false when
// neither resolves.
func inferProvider(model, customProvider string) (domain.ProviderID, bool) {
	if customProvider != "" {
		if p, ok := providerForPrefix(customProvider); ok {
			return p, true
		}
	}
	if i := strings.IndexByte(model, '/'); i > 0 {
		return providerForPrefix(strings.ToLower(model[:i]))
	}
	return "", false
}

// providerForPrefix maps a TS-registry provider name (as it appears in
// model-id prefixes and the custom_llm_provider header, aliases
// included) to a routable domain provider.
func providerForPrefix(prefix string) (domain.ProviderID, bool) {
	switch prefix {
	case "openai":
		return domain.ProviderOpenAI, true
	case "anthropic":
		return domain.ProviderAnthropic, true
	case "azure", "azure_ai":
		return domain.ProviderAzure, true
	case "bedrock":
		return domain.ProviderBedrock, true
	case "vertex_ai", "vertex":
		return domain.ProviderVertex, true
	case "gemini", "google":
		return domain.ProviderGemini, true
	case "xai":
		return domain.ProviderXAI, true
	case "groq":
		return domain.ProviderGroq, true
	case "cerebras":
		return domain.ProviderCerebras, true
	case "mistral":
		return domain.ProviderMistral, true
	case "deepseek":
		return domain.ProviderDeepSeek, true
	case "doubleword":
		return domain.ProviderDoubleword, true
	}
	return "", false
}

// BareModel strips the langwatch-internal provider prefix so the
// downstream provider API sees just the bare model id (OpenAI 400s on
// "openai/gpt-5-mini", expects "gpt-5-mini").
func BareModel(model string) string {
	if i := strings.IndexByte(model, '/'); i > 0 {
		return model[i+1:]
	}
	return model
}
