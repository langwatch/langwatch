package domain

import "github.com/langwatch/langwatch/pkg/logsafe"

// The gateway writes the text of these itself, about a call that never carried
// content to a provider, so a log line keeps it whatever the request says.
// Left out are the codes whose text can come from a guardrail, a policy match,
// a body parser or a provider.
func init() {
	logsafe.RegisterOwnWording(
		ErrInvalidAPIKey, ErrBudgetExceeded, ErrCreditsRequired, ErrCreditsExhausted,
		ErrEndUserRequired, ErrRateLimited, ErrGuardrailUpstreamUnavailable,
		ErrModelNotAllowed, ErrModelNotRecognized, ErrMissingModel, ErrProviderNotBound,
		ErrProviderCredentialInvalid, ErrProviderConfigInvalid, ErrProviderConnectionFailed,
		ErrProviderTimeout, ErrRequestAbandoned, ErrPayloadTooLarge, ErrCircuitOpen,
		ErrKeyRevoked, ErrKeyDisabled, ErrKeyExpired, ErrAuthUpstream,
		ErrConnectInstanceRequired, ErrConnectLicenseNotRegistered, ErrConnectLicenseRevoked,
		ErrConnectLicenseExpired, ErrConnectWrongInstance, ErrConnectCredentialPending,
		ErrConnectServiceNotEntitled, ErrHostedServiceUnavailable, ErrOperationUnsupported,
		ErrPermissionDenied, ErrProjectRequired, ErrNoProviderConfigured, ErrCodexSessionExpired,
		ErrRealtimeSessionLimit, ErrRealtimeRegistryUnavailable,
	)
}
