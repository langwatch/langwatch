package voicesession

// A relayed OpenAI Live socket on an Azure OpenAI resource.
//
// Binds specs/ai-gateway/realtime-sessions.feature.

import (
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// azureLiveStarted is Azure's own first event: it names the deployment.
const azureLiveStarted = `{"type":"session.started","session":{"id":"live_1","model":"live-prod"}}`

func newAzureLiveRig(t *testing.T, configure func(*Options)) *relayRig {
	t.Helper()
	r := newRelayRig(t, domain.RealtimeKindLive, configure)
	r.shape = func(call *RelayCall) {
		call.Path, call.RawQuery = "/v1/live/sessions", ""
		cred := asAzure(call.Ticket.Session.Credential)
		cred.DeploymentMap = map[string]string{"gpt-live-1.2": "live-prod", "gpt-5.5": "think-prod"}
		call.Ticket.Session.Credential = cred
	}
	return r
}

func reportedSeconds(reports []domain.RealtimeUsageReport) float64 {
	var seconds float64
	for i := range reports {
		if reports[i].Usage != nil {
			seconds += reports[i].Usage.AudioSeconds
		}
	}
	return seconds
}

// @scenario "An Azure Live session is billed by the seconds Azure states"
func TestAzureLiveBillsTheSecondsOfTheClose(t *testing.T) {
	t.Parallel()
	r := newAzureLiveRig(t, nil)
	client, vendor := r.dial()

	send(t, vendor, websocket.MessageText, []byte(azureLiveStarted))
	assert.JSONEq(t, azureLiveStarted, string(readFrame(t, client).data))
	send(t, vendor, websocket.MessageText, []byte(`{"type":"session.closed","usage":{"seconds":9}}`))
	readFrame(t, client)
	go func() { _ = vendor.Close(websocket.StatusNormalClosure, "") }()
	assert.Equal(t, websocket.StatusNormalClosure, readClose(t, client).Code)

	assert.Equal(t, ReasonVendorClosed, r.metrics.awaitEnded(t))
	reports := r.registry.snapshot()
	assert.InDelta(t, 9, reportedSeconds(reports), 0)
	assert.True(t, reports[len(reports)-1].Final)
	for _, report := range reports {
		assert.Empty(t, report.Model, "the booked model prices the call, not the deployment Azure echoes")
	}
}

// @scenario "An Azure Live session delegates to a deployment on the same resource"
func TestAzureLiveDelegatedResponseIsReportedUnderTheModelItDeploys(t *testing.T) {
	t.Parallel()
	r := newAzureLiveRig(t, nil)
	_, vendor := r.dial()
	for id, model := range map[string]string{"resp_1": "think-prod", "resp_2": "gpt-5.5"} {
		send(t, vendor, websocket.MessageText, []byte(`{"type":"response.event","event":{"type":"response.completed",`+
			`"response":{"id":"`+id+`","model":"`+model+`","usage":{"input_tokens":12,"output_tokens":4}}}}`))
	}
	for _, report := range r.registry.awaitReports(t, 2) {
		assert.Equal(t, "azure/gpt-5.5", report.Model, report.ReportKey)
	}
}

// @scenario "An Azure Live session's stated seconds replace the gateway's clock"
func TestAzureLiveFinalSecondsReplaceTheClock(t *testing.T) {
	t.Parallel()
	r := newAzureLiveRig(t, func(o *Options) {
		o.Timing.LiveSilence, o.Timing.UsageInterval = 10*time.Millisecond, time.Hour
	})
	client, vendor := r.dial()
	send(t, vendor, websocket.MessageText, []byte(azureLiveStarted))
	readFrame(t, client)
	r.registry.awaitReports(t, 1)
	time.Sleep(1200 * time.Millisecond)
	send(t, vendor, websocket.MessageText, []byte(`{"type":"session.closed","usage":{"seconds":0.9}}`))
	readFrame(t, client)
	go func() { _ = vendor.Close(websocket.StatusNormalClosure, "") }()
	readClose(t, client)
	r.metrics.awaitEnded(t)
	assert.InDelta(t, 0.9, reportedSeconds(r.registry.snapshot()), 0.001)
}

// @scenario "An Azure Live session that states no seconds is billed by the gateway's clock"
func TestAzureLiveIsBilledByTheClockWhileAzureStatesNothing(t *testing.T) {
	t.Parallel()

	t.Run("the budget ends a call Azure is silent on", func(t *testing.T) {
		t.Parallel()
		r := newAzureLiveRig(t, func(o *Options) { o.Timing.LiveSilence = 10 * time.Millisecond })
		r.registry.receipt = func(int, domain.RealtimeUsageReport) domain.RealtimeUsageReceipt {
			return domain.RealtimeUsageReceipt{
				Status: domain.RealtimeReportRecorded, Budget: domain.RealtimeBudgetState{Exceeded: true, Scope: "virtual_key"},
			}
		}
		client, vendor := r.dial()
		send(t, vendor, websocket.MessageText, []byte(azureLiveStarted))
		readFrame(t, client)
		assert.Contains(t, string(readFrame(t, client).data), "budget_exceeded")
		assert.JSONEq(t, `{"type":"session.close"}`, string(r.vendor.frame().data))
		send(t, vendor, websocket.MessageText, []byte(`{"type":"session.closed","usage":{"seconds":3}}`))
		assert.Equal(t, websocket.StatusPolicyViolation, readClose(t, client).Code)
		assert.Equal(t, ReasonBudgetExceeded, r.metrics.awaitEnded(t))
		assert.InDelta(t, 3, reportedSeconds(r.registry.snapshot()), 0.001, "the seconds Azure states complete the bill")
	})

	t.Run("a socket that drops is billed for the time it was open", func(t *testing.T) {
		t.Parallel()
		r := newAzureLiveRig(t, nil)
		client, vendor := r.dial()
		send(t, vendor, websocket.MessageText, []byte(azureLiveStarted))
		readFrame(t, client)
		time.Sleep(60 * time.Millisecond)
		require.NoError(t, vendor.CloseNow())
		assert.Equal(t, "provider_connection_lost", readClose(t, client).Reason)
		assert.Equal(t, ReasonVendorClosed, r.metrics.awaitEnded(t))
		seconds := reportedSeconds(r.registry.snapshot())
		assert.GreaterOrEqual(t, seconds, 0.05)
		assert.Less(t, seconds, 5.0)
	})

	t.Run("a client that is slow to close adds no time", func(t *testing.T) {
		t.Parallel()
		r := newAzureLiveRig(t, nil)
		client, vendor := r.dial()
		send(t, vendor, websocket.MessageText, []byte(azureLiveStarted))
		readFrame(t, client)
		require.NoError(t, vendor.CloseNow())
		// The client reads nothing more, so it does not answer the close.
		var reports []domain.RealtimeUsageReport
		require.Eventually(t, func() bool {
			reports = r.registry.snapshot()
			return len(reports) > 0 && reports[len(reports)-1].Final
		}, 20*time.Second, 20*time.Millisecond)
		require.Greater(t, reports[len(reports)-1].DurationMS, int64(3000), "the client held the call open")
		assert.Less(t, reportedSeconds(reports), 2.0)
	})

	t.Run("a session Azure closes without its seconds is billed up to the close", func(t *testing.T) {
		t.Parallel()
		for _, closed := range []string{`{"type":"session.closed"}`, `{"type":"session.closed","usage":{"seconds":null}}`} {
			r := newAzureLiveRig(t, nil)
			client, vendor := r.dial()
			send(t, vendor, websocket.MessageText, []byte(azureLiveStarted))
			readFrame(t, client)
			time.Sleep(300 * time.Millisecond)
			send(t, vendor, websocket.MessageText, []byte(closed))
			readFrame(t, client)
			time.Sleep(1500 * time.Millisecond)
			require.NoError(t, vendor.CloseNow())
			readClose(t, client)
			r.metrics.awaitEnded(t)
			billed := reportedSeconds(r.registry.snapshot())
			assert.Greater(t, billed, 0.2, closed)
			assert.Less(t, billed, 1.5, closed)
		}
	})

	t.Run("a session Azure never started is billed nothing", func(t *testing.T) {
		t.Parallel()
		r := newAzureLiveRig(t, nil)
		client, vendor := r.dial()
		send(t, vendor, websocket.MessageText, []byte(`{"type":"error","error":{"code":"DeploymentNotFound"}}`))
		readFrame(t, client)
		require.NoError(t, vendor.CloseNow())
		assert.Equal(t, "provider_connection_lost", readClose(t, client).Reason)
		r.metrics.awaitEnded(t)
		assert.Zero(t, reportedSeconds(r.registry.snapshot()))
	})

	t.Run("a session on OpenAI is billed by what OpenAI states", func(t *testing.T) {
		t.Parallel()
		r := newRelayRig(t, domain.RealtimeKindLive, nil)
		client, vendor := r.dial()
		send(t, vendor, websocket.MessageText, []byte(azureLiveStarted))
		readFrame(t, client)
		time.Sleep(20 * time.Millisecond)
		require.NoError(t, vendor.CloseNow())
		assert.Equal(t, "provider_connection_lost", readClose(t, client).Reason)
		r.metrics.awaitEnded(t)
		assert.Zero(t, reportedSeconds(r.registry.snapshot()))
	})
}
