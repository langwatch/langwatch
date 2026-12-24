package httpapi

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/tidwall/gjson"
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
	fault   Fault
	code    string
	status  int
	message string
	// reason is the provider's own words for a forwarded rejection, when its
	// body states something our message does not.
	reason string
	// raisedAt is the line that raised an error whose message was withheld.
	raisedAt string
	// refusal holds the facts of the provider's answer.
	refusal logsafe.Refusal
}

// logRequestError emits the single stable failure log line CloudWatch metric
// filters key on: msg="gateway_request_failed" with fault/code/status fields,
// plus the calling identity when the request was authenticated.
// Its texts must have passed the checks of pkg/logsafe.
func logRequestError(logger *zap.Logger, ctx context.Context, failure requestError) {
	fields := []zap.Field{
		zap.String("fault", string(failure.fault)),
		zap.String("code", failure.code),
		zap.String("message", failure.message),
	}
	if failure.status > 0 {
		fields = append(fields, zap.Int("status", failure.status))
	}
	if failure.reason != "" {
		fields = append(fields, zap.String("upstream_reason", failure.reason))
	}
	if failure.raisedAt != "" {
		fields = append(fields, zap.String("raised_at", failure.raisedAt))
	}
	if id := httpmiddleware.GetRequestID(ctx); id != "" {
		fields = append(fields, zap.String("request_id", id))
	}
	fields = append(fields, failure.refusal.LogFields(logsafe.From(ctx))...)
	if bundle := BundleFromContext(ctx); bundle != nil {
		fields = append(fields,
			zap.String("project_id", bundle.ProjectID),
			zap.String("organization_id", bundle.OrganizationID),
			zap.String("virtual_key_id", bundle.VirtualKeyID),
		)
	}
	logger.Log(failure.fault.level(), "gateway_request_failed", fields...)
}

// handledCause reads the underlying error a handled error was built from, for
// the operator's half of the log line. The customer-facing message states what
// happened and what to do; the cause states WHY, and only one of the two can be
// both actionable and safe to show a customer.
//
// This closes the hole that made a production Vertex failure undiagnosable:
// Bifrost splits a failure into a category ("error creating auth token source")
// and a wrapped cause ("failed to parse auth credentials JSON: ..."), the
// gateway carried only the category, and the category is the same string for
// six different credential problems with different fixes.
//
// Capped, and read from an error whose reasons repeat nothing of the request.
func handledCause(message string, e herr.E) string {
	for _, reason := range e.Reasons {
		if reason == nil {
			continue
		}
		text := cappedReason(reason.Error())
		if text == "" || strings.Contains(message, text) {
			continue
		}
		return text
	}
	return ""
}

// upstreamReasonLimit caps the reason field: long enough for any provider's
// rejection sentence, short enough that a provider answering at length cannot
// take the log line over.
const upstreamReasonLimit = 256

// upstreamReason reads the provider's own explanation out of a forwarded error
// body. Providers state it in different places: OpenAI and Anthropic use
// error.message, the codex backend answers "detail", several others use a bare
// message or a plain error string. Each of those is a field the provider wrote
// to explain itself, which is what the operator needs.
//
// A body in none of those shapes is described, never quoted. An HTML edge page
// or a plain-text rejection can reflect the request that caused it, so quoting
// it would put a prompt, a key or personal data on a log line. The status, the
// code and the size still say who answered and that we could not read it.
func upstreamReason(body []byte) string {
	for _, path := range []string{"error.message", "detail", "message", "error"} {
		if value := gjson.GetBytes(body, path); value.Type == gjson.String && value.Str != "" {
			return cappedReason(value.Str)
		}
	}
	return unreadableReason(body)
}

// unreadableReason states that a body carried no reason we can read, and how
// big it was, with nothing of the body itself.
func unreadableReason(body []byte) string {
	size := len(bytes.TrimSpace(body))
	if size == 0 {
		return ""
	}
	return fmt.Sprintf("unrecognized upstream body, %d bytes", size)
}

// unstatedReason is upstreamReason minus what the message already says, so a
// provider whose words we forwarded as the message is not quoted twice.
func unstatedReason(message string, body []byte) string {
	reason := upstreamReason(body)
	if reason == "" || strings.Contains(message, reason) {
		return ""
	}
	return reason
}

func cappedReason(text string) string {
	text = strings.TrimSpace(text)
	if len(text) <= upstreamReasonLimit {
		return text
	}
	const ellipsis = "..."
	return strings.ToValidUTF8(text[:upstreamReasonLimit-len(ellipsis)], "") + ellipsis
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
	content := logsafe.From(ctx)
	var ue *domain.UpstreamError
	if errors.As(err, &ue) {
		status := ue.StatusCode
		if status <= 0 {
			status = http.StatusBadGateway
		}
		refusal := ue.LogRefusal()
		refusal.Model = requestedModel(ctx)
		message := content.Provider(status, ue.Message)
		logRequestError(logger, ctx, requestError{
			fault:   faultForUpstreamStatus(ue.StatusCode),
			code:    "upstream_error",
			status:  status,
			message: message,
			reason:  loggedReason(content, status, ue),
			refusal: refusal,
		})
		return
	}
	var e herr.E
	if errors.As(err, &e) {
		logged := content.Handled(e)
		msg, _ := logged.Meta["message"].(string)
		raisedAt := ""
		if logsafe.IsWithheld(msg) {
			raisedAt = logsafe.RaisedAt(e)
		}
		logRequestError(logger, ctx, requestError{
			fault:    faultForCode(e.Code),
			code:     e.Code.String(),
			message:  msg,
			reason:   handledCause(msg, logged),
			raisedAt: raisedAt,
			refusal:  handledRefusal(ctx, e),
		})
		recordClientReject(ctx, e.Code)
		return
	}
	logRequestError(logger, ctx, requestError{
		fault:   FaultPlatform,
		code:    "unhandled",
		message: content.Cause(err),
		refusal: logsafe.Refusal{Model: requestedModel(ctx)},
	})
}

// loggedReason is unstatedReason for a log line. The size of a body we cannot
// read quotes nothing, so it stays whatever the status.
func loggedReason(content *logsafe.Content, status int, ue *domain.UpstreamError) string {
	reason := unstatedReason(ue.Message, ue.Body)
	if reason == unreadableReason(ue.Body) {
		return reason
	}
	return content.Provider(status, reason)
}

// handledRefusal reads the provider and the model a handled error names, and
// the facts of a provider's answer when one is the reason for it.
func handledRefusal(ctx context.Context, e herr.E) logsafe.Refusal {
	var refusal logsafe.Refusal
	var refuser logsafe.Refuser
	if errors.As(e, &refuser) {
		refusal = refuser.LogRefusal()
	}
	if provider, ok := e.Meta["provider"].(string); ok && refusal.Provider == "" {
		refusal.Provider = provider
	}
	refusal.Model, _ = e.Meta["model"].(string)
	if refusal.Model == "" {
		refusal.Model = requestedModel(ctx)
	}
	return refusal
}

// requestedModel is the model the caller named, for a failure that names none.
func requestedModel(ctx context.Context) string {
	return logsafe.From(ctx).Model()
}
