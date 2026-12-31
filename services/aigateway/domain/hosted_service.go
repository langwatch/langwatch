package domain

import "slices"

// HostedServiceOperation names one call a hosted service answers. The value is
// the last path segment of the control plane route that serves it.
type HostedServiceOperation string

const (
	// HostedInstantEvalsClassify judges one text against its questions.
	HostedInstantEvalsClassify HostedServiceOperation = "instant-evals-classify"
	// HostedUsage reads what the caller spent against its cap.
	HostedUsage HostedServiceOperation = "usage"
	// HostedBudget changes the cap a license set on itself.
	HostedBudget HostedServiceOperation = "budget"
	// HostedModelsSystemOne answers questions about a text on a LangWatch model.
	HostedModelsSystemOne HostedServiceOperation = "systemone"
	// HostedModelsDecisions answers an OpenAI Decisions call on a LangWatch model.
	HostedModelsDecisions HostedServiceOperation = "decisions"
	// HostedModelsPIIDetect finds the personal data in a text.
	HostedModelsPIIDetect HostedServiceOperation = "pii-detect"
	// HostedModelsPIIRedact masks the personal data in a text.
	HostedModelsPIIRedact HostedServiceOperation = "pii-redact"
	// HostedModelsChat answers an OpenAI chat completion on a LangWatch model.
	HostedModelsChat HostedServiceOperation = "chat"
	// HostedModelsResponses answers an OpenAI Responses call on a LangWatch model.
	HostedModelsResponses HostedServiceOperation = "responses"
)

// LangWatchModels reports whether the operation is one of LangWatch's own
// models, answered by the models door rather than the connect door.
func (o HostedServiceOperation) LangWatchModels() bool {
	switch o {
	case HostedModelsSystemOne, HostedModelsDecisions, HostedModelsPIIDetect, HostedModelsPIIRedact,
		HostedModelsChat, HostedModelsResponses:
		return true
	case HostedInstantEvalsClassify, HostedUsage, HostedBudget:
		return false
	}
	return false
}

// HostedServiceRequest is one call to a hosted service, with the identity the
// gateway resolved for the caller. The control plane trusts these fields
// because the channel is signed; nothing the caller sent can set them.
type HostedServiceRequest struct {
	Operation      HostedServiceOperation
	VirtualKeyID   string
	OrganizationID string
	ProjectID      string
	// APIKeyID is the LangWatch API key behind a project's managed key, "" for
	// a virtual key: it tells the control plane whose key this is.
	APIKeyID string
	// Body is the caller's JSON, passed through unread.
	Body []byte
}

// HostedServiceResponse is the control plane's answer, relayed as it came.
type HostedServiceResponse struct {
	StatusCode int
	Body       []byte
	// Route is the door's x-langwatch-route header, "" when it sent none.
	Route string
}

// HostedModel is one LangWatch model a LangWatch key may call, with its price.
type HostedModel struct {
	ID      string
	Aliases []string
	OwnedBy string
	Pricing HostedModelPricing
}

// HostedModel finds the LangWatch model a key may call under name, its id or
// one of its aliases.
func (c BundleConfig) HostedModel(name string) (HostedModel, bool) {
	for i := range c.HostedModels {
		if m := c.HostedModels[i]; m.ID == name || slices.Contains(m.Aliases, name) {
			return m, true
		}
	}
	return HostedModel{}, false
}

// HostedModelPricing is a listed price: per token, or per character. An
// average price names the route pricing version its average came from.
type HostedModelPricing struct {
	InputPer1MTokensUSD  *float64
	OutputPer1MTokensUSD *float64
	Per1MCharactersUSD   *float64
	IsAverage            bool
	PricingVersion       string
	// Tiers are the listed steps by input size, first one first; InputPer1MTokensUSD is the first.
	Tiers []HostedModelPriceTier
}

// HostedModelPriceTier is one listed step of a tiered price: below an input size, or from a day.
type HostedModelPriceTier struct {
	// BelowInputTokens is nil on the last step, which has no upper bound.
	BelowInputTokens    *int
	InputPer1MTokensUSD float64
	PricingVersion      string
	// ChargedFrom is the day (YYYY-MM-DD) calls start to be charged this step, "" when already.
	ChargedFrom string
}
