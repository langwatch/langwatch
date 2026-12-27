package voicesession

// A supervised session on an Azure OpenAI resource: the same protocol, with
// Azure's own key header, names, limits and refusals.
//
// Binds specs/ai-gateway/realtime-sessions.feature.

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/coder/websocket"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

func asAzure(cred domain.Credential) domain.Credential {
	cred.ID, cred.ProviderID = "azure_1", domain.ProviderAzure
	cred.DeploymentMap = map[string]string{"gpt-4o-transcribe": "listen-prod"}
	return cred
}

func newAzureRelayRig(t *testing.T) *relayRig {
	t.Helper()
	r := newRelayRig(t, domain.RealtimeKindRealtime, nil)
	r.shape = func(call *RelayCall) {
		call.Ticket.Model = "gpt-realtime-2.1"
		call.Ticket.Session.Credential = asAzure(call.Ticket.Session.Credential)
		cred := call.Ticket.Session.Credential
		call.Rewrite = &EventRewrite{EventType: "session.update", Apply: func(frame []byte) []byte {
			return domain.WithRealtimeWireTranscriber(cred, frame)
		}}
	}
	return r
}

func transcribed(item string) string {
	return `{"type":"conversation.item.input_audio_transcription.completed","item_id":"` + item + `","transcript":"hello",` +
		`"usage":{"type":"tokens","input_tokens":40,"output_tokens":9,"input_token_details":{"audio_tokens":38,"text_tokens":2}}}`
}

func sessionUpdated(transcriber string) string {
	return `{"type":"session.updated","session":{"type":"realtime","audio":{"input":{"transcription":{"model":"` + transcriber + `"}}}}}`
}

// @scenario "Transcription is priced under the model the session runs"
func TestTranscriptionIsPricedUnderTheModelTheVendorConfirmed(t *testing.T) {
	t.Parallel()

	openai := newRelayRig(t, domain.RealtimeKindRealtime, nil)
	_, vendor := openai.dial()
	send(t, vendor, websocket.MessageText, []byte(transcribed("item_0")))
	send(t, vendor, websocket.MessageText, []byte(sessionUpdated("gpt-4o-transcribe")))
	send(t, vendor, websocket.MessageText, []byte(transcribed("item_1")))
	send(t, vendor, websocket.MessageText, []byte(responseDone("resp_1")))
	send(t, vendor, websocket.MessageText, []byte(sessionUpdated("gpt-transcribe")))
	send(t, vendor, websocket.MessageText, []byte(transcribed("item_2")))
	reports := openai.registry.awaitReports(t, 4)
	assert.Empty(t, reports[0].Model, "the vendor named no transcriber yet, so the booked one prices it")
	assert.Equal(t, "openai/gpt-4o-transcribe", reports[1].Model)
	assert.Equal(t, domain.RealtimePricedAsTranscription, reports[1].PricedAs)
	assert.Empty(t, reports[2].Model, "a response is priced under the session's own model")
	assert.Equal(t, "openai/gpt-transcribe", reports[3].Model)

	azure := newAzureRelayRig(t)
	_, vendor = azure.dial()
	send(t, vendor, websocket.MessageText, []byte(sessionUpdated("listen-prod")))
	send(t, vendor, websocket.MessageText, []byte(transcribed("item_1")))
	assert.Equal(t, "azure/gpt-4o-transcribe", azure.registry.awaitReports(t, 1)[0].Model, "the deployment is read back to its model")
	send(t, vendor, websocket.MessageText, []byte(sessionUpdated("gpt-transcribe")))
	send(t, vendor, websocket.MessageText, []byte(`{"type":"conversation.item.input_audio_transcription.completed","item_id":"item_2",`+
		`"transcript":"hello","usage":{"type":"duration","seconds":60}}`))
	timed := azure.registry.awaitReports(t, 2)[1]
	assert.Equal(t, "azure/gpt-transcribe", timed.Model, "a deployment named after its model needs no mapping")
	assert.InDelta(t, 60, timed.Usage.AudioSeconds, 0)
}

// @scenario "Transcription is priced under the model the session runs"
func TestABrokeredCallPricesTranscriptionUnderTheConfirmedModel(t *testing.T) {
	t.Parallel()
	r := newRig(t, nil)
	r.start(r.realtime())
	conn := r.vendor.awaitAttach()

	r.vendor.send(conn, sessionUpdated("gpt-4o-transcribe"))
	r.vendor.send(conn, transcribed("item_1"))
	assert.Equal(t, "openai/gpt-4o-transcribe", r.registry.awaitReports(t, 1)[0].Model)
}

// @scenario "The transcription model reaches Azure by its deployment name"
func TestRelayRewritesTheTranscriberAndNothingElse(t *testing.T) {
	t.Parallel()
	r := newAzureRelayRig(t)
	client, _ := r.dial()

	padding := strings.Repeat("a", 2<<20)
	for name, tc := range map[string]struct{ sent, want string }{
		"transcriber": {
			`{ "type":"session.update","session":{"audio":{"input":{"transcription":{"model":"gpt-4o-transcribe"}}}} }`,
			`{ "type":"session.update","session":{"audio":{"input":{"transcription":{"model":"listen-prod"}}}} }`,
		},
		"type after a large body": {
			`{"session":{"instructions":"` + padding + `","audio":{"input":{"transcription":{"model":"gpt-4o-transcribe"}}}},"type":"session.update"}`,
			`{"session":{"instructions":"` + padding + `","audio":{"input":{"transcription":{"model":"listen-prod"}}}},"type":"session.update"}`,
		},
		"truncation and unknown fields beside a renamed transcriber": {
			`{"type":"session.update","session":{ "truncation":{"type":"retention_ratio","retention_ratio":0.80,"token_limits":{"post_instructions":8000}},"audio":{"input":{"transcription":{"model":"gpt-4o-transcribe"}}},"x_new":[1.0, null] }}`,
			`{"type":"session.update","session":{ "truncation":{"type":"retention_ratio","retention_ratio":0.80,"token_limits":{"post_instructions":8000}},"audio":{"input":{"transcription":{"model":"listen-prod"}}},"x_new":[1.0, null] }}`,
		},
		"truncation and unknown fields beside a transcriber named as its deployment": {
			`{"type":"session.update","session":{ "truncation":{"type":"retention_ratio","retention_ratio":0.80},"audio":{"input":{"transcription":{"model":"gpt-transcribe"}}},"x_new":{"b":1,"a":2} }}`,
			`{"type":"session.update","session":{ "truncation":{"type":"retention_ratio","retention_ratio":0.80},"audio":{"input":{"transcription":{"model":"gpt-transcribe"}}},"x_new":{"b":1,"a":2} }}`,
		},
		"an update that names none": {`{ "type":"session.update","session":{"instructions":"x"} }`, `{ "type":"session.update","session":{"instructions":"x"} }`},
		"large audio":               {`{"type":"input_audio_buffer.append","audio":"` + padding + `"}`, `{"type":"input_audio_buffer.append","audio":"` + padding + `"}`},
		"not JSON":                  {"hello", "hello"},
	} {
		send(t, client, websocket.MessageText, []byte(tc.sent))
		assert.Equal(t, tc.want, string(r.vendor.frame().data), name)
	}
}

// @scenario "An unknown Azure deployment answers Azure's own 404"
// @scenario "An Azure limit answers 429 with Azure's retry time"
func TestRelayPassesAzuresOwnRefusalOn(t *testing.T) {
	t.Parallel()
	for status, body := range map[int]string{
		http.StatusNotFound:        `{"error":{"code":"DeploymentNotFound","message":"The API deployment for this resource does not exist."}}`,
		http.StatusTooManyRequests: `{"error":{"code":"429","message":"Rate limit reached."}}`,
	} {
		r := newAzureRelayRig(t)
		r.vendor.refuse, r.vendor.refusal, r.vendor.retryAfter = status, body, "12"
		_, _, err := websocket.Dial(context.Background(), r.gateway.URL, nil)
		require.Error(t, err)

		r.mu.Lock()
		var refusal *domain.UpstreamError
		require.Len(t, r.refusals, 1)
		require.ErrorAs(t, r.refusals[0], &refusal)
		assert.Equal(t, status, refusal.StatusCode)
		assert.JSONEq(t, body, string(refusal.Body))
		assert.Equal(t, "12", refusal.Headers["Retry-After"])
		assert.Equal(t, "azure", refusal.Provider)
		assert.Equal(t, "gpt-realtime-2.1", refusal.Model)
		assert.Equal(t, []string{"dial_failed"}, r.released, "the booking is given back")
		r.mu.Unlock()
	}
}

// @scenario "A long Azure refusal reaches the caller whole"
func TestRelayKeepsALongAzureRefusalWhole(t *testing.T) {
	t.Parallel()
	body := `{"error":{"code":"DeploymentNotFound","message":"` + strings.Repeat("deployment ", 400) + `"}}`
	r := newAzureRelayRig(t)
	r.vendor.refuse, r.vendor.refusal = http.StatusNotFound, body
	_, _, err := websocket.Dial(context.Background(), r.gateway.URL, nil)
	require.Error(t, err)

	r.mu.Lock()
	defer r.mu.Unlock()
	var refusal *domain.UpstreamError
	require.Len(t, r.refusals, 1)
	require.ErrorAs(t, r.refusals[0], &refusal)
	assert.JSONEq(t, body, string(refusal.Body))
}

// @scenario "A relayed socket does not dial an endpoint the gateway's policy refuses"
func TestRelaySendsNoKeyToARefusedEndpoint(t *testing.T) {
	t.Parallel()
	r := newRelayRig(t, domain.RealtimeKindRealtime, func(o *Options) {
		o.CheckCredential = func(ctx context.Context, _ domain.Credential) error {
			return herr.New(ctx, domain.ErrBadRequest, herr.M{"reason": "endpoint must use https"})
		}
	})
	_, _, err := websocket.Dial(context.Background(), r.gateway.URL, nil)
	require.Error(t, err)

	r.mu.Lock()
	defer r.mu.Unlock()
	require.Len(t, r.refusals, 1)
	assert.True(t, herr.IsCode(r.refusals[0], domain.ErrBadRequest))
	assert.Equal(t, []string{"dial_failed"}, r.released, "the booking is given back")
	r.vendor.mu.Lock()
	defer r.vendor.mu.Unlock()
	assert.Empty(t, r.vendor.requests, "the vendor was never dialed")
}

func TestRelayKeepsARefusedAzureKeyToItself(t *testing.T) {
	t.Parallel()
	r := newAzureRelayRig(t)
	r.vendor.refuse, r.vendor.refusal = http.StatusUnauthorized, `{"error":{"code":"401"}}`
	_, _, err := websocket.Dial(context.Background(), r.gateway.URL, nil)
	require.Error(t, err)

	r.mu.Lock()
	defer r.mu.Unlock()
	require.Len(t, r.refusals, 1)
	assert.True(t, herr.IsCode(r.refusals[0], domain.ErrProviderError), "a caller must not read it as its own key being refused")
}

// @scenario "An Azure error during the call reaches the client and the call goes on"
func TestRelayPassesAzureErrorsOnAndKeepsTheCall(t *testing.T) {
	t.Parallel()
	r := newAzureRelayRig(t)
	client, vendor := r.dial()

	for _, frame := range []string{
		`{"type":"error","error":{"type":"too_many_requests","code":"rate_limit_exceeded","message":"Token limit reached."}}`,
		`{"type":"conversation.item.input_audio_transcription.failed","item_id":"item_1","error":{"code":"DeploymentNotFound"}}`,
	} {
		send(t, vendor, websocket.MessageText, []byte(frame))
		assert.Equal(t, frame, string(readFrame(t, client).data))
	}
	send(t, vendor, websocket.MessageText, []byte(responseDone("resp_1")))
	assert.Equal(t, "resp_1", r.registry.awaitReports(t, 1)[0].ReportKey)
}

// @scenario "An Azure socket that drops bills what was reported"
func TestRelayBillsAnAzureSocketThatDropped(t *testing.T) {
	t.Parallel()
	r := newAzureRelayRig(t)
	client, vendor := r.dial()
	for _, response := range []string{"resp_1", "resp_2"} {
		send(t, vendor, websocket.MessageText, []byte(responseDone(response)))
		readFrame(t, client)
	}
	require.NoError(t, vendor.CloseNow())

	closed := readClose(t, client)
	assert.Equal(t, websocket.StatusInternalError, closed.Code)
	assert.Equal(t, "provider_connection_lost", closed.Reason)
	assert.Equal(t, ReasonVendorClosed, r.metrics.awaitEnded(t))
	reports := r.registry.snapshot()
	require.Len(t, reports, 3)
	assert.Equal(t, "resp_1", reports[0].ReportKey)
	assert.Equal(t, "resp_2", reports[1].ReportKey)
	assert.True(t, reports[2].Final)
}

// @scenario "An Azure session over budget is ended"
func TestAzureSessionsOverBudgetAreEnded(t *testing.T) {
	t.Parallel()
	spent := func(int, domain.RealtimeUsageReport) domain.RealtimeUsageReceipt {
		return domain.RealtimeUsageReceipt{
			Status: domain.RealtimeReportRecorded, Budget: domain.RealtimeBudgetState{Exceeded: true, Scope: "virtual_key"},
		}
	}

	relayed := newAzureRelayRig(t)
	relayed.registry.receipt = spent
	client, vendor := relayed.dial()
	send(t, vendor, websocket.MessageText, []byte(responseDone("resp_1")))
	readFrame(t, client)
	assert.Contains(t, string(readFrame(t, client).data), "budget_exceeded")
	assert.Equal(t, websocket.StatusPolicyViolation, readClose(t, client).Code)
	assert.Equal(t, ReasonBudgetExceeded, relayed.metrics.awaitEnded(t))

	brokered := newRig(t, nil)
	brokered.registry.receipt = spent
	call := brokered.realtime()
	call.Credential = asAzure(call.Credential)
	brokered.start(call)
	conn := brokered.vendor.awaitAttach()
	brokered.vendor.send(conn, responseDone("resp_1"))
	assert.Equal(t, "/v1/realtime/calls/rtc_456/hangup", brokered.vendor.awaitHangup())
	assert.Equal(t, ReasonBudgetExceeded, brokered.metrics.awaitEnded(t))
	brokered.vendor.mu.Lock()
	defer brokered.vendor.mu.Unlock()
	assert.Equal(t, []string{providerKey, providerKey}, brokered.vendor.apiKeys, "attach and hangup carry the api-key header")
	assert.Equal(t, []string{""}, brokered.vendor.attachAuth)
}
