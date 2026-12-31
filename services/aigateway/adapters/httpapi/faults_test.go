package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"syscall"
	"testing"

	"github.com/prometheus/client_golang/prometheus/testutil"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.opentelemetry.io/otel"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/sdk/trace/tracetest"
	"go.uber.org/zap"
	"go.uber.org/zap/zapcore"
	"go.uber.org/zap/zaptest/observer"

	"github.com/langwatch/langwatch/pkg/clog"
	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/pkg/httpmiddleware"
	"github.com/langwatch/langwatch/services/aigateway/adapters/controlplane"
	"github.com/langwatch/langwatch/services/aigateway/adapters/gatewaymetrics"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

func observedWriteError(t *testing.T, ctx context.Context, err error) *observer.ObservedLogs {
	t.Helper()
	_, logs := observedWriteErrorResponse(t, ctx, err)
	return logs
}

// observedWriteErrorResponse is observedWriteError's sibling for callers that
// also need to assert on the response writeError actually produced, not just
// what it logged.
func observedWriteErrorResponse(t *testing.T, ctx context.Context, err error) (*httptest.ResponseRecorder, *observer.ObservedLogs) {
	t.Helper()
	core, logs := observer.New(zapcore.DebugLevel)
	w := httptest.NewRecorder()
	writeError(zap.New(core), w, ctx, err)
	return w, logs
}

func requireSingleFailureLog(t *testing.T, logs *observer.ObservedLogs) observer.LoggedEntry {
	t.Helper()
	entries := logs.FilterMessage("gateway_request_failed").All()
	require.Len(t, entries, 1)
	return entries[0]
}

// @scenario "A provider error response is logged with provider fault"
func TestWriteErrorLogsUpstreamServerErrorAsProviderFault(t *testing.T) {
	logs := observedWriteError(t, context.Background(), &domain.UpstreamError{
		StatusCode: 504,
		Message:    "request timed out (default is 30 seconds)",
	})
	entry := requireSingleFailureLog(t, logs)
	assert.Equal(t, zapcore.WarnLevel, entry.Level)
	fields := entry.ContextMap()
	assert.Equal(t, "provider", fields["fault"])
	assert.Equal(t, "upstream_error", fields["code"])
	assert.Equal(t, int64(504), fields["status"])
	assert.Equal(t, int64(len("request timed out (default is 30 seconds)")), fields["provider_text_length"])
}

// @scenario "A customer-caused provider rejection is logged with customer fault"
func TestWriteErrorLogsUpstreamRejectionAsCustomerFault(t *testing.T) {
	logs := observedWriteError(t, context.Background(), &domain.UpstreamError{
		StatusCode: 402,
		Message:    "credit balance too low",
	})
	entry := requireSingleFailureLog(t, logs)
	assert.Equal(t, zapcore.InfoLevel, entry.Level)
	assert.Equal(t, "customer", entry.ContextMap()["fault"])
}

// @scenario "A forwarded provider rejection names the provider's own reason"
func TestWriteErrorNamesTheRefusedParameterInEveryShapeProvidersUse(t *testing.T) {
	request := httptest.NewRequest(http.MethodPost, "/", nil)
	httpmiddleware.RequestID(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) { request = r })).
		ServeHTTP(httptest.NewRecorder(), request)
	bodies := map[string]string{
		"openai and anthropic": `{"error":{"type":"invalid_request_error","message":"Unsupported parameter: prompt_cache_retention"}}`,
		"the codex backend":    `{"detail":"Unsupported parameter: prompt_cache_retention"}`,
		"a named field":        `{"error":{"message":"not supported","param":"prompt_cache_retention"}}`,
	}
	for name, body := range bodies {
		t.Run(name, func(t *testing.T) {
			fields := requireSingleFailureLog(t, observedWriteError(t, request.Context(), &domain.UpstreamError{
				StatusCode: 400, Provider: "codex", Model: "gpt-5-codex", Body: []byte(body),
			})).ContextMap()
			assert.Equal(t, []any{"prompt_cache_retention"}, fields["provider_named_params"])
			assert.Equal(t, int64(400), fields["status"])
			assert.Equal(t, "codex", fields["provider"])
			assert.Equal(t, "gpt-5-codex", fields["model"])
			assert.Equal(t, int64(len(body)), fields["provider_text_length"])
			assert.NotEmpty(t, fields["request_id"])
		})
	}
}

// promptMarker is short on purpose: no length of private text is safe to log.
const promptMarker = "zq7marka"

// @scenario "A refusal that quotes the prompt is logged without it and answered with it"
func TestWriteErrorNeverLogsThePrompt(t *testing.T) {
	quoting := "Invalid input: " + promptMarker
	body := []byte(`{"error":{"message":"` + quoting + `","type":"invalid_request_error","code":"bad_input"}}`)
	refusal := func(status int, body []byte) error {
		return &domain.UpstreamError{
			StatusCode: status, Message: quoting, Body: body, Provider: "openai", Model: "gpt-5-mini",
			ErrorType: "invalid_request_error", ErrorCode: "bad_input",
		}
	}
	bg := context.Background()
	cases := map[string]error{
		"a refused request":       refusal(400, body),
		"a rate limit":            refusal(429, body),
		"a refusal with no body":  refusal(400, nil),
		"a page that reflects it": refusal(403, []byte("<html>"+quoting+"</html>")),
		"a guardrail's sentence":  herr.New(bg, domain.ErrGuardrailBlocked, herr.M{"message": quoting}),
		"an unknown model":        herr.New(bg, domain.ErrModelNotRecognized, herr.M{"message": quoting}),
		"a provider error":        herr.New(bg, domain.ErrProviderError, herr.M{"reason": quoting, "provider": "openai"}),
		"a wrapped provider text": herr.New(bg, domain.ErrInternal, nil, errors.New(quoting)),
		"an unexpected error":     errors.New(quoting),
	}
	for name, err := range cases {
		t.Run(name, func(t *testing.T) {
			core, requestLogs := observer.New(zapcore.DebugLevel)
			var failures *observer.ObservedLogs
			spans := tracetest.NewSpanRecorder()
			otel.SetTracerProvider(sdktrace.NewTracerProvider(sdktrace.WithSpanProcessor(spans)))
			w := httptest.NewRecorder()
			httpmiddleware.Tracing("test")(httpmiddleware.Telemetry()(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var failureCore zapcore.Core
				failureCore, failures = observer.New(zapcore.DebugLevel)
				writeError(zap.New(failureCore), w, r.Context(), err)
			}))).ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/", nil).WithContext(clog.Set(bg, zap.New(core))))

			fields := requireSingleFailureLog(t, failures).ContextMap()
			assert.NotContains(t, fmt.Sprint(fields), promptMarker)
			completed := requestLogs.FilterMessage("request_completed").All()
			require.Len(t, completed, 1)
			assert.NotContains(t, fmt.Sprint(completed[0].ContextMap()), promptMarker)
			require.Len(t, spans.Ended(), 1)
			assert.NotContains(t, fmt.Sprint(spans.Ended()[0].Events()), promptMarker)

			var ue *domain.UpstreamError
			if errors.As(err, &ue) {
				assert.Equal(t, "openai", fields["provider"])
				assert.Equal(t, "gpt-5-mini", fields["model"])
				assert.Equal(t, "invalid_request_error", fields["provider_error_type"])
				assert.Equal(t, "bad_input", fields["provider_error_code"])
				assert.Contains(t, w.Body.String(), promptMarker, "the caller still reads the provider's answer")
			}
		})
	}

	t.Run("and the caller reads the guardrail's sentence", func(t *testing.T) {
		w, _ := observedWriteErrorResponse(t, bg, cases["a guardrail's sentence"])
		assert.Contains(t, w.Body.String(), promptMarker)
	})
}

// @scenario "A gateway-classified error is logged by its error code"
func TestWriteErrorLogsHerrCodesWithTheirFault(t *testing.T) {
	cases := []struct {
		code  herr.Code
		fault string
		level zapcore.Level
	}{
		{domain.ErrBudgetExceeded, "customer", zapcore.InfoLevel},
		{domain.ErrProviderTimeout, "provider", zapcore.WarnLevel},
		{domain.ErrInternal, "platform", zapcore.ErrorLevel},
		// A settings mistake is the customer's to fix, and reading it as a
		// provider fault put it on the warn line operators watch for provider
		// outages while sending the customer to a provider status page.
		{domain.ErrProviderCredentialInvalid, "customer", zapcore.InfoLevel},
		{domain.ErrProviderConfigInvalid, "customer", zapcore.InfoLevel},
		{domain.ErrProviderCredentialRejected, "customer", zapcore.InfoLevel},
		// The host never answered — that one really is the provider's.
		{domain.ErrProviderConnectionFailed, "provider", zapcore.WarnLevel},
		// Nobody's fault. Attributed to the customer because that is where the
		// action was (they left), and kept at info so a client on a flaky
		// network never reaches the line operators watch.
		{domain.ErrRequestAbandoned, "customer", zapcore.InfoLevel},
	}
	for _, tc := range cases {
		logs := observedWriteError(t, context.Background(),
			herr.New(context.Background(), tc.code, herr.M{"message": "boom"}))
		entry := requireSingleFailureLog(t, logs)
		assert.Equal(t, tc.level, entry.Level, "code %s", tc.code)
		fields := entry.ContextMap()
		assert.Equal(t, tc.fault, fields["fault"], "code %s", tc.code)
		assert.Equal(t, tc.code.String(), fields["code"])
	}
}

// @scenario "A gateway-classified error is logged by its error code"
func TestWriteErrorStatesWhatAHandledErrorWasBuiltFrom(t *testing.T) {
	err := herr.New(context.Background(), domain.ErrProviderConnectionFailed,
		herr.M{"message": "could not reach the provider"},
		fmt.Errorf("dial %s: %w", promptMarker, syscall.ECONNREFUSED))

	fields := requireSingleFailureLog(t, observedWriteError(t, context.Background(), err)).ContextMap()

	assert.Contains(t, fields["cause"], "connection refused")
	assert.NotContains(t, fields["cause"], promptMarker)
	assert.Contains(t, fields["raised_at"], "faults_test.go:")
}

// @scenario "An unexpected error is logged with platform fault"
func TestWriteErrorLogsUnhandledAsPlatformFault(t *testing.T) {
	logs := observedWriteError(t, context.Background(), errors.New("nil pointer somewhere"))
	entry := requireSingleFailureLog(t, logs)
	assert.Equal(t, zapcore.ErrorLevel, entry.Level)
	assert.Equal(t, "platform", entry.ContextMap()["fault"])
}

// meteredContext seeds a recorder the way gatewaymetrics.Middleware does for
// a live request, plus the bundle identity an authenticated call carries.
func meteredContext(rec *gatewaymetrics.Recorder, virtualKeyID string) context.Context {
	ctx := context.WithValue(context.Background(), bundleCtxKey{}, &domain.Bundle{
		ProjectID:      "project_x",
		OrganizationID: "org_y",
		VirtualKeyID:   virtualKeyID,
	})
	return gatewaymetrics.ContextWithRecorder(ctx, rec)
}

// clientRejects reads one client-rejection series back off a real scrape of
// the recorder, which is the only view an operator's alert ever gets. Counters
// are whole numbers, so the value is returned as an int: it keeps the
// assertions exact instead of approximate, and "this counter did not move" is
// a comparison against zero that an epsilon check cannot express.
func clientRejects(t *testing.T, rec *gatewaymetrics.Recorder, code, vkID string) int {
	t.Helper()
	w := httptest.NewRecorder()
	rec.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	require.Equal(t, http.StatusOK, w.Code)

	prefix := fmt.Sprintf("gateway_client_rejects_total{code=%q,vk_id=%q} ", code, vkID)
	for _, line := range strings.Split(w.Body.String(), "\n") {
		if value, ok := strings.CutPrefix(line, prefix); ok {
			parsed, err := strconv.ParseFloat(strings.TrimSpace(value), 64)
			require.NoError(t, err)
			return int(parsed)
		}
	}
	return 0
}

// clientRejectSeries is how many distinct series the counter has minted, which
// is the cardinality claim the label set makes.
func clientRejectSeries(t *testing.T, rec *gatewaymetrics.Recorder) int {
	t.Helper()
	count, err := testutil.GatherAndCount(rec.Registry(), "gateway_client_rejects_total")
	require.NoError(t, err)
	return count
}

// @scenario "A customer-fault rejection is counted against the key that sent it"
func TestWriteErrorCountsCustomerRejectionsPerVirtualKey(t *testing.T) {
	rec := gatewaymetrics.New()
	ctx := meteredContext(rec, "vk_flooder")

	cases := []struct {
		name string
		err  error
		code string
	}{
		{"a request with no model", herr.New(context.Background(), domain.ErrMissingModel, herr.M{"message": "choose a model"}), "missing_model"},
		{"a model the key may not use", herr.New(context.Background(), domain.ErrModelNotAllowed, herr.M{"message": "nope"}), "model_not_allowed"},
		{"a payload past the ceiling", herr.New(context.Background(), domain.ErrPayloadTooLarge, herr.M{"message": "too big"}), "payload_too_large"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			before := clientRejects(t, rec, tc.code, "vk_flooder")
			observedWriteError(t, ctx, tc.err)
			assert.Equal(t, before+1, clientRejects(t, rec, tc.code, "vk_flooder"))
		})
	}

	// The flood this metric exists for is one key repeating one code, which
	// has to accumulate on a single series rather than mint one per request.
	for range 5 {
		observedWriteError(t, ctx, herr.New(context.Background(), domain.ErrMissingModel, herr.M{"message": "choose a model"}))
	}
	assert.Equal(t, 6, clientRejects(t, rec, "missing_model", "vk_flooder"))
	assert.Equal(t, 3, clientRejectSeries(t, rec), "one series per code, not per request")
}

// @scenario "A customer-caused failure the gateway authors keeps its customer fault"
func TestWriteErrorKeepsCustomerFaultWhenTheGatewayAuthorsTheRejection(t *testing.T) {
	// codex_session_expired stopped being a forwarded provider 401 and became
	// a handled error the gateway writes itself. faultForUpstreamStatus had
	// been reading "customer" off that response's status; with no response to
	// read, the code has to carry the attribution. Left out of faultForCode it
	// does not merely go unattributed — it lands on the platform-fault error
	// line operators page on, for a customer signing in again.
	rec := gatewaymetrics.New()
	logs := observedWriteError(t, meteredContext(rec, "vk_signed_out"),
		herr.New(context.Background(), domain.ErrCodexSessionExpired,
			herr.M{"message": "Your OpenAI session expired."}))

	entry := requireSingleFailureLog(t, logs)
	assert.Equal(t, "customer", entry.ContextMap()["fault"])
	assert.Equal(t, zapcore.InfoLevel, entry.Level,
		"a customer signing in again is not a platform incident")
	assert.Equal(t, 1, clientRejects(t, rec, "codex_session_expired", "vk_signed_out"),
		"a key wedged in a re-authenticate loop is exactly what this counter is for")
}

// @scenario "A customer-caused failure the gateway authors keeps its customer fault"
func TestFaultForCodeAttributesEveryCodeTheGatewayAuthors(t *testing.T) {
	// The default arm answers "platform", so a code the gateway authors and
	// nobody classified is indistinguishable from our own bug. Rather than
	// re-list the switch, this walks the codes whose fault is not ours and
	// asserts none of them fall through — the check that would have caught
	// codex_session_expired.
	notOurFault := []herr.Code{
		domain.ErrInvalidAPIKey, domain.ErrBudgetExceeded, domain.ErrRateLimited,
		domain.ErrGuardrailBlocked, domain.ErrPolicyViolation, domain.ErrModelNotAllowed,
		domain.ErrPayloadTooLarge, domain.ErrBadRequest, domain.ErrMissingModel,
		domain.ErrNotFound, domain.ErrKeyRevoked, domain.ErrKeyDisabled,
		domain.ErrNoProviderConfigured, domain.ErrEndUserRequired,
		domain.ErrCodexSessionExpired,
		domain.ErrProviderError, domain.ErrProviderTimeout,
		domain.ErrProviderCredentialInvalid, domain.ErrProviderCredentialRejected,
		domain.ErrProviderConfigInvalid, domain.ErrProviderConnectionFailed,
		domain.ErrRequestAbandoned,
		domain.ErrChainExhausted, domain.ErrCircuitOpen,
		domain.ErrConnectInstanceRequired, domain.ErrConnectLicenseNotRegistered,
		domain.ErrConnectLicenseRevoked, domain.ErrConnectLicenseExpired,
		domain.ErrConnectWrongInstance, domain.ErrConnectServiceNotEntitled,
	}
	for _, code := range notOurFault {
		t.Run(string(code), func(t *testing.T) {
			assert.NotEqual(t, FaultPlatform, faultForCode(code),
				"a failure the caller or the provider caused must not log as our incident")
		})
	}

	assert.Equal(t, FaultPlatform, faultForCode(domain.ErrInternal),
		"and our own bug must still be ours")
}

// unjudgedBy is the error of a check the control plane answered without a verdict.
func unjudgedBy(t *testing.T, status int, body string) error {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
	defer srv.Close()
	signer, err := controlplane.NewSigner("test-secret", "node-1")
	require.NoError(t, err)
	client := controlplane.NewClient(controlplane.ClientOptions{BaseURL: srv.URL, Sign: signer.Sign, HTTPClient: srv.Client()})
	bundle := &domain.Bundle{Config: domain.BundleConfig{
		Guardrails: domain.GuardrailsConfig{Pre: []domain.GuardrailEntry{{ID: "guard_1"}}},
	}}
	_, err = client.EvaluatePre(context.Background(), bundle, &domain.Request{Body: []byte(`{"messages":[]}`)})
	require.Error(t, err)
	return err
}

// @scenario "A guardrail that says why it gave no verdict is logged with customer fault"
func TestWriteErrorAttributesAGuardrailWithoutAVerdict(t *testing.T) {
	tests := map[string]struct {
		cause   error
		fault   Fault
		level   zapcore.Level
		rejects int
	}{
		"the judge's key was refused": {
			&domain.GuardrailUnjudgedError{Reason: "the judge's key was refused"}, FaultCustomer, zapcore.InfoLevel, 1,
		},
		"no reason for the caller": {&domain.GuardrailUnjudgedError{}, FaultPlatform, zapcore.ErrorLevel, 0},
		"LangWatch not reached":    {errors.New("connection refused"), FaultPlatform, zapcore.ErrorLevel, 0},
		"the control plane names a reason": {
			unjudgedBy(t, http.StatusOK, `{"decision":"block","no_verdict":true,"reason":"the judge's key was refused"}`),
			FaultCustomer, zapcore.InfoLevel, 1,
		},
		"the evaluator failed on LangWatch's side": {
			unjudgedBy(t, http.StatusServiceUnavailable, `{"error":{"code":"guardrail_deadline_exceeded"}}`),
			FaultPlatform, zapcore.ErrorLevel, 0,
		},
	}
	for name, test := range tests {
		t.Run(name, func(t *testing.T) {
			rec := gatewaymetrics.New()
			w, logs := observedWriteErrorResponse(t, meteredContext(rec, "vk_guarded"),
				herr.New(context.Background(), domain.ErrGuardrailUpstreamUnavailable, herr.M{"message": "no verdict"}, test.cause))

			entry := requireSingleFailureLog(t, logs)
			assert.Equal(t, string(test.fault), entry.ContextMap()["fault"])
			assert.Equal(t, test.level, entry.Level)
			assert.Equal(t, http.StatusServiceUnavailable, w.Code)
			assert.Contains(t, w.Body.String(), fmt.Sprintf(`"fault":%q`, test.fault))
			assert.Equal(t, test.rejects, clientRejects(t, rec, "guardrail_upstream_unavailable", "vk_guarded"))
		})
	}
}

// @scenario "A provider or platform failure is not counted as a client rejection"
func TestWriteErrorDoesNotCountProviderOrPlatformFaults(t *testing.T) {
	cases := []struct {
		name string
		err  error
		code string
	}{
		{"an upstream server error", &domain.UpstreamError{StatusCode: 503, Message: "overloaded"}, "upstream_error"},
		// A provider 4xx is a customer fault by faultForUpstreamStatus, and
		// must still stay off this counter. Counting it would put every
		// OpenAI 429 and Anthropic 402 on a metric named "client rejects", so
		// a provider having a bad hour would read as clients looping on
		// malformed bodies and the per-key alert would be muted with the real
		// signal inside it.
		{"a provider rejecting the caller", &domain.UpstreamError{StatusCode: 429, Message: "rate limited"}, "upstream_error"},
		{"a provider refusing the caller's credit", &domain.UpstreamError{StatusCode: 402, Message: "credit balance too low"}, "upstream_error"},
		{"a gateway timeout on the provider", herr.New(context.Background(), domain.ErrProviderTimeout, herr.M{"message": "slow"}), "provider_timeout"},
		{"our own bug", errors.New("nil pointer somewhere"), "unhandled"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := gatewaymetrics.New()
			observedWriteError(t, meteredContext(rec, "vk_z"), tc.err)
			assert.Equal(t, 0, clientRejects(t, rec, tc.code, "vk_z"))
			assert.Equal(t, 0, clientRejectSeries(t, rec))
		})
	}
}

// @scenario "A rate-limited caller is not counted as a client reject"
func TestWriteErrorDoesNotCountRateLimitedRejections(t *testing.T) {
	// domain.ErrRateLimited is a customer fault by faultForCode — unlike the
	// provider/platform cases above, this exclusion is specific to this one
	// code: a key legitimately sustained at its RPM/RPD ceiling would pin
	// gateway_client_rejects_total and mute the per-key alert it exists for.
	// The rejection is already carried by gateway_rate_limit_denied_total.
	rec := gatewaymetrics.New()
	observedWriteError(t, meteredContext(rec, "vk_ceiling"),
		herr.New(context.Background(), domain.ErrRateLimited, herr.M{"message": "rpm exceeded"}))
	assert.Equal(t, 0, clientRejects(t, rec, "rate_limited", "vk_ceiling"))
	assert.Equal(t, 0, clientRejectSeries(t, rec))
}

func TestWriteErrorDoesNotCountAbandonedRequests(t *testing.T) {
	// The second exclusion inside recordClientReject, and the one the fault
	// table cannot express: request_abandoned is a customer fault, so the
	// faultForCode gate lets it through and only the explicit exclusion stops
	// it. A caller disconnecting is not a rejection the gateway issued, and a
	// client on a flaky network would otherwise read on the per-key alert as
	// one looping on malformed bodies.
	rec := gatewaymetrics.New()
	observedWriteError(t, meteredContext(rec, "vk_flaky_client"),
		herr.New(context.Background(), domain.ErrRequestAbandoned, herr.M{"message": "caller left"}))
	assert.Equal(t, 0, clientRejects(t, rec, "request_abandoned", "vk_flaky_client"))
	assert.Equal(t, 0, clientRejectSeries(t, rec))
}

// A control for the two exclusions above: the same call path, on a code that
// IS a rejection the gateway issued, does count. Without it both exclusion
// tests would keep passing if recordClientReject stopped counting anything.
func TestWriteErrorStillCountsRejectionsTheGatewayIssued(t *testing.T) {
	rec := gatewaymetrics.New()
	observedWriteError(t, meteredContext(rec, "vk_bad_body"),
		herr.New(context.Background(), domain.ErrBadRequest, herr.M{"message": "no model"}))
	assert.Equal(t, 1, clientRejects(t, rec, "bad_request", "vk_bad_body"))
}

// @scenario "A rejection on an unmetered path is still written"
func TestWriteErrorWithoutARecorderStillAnswers(t *testing.T) {
	var w *httptest.ResponseRecorder
	assert.NotPanics(t, func() {
		var logs *observer.ObservedLogs
		w, logs = observedWriteErrorResponse(t, context.Background(),
			herr.New(context.Background(), domain.ErrBadRequest, herr.M{"message": "no model"}))
		assert.Equal(t, "customer", requireSingleFailureLog(t, logs).ContextMap()["fault"])
	})
	assert.Equal(t, http.StatusBadRequest, w.Code)
	assert.Contains(t, w.Body.String(), `"code":"bad_request"`)
}

// @scenario "Failure logs identify the calling project"
func TestWriteErrorLogsCarryBundleIdentity(t *testing.T) {
	ctx := context.WithValue(context.Background(), bundleCtxKey{}, &domain.Bundle{
		ProjectID:      "project_x",
		OrganizationID: "org_y",
		VirtualKeyID:   "vk_z",
	})
	logs := observedWriteError(t, ctx, &domain.UpstreamError{StatusCode: 500, Message: "boom"})
	fields := requireSingleFailureLog(t, logs).ContextMap()
	assert.Equal(t, "project_x", fields["project_id"])
	assert.Equal(t, "org_y", fields["organization_id"])
	assert.Equal(t, "vk_z", fields["virtual_key_id"])
}

// Attribution has to travel WITH the error. The gateway authors most of its
// failures rather than forwarding a provider response, so there is no upstream
// status for a client, an agent or a support conversation to infer "whose
// problem is this" from — and until writeError stamped it, a gateway-authored
// error reached the client with no fault at all while the log line beside it
// had one.
//
// @scenario "A gateway-classified error is logged by its error code"
func TestWrittenErrorsCarryTheirFaultOnTheWire(t *testing.T) {
	// The status is the whole point of the change — "a 5xx here made agent
	// clients retry a dead credential ten times" — and it was pinned by nothing:
	// setting provider_credential_invalid to 500 left the entire package green.
	// A terminal 4xx for the setup failures is what stops the retry loop, so it
	// is asserted here beside the fault rather than left to the registration.
	cases := []struct {
		code       herr.Code
		fault      string
		wantStatus int
	}{
		{domain.ErrProviderCredentialInvalid, "customer", http.StatusBadRequest},
		{domain.ErrProviderConfigInvalid, "customer", http.StatusBadRequest},
		{domain.ErrProviderCredentialRejected, "customer", http.StatusUnauthorized},
		{domain.ErrProviderTimeout, "provider", http.StatusGatewayTimeout},
		{domain.ErrProviderConnectionFailed, "provider", http.StatusBadGateway},
		// 499: the caller hung up. Not 504, which would blame a provider that
		// was answering fine.
		{domain.ErrRequestAbandoned, "customer", 499},
		{domain.ErrInternal, "platform", http.StatusInternalServerError},
	}
	for _, tc := range cases {
		t.Run(tc.code.String(), func(t *testing.T) {
			w, _ := observedWriteErrorResponse(t, context.Background(),
				herr.New(context.Background(), tc.code, herr.M{"message": "boom"}))

			// The envelope nests the whole failure under `error` (herr.WriteHTTP
			// -> ErrorResponse), so reading `code`/`fault` off the top level
			// finds nothing and would pass for an error carrying neither.
			var body struct {
				Error struct {
					Code  string `json:"code"`
					Fault string `json:"fault"`
				} `json:"error"`
			}
			require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))
			assert.Equal(t, tc.code.String(), body.Error.Code)
			assert.Equal(t, tc.fault, body.Error.Fault)
			assert.Equalf(t, tc.wantStatus, w.Code,
				"%s reaches the client as this status; a retryable 5xx on a terminal failure is the retry loop this change exists to stop", tc.code)
		})
	}
}

// A construction site that knows better than the code-level default has said
// so deliberately, and must not be overwritten by it.
func TestWrittenErrorsKeepAnExplicitFault(t *testing.T) {
	w, _ := observedWriteErrorResponse(t, context.Background(),
		herr.New(context.Background(), domain.ErrProviderError,
			herr.M{"message": "boom", "fault": "customer"}))

	var body struct {
		Error struct {
			Fault string `json:"fault"`
		} `json:"error"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))
	assert.Equal(t, "customer", body.Error.Fault)
}

// The seam between the two planes, asserted end to end on the bytes rather than
// on either side's idea of them: what writeError puts on the wire is what
// readHandledError.fromCanonicalEnvelope reads, and what the customer then sees
// rendered. Every field below is load-bearing somewhere in that chain —
// `tips` and `docs_url` become the remediation list and the docs link, `fault`
// picks the log level and the headline, and `meta.provider` / `meta.model` are
// what let the copy say "Google Vertex AI" and name the model instead of
// "this provider".
//
// @scenario "A terminal provider failure tells the caller how to fix it"
func TestWrittenErrorsCarryRemediationForTheClientToRender(t *testing.T) {
	w, _ := observedWriteErrorResponse(t, context.Background(),
		herr.New(context.Background(), domain.ErrProviderCredentialInvalid, herr.M{
			"message":  "The credentials configured for this model provider were not accepted.",
			"provider": "vertex",
			"model":    "gemini-2.5-flash",
		}))

	var body struct {
		Error struct {
			Code    string         `json:"code"`
			Message string         `json:"message"`
			Fault   string         `json:"fault"`
			Tips    []string       `json:"tips"`
			DocsURL string         `json:"docs_url"`
			Meta    map[string]any `json:"meta"`
		} `json:"error"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))

	assert.Equal(t, "provider_credential_invalid", body.Error.Code)
	assert.Equal(t, "customer", body.Error.Fault)
	assert.Equal(t, "https://langwatch.ai/docs/ai-gateway/providers/vertex", body.Error.DocsURL,
		"a Vertex failure links Vertex's own setup page")
	assert.Contains(t, strings.Join(body.Error.Tips, "\n"), "service-account JSON document",
		"the reader is told what a Vertex credential actually is")
	assert.LessOrEqual(t, len(body.Error.Tips), 4,
		"the client truncates past MAX_TIPS, so anything beyond it is written to be discarded")

	assert.Equal(t, "vertex", body.Error.Meta["provider"])
	assert.Equal(t, "gemini-2.5-flash", body.Error.Meta["model"])
	for _, promoted := range []string{"tips", "docs_url", "fault"} {
		assert.NotContainsf(t, body.Error.Meta, promoted,
			"%s is promoted to a first-class field and must not also sit in meta", promoted)
	}
}

// @scenario "A request the client abandoned is logged at info, not as a platform fault"
func TestWriteErrorNamesAClientCancelAsAbandoned(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	w, logs := observedWriteErrorResponse(t, ctx, fmt.Errorf("dispatch: %w", context.Canceled))

	entry := requireSingleFailureLog(t, logs)
	assert.Equal(t, zapcore.InfoLevel, entry.Level)
	fields := entry.ContextMap()
	assert.Equal(t, string(domain.ErrRequestAbandoned), fields["code"])
	assert.Equal(t, "customer", fields["fault"])
	assert.Equal(t, 499, w.Code)
	assert.Equal(t, string(domain.ErrRequestAbandoned), w.Header().Get(herr.HandledErrorHeader))
}

// @scenario "A request the client abandoned is logged at info, not as a platform fault"
func TestWriteErrorKeepsACancelRaisedWhileTheRequestIsLive(t *testing.T) {
	w, logs := observedWriteErrorResponse(t, context.Background(), fmt.Errorf("dispatch: %w", context.Canceled))

	entry := requireSingleFailureLog(t, logs)
	assert.Equal(t, zapcore.ErrorLevel, entry.Level)
	assert.NotEqual(t, string(domain.ErrRequestAbandoned), entry.ContextMap()["code"])
	assert.NotEqual(t, 499, w.Code)
}
