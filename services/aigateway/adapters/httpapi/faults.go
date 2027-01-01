package httpapi

import (
	"context"
	"errors"
	"net/http"

	"go.uber.org/zap"
	"go.uber.org/zap/zapcore"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/pkg/httpmiddleware"
	"github.com/langwatch/langwatch/pkg/logsafe"
	"github.com/langwatch/langwatch/services/aigateway/adapters/gatewaymetrics"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Fault attributes a failed request to who it is on, so operators can alert
// on error increases and tell customer-caused failures apart from platform
// problems. Customer faults are still logged (at info) because a spike in
// them can be a false flag for a platform problem.
type Fault string

const (
	// FaultCustomer is caused by the caller: out of credits, invalid key,
	// bad request, model not allowed, payload too large.
	FaultCustomer Fault = "customer"
	// FaultProvider is an upstream LLM provider failure or timeout. A spike
	// here can also mean a gateway misconfiguration (e.g. a too-low timeout),
	// so it warrants a look even though the proximate failure is upstream.
	FaultProvider Fault = "provider"
	// FaultPlatform is our bug or infrastructure problem.
	FaultPlatform Fault = "platform"
)

// level maps fault attribution to log severity: customer→info,
// provider→warn, platform→error.
func (f Fault) level() zapcore.Level {
	switch f {
	case FaultCustomer:
		return zapcore.InfoLevel
	case FaultProvider:
		return zapcore.WarnLevel
	default:
		return zapcore.ErrorLevel
	}
}

// faultForUpstreamStatus attributes a provider's HTTP response status:
// 4xx means the provider rejected this caller (their key, their credits,
// their request), 5xx or no status (transport failure / timeout) means the
// provider side failed.
func faultForUpstreamStatus(status int) Fault {
	if status >= 400 && status < 500 {
		return FaultCustomer
	}
	return FaultProvider
}

// faultForCode attributes the gateway's own error codes.
//
// Every code the gateway AUTHORS belongs in one of the two named cases. The
// default is for codes that genuinely are our problem, so a customer-caused
// code left out of the list here does not read as unattributed — it reads as
// a platform incident, at error level, on the one log line operators alert
// on. That is the trap ErrCodexSessionExpired fell into when it stopped
// being a forwarded provider 401 and became a handled error of our own:
// faultForUpstreamStatus had been answering "customer" for it by reading the
// status off the response it no longer has.
func faultForCode(code herr.Code) Fault {
	switch code {
	case domain.ErrInvalidAPIKey, domain.ErrBudgetExceeded, domain.ErrCreditsRequired,
		domain.ErrCreditsExhausted, domain.ErrRateLimited,
		domain.ErrGuardrailBlocked, domain.ErrPolicyViolation, domain.ErrModelNotAllowed,
		domain.ErrOperationUnsupported, domain.ErrPermissionDenied, domain.ErrProjectRequired,
		domain.ErrProviderNotBound, domain.ErrModelNotRecognized,
		domain.ErrPayloadTooLarge, domain.ErrBadRequest, domain.ErrMissingModel, domain.ErrNotFound,
		domain.ErrKeyRevoked, domain.ErrKeyDisabled, domain.ErrKeyExpired,
		// A refused license token is fixed from the install's side: send the
		// instance id, renew the license, or ask for the binding to be reset.
		domain.ErrConnectInstanceRequired, domain.ErrConnectLicenseNotRegistered,
		domain.ErrConnectLicenseRevoked, domain.ErrConnectLicenseExpired,
		domain.ErrConnectWrongInstance,
		// The license is live; the service it asked for is outside the
		// contract. Only the customer can widen that.
		domain.ErrConnectServiceNotEntitled,
		domain.ErrNoProviderConfigured,
		domain.ErrEndUserRequired,
		// The customer's own OpenAI sign-in died and only they can restore it,
		// so it is their fault in the only sense this attribution means: whose
		// action fixes it. Counted per key too, which is what shows an
		// operator a key wedged in a re-authenticate loop.
		domain.ErrCodexSessionExpired,
		// The three terminal provider-setup failures. "Whose action fixes it"
		// is the only question this attribution asks, and the answer for all
		// three is the customer: re-paste the credential, or declare the model
		// on the key. Reading them as provider faults — which is what they did
		// while they wore provider_timeout — put a settings mistake on the warn
		// line operators watch for provider outages, and left the customer
		// looking at a provider status page for something only they can change.
		domain.ErrProviderCredentialInvalid, domain.ErrProviderCredentialRejected,
		domain.ErrProviderConfigInvalid:
		return FaultCustomer
	case domain.ErrProviderError, domain.ErrProviderTimeout,
		domain.ErrProviderConnectionFailed,
		domain.ErrChainExhausted, domain.ErrCircuitOpen:
		return FaultProvider
	case domain.ErrRequestAbandoned:
		// Nobody's fault, and nothing to page for: the caller left. Info level,
		// the same as a customer fault, but deliberately not counted as a
		// client rejection — see recordClientReject.
		return FaultCustomer
	default:
		// internal_error, auth_upstream_unavailable, anything unrecognized.
		return FaultPlatform
	}
}

// requestError is one failure, as the log line states it.
type requestError struct {
	fault  Fault
	code   string
	status int
	// cause states the error behind the failure, in codes and types.
	cause string
	// raisedAt is the line of ours that raised the error, which names the
	// message the caller read.
	raisedAt string
	// refusal holds the facts of the provider's answer.
	refusal logsafe.Refusal
}

// logRequestError emits the single stable failure log line CloudWatch metric
// filters key on: msg="gateway_request_failed" with fault/code/status fields,
// plus the calling identity when the request was authenticated. It holds no
// text of an error: see pkg/logsafe.
func logRequestError(logger *zap.Logger, ctx context.Context, failure requestError) {
	fields := []zap.Field{
		zap.String("fault", string(failure.fault)),
		zap.String("code", failure.code),
	}
	if failure.status > 0 {
		fields = append(fields, zap.Int("status", failure.status))
	}
	if failure.cause != "" {
		fields = append(fields, zap.String("cause", failure.cause))
	}
	if failure.raisedAt != "" {
		fields = append(fields, zap.String("raised_at", failure.raisedAt))
	}
	if id := httpmiddleware.GetRequestID(ctx); id != "" {
		fields = append(fields, zap.String("request_id", id))
	}
	// The credential's provider, as the access log names it. The adapter's name
	// for it can be another: OpenAI with its own base URL is sent as vLLM.
	if provider := httpmiddleware.AccessLogValue(ctx, "provider"); provider != "" {
		failure.refusal.Provider = provider
	}
	fields = append(fields, failure.refusal.LogFields()...)
	if bundle := BundleFromContext(ctx); bundle != nil {
		fields = append(fields,
			zap.String("project_id", bundle.ProjectID),
			zap.String("organization_id", bundle.OrganizationID),
			zap.String("virtual_key_id", bundle.VirtualKeyID),
		)
	}
	// Whose account was refused: a platform credential is LangWatch's own even
	// when a customer's organization made the call.
	if credentialID := httpmiddleware.AccessLogValue(ctx, "credential_id"); credentialID != "" {
		fields = append(fields, zap.String("credential_id", credentialID))
	}
	logger.Log(failure.fault.level(), "gateway_request_failed", fields...)
}

// handledRefusal reads the provider and the model a handled error names, and
// the facts of a provider's answer when one is the reason for it.
func handledRefusal(e herr.E) logsafe.Refusal {
	var refusal logsafe.Refusal
	var refuser logsafe.Refuser
	if errors.As(e, &refuser) {
		refusal = refuser.LogRefusal()
	}
	if provider, ok := e.Meta["provider"].(string); ok && refusal.Provider == "" {
		refusal.Provider = provider
	}
	if model, ok := e.Meta["model"].(string); ok && refusal.Model == "" {
		refusal.Model = model
	}
	return refusal
}

// recordClientReject counts a rejection the GATEWAY issued against the caller.
//
// Scoped to faultForCode deliberately, with two exclusions on top of that.
// faultForUpstreamStatus also answers FaultCustomer, for any provider 4xx, so
// counting every customer fault would put every OpenAI 429 and Anthropic 402
// on a counter named "client rejects". A provider having a bad hour would
// then read as clients looping on malformed bodies, for keys doing nothing
// wrong, and the per-key alert this metric exists for would be muted with the
// real signal inside it. Provider rejections are already carried by
// gateway_provider_attempts_total.
//
// domain.ErrRateLimited is excluded too, for the same "keys doing nothing
// wrong" reason: a key legitimately sustained at its RPM/RPD ceiling would
// pin this counter and mute the alert it exists for, and that rejection is
// already carried by gateway_rate_limit_denied_total.
func recordClientReject(ctx context.Context, code herr.Code) {
	// domain.ErrRequestAbandoned is excluded alongside the rate limit: the
	// caller disconnecting is not a rejection the gateway issued, and a client
	// on a flaky network would otherwise read as one looping on bad bodies.
	if faultForCode(code) != FaultCustomer ||
		code == domain.ErrRateLimited || code == domain.ErrRequestAbandoned {
		return
	}
	virtualKeyID := ""
	if bundle := BundleFromContext(ctx); bundle != nil {
		virtualKeyID = bundle.VirtualKeyID
	}
	gatewaymetrics.RecorderFromContext(ctx).RecordClientReject(code.String(), virtualKeyID)
}

// logWriteError classifies err and logs it; the single logging choke point
// for every error response the gateway writes (writeError).
func logWriteError(logger *zap.Logger, ctx context.Context, err error) {
	var ue *domain.UpstreamError
	if errors.As(err, &ue) {
		status := ue.StatusCode
		if status <= 0 {
			status = http.StatusBadGateway
		}
		logRequestError(logger, ctx, requestError{
			fault:   faultForUpstreamStatus(ue.StatusCode),
			code:    "upstream_error",
			status:  status,
			refusal: ue.LogRefusal(),
		})
		return
	}
	var e herr.E
	if errors.As(err, &e) {
		failure := requestError{
			fault:    faultForCode(e.Code),
			code:     e.Code.String(),
			raisedAt: logsafe.RaisedAt(e),
			refusal:  handledRefusal(e),
		}
		if len(e.Reasons) > 0 {
			failure.cause = logsafe.Cause(e.Reasons[0])
		}
		logRequestError(logger, ctx, failure)
		recordClientReject(ctx, e.Code)
		return
	}
	logRequestError(logger, ctx, requestError{
		fault: FaultPlatform,
		code:  "unhandled",
		cause: logsafe.Cause(err),
	})
}
