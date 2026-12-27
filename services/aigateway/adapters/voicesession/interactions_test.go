package voicesession

// A relayed Google Live Interactions session: billed by the seconds Google
// states, by our own clock when it states none, and ended Google's way.
//
// Binds specs/ai-gateway/realtime-sessions.feature.

import (
	"bytes"
	"fmt"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

const duplexCreate = `{"event_type":"interaction.create","model":"gemini-live-duplex-1","store":false}`

func newInteractionRig(t *testing.T, resumed bool, configure func(*Options)) *relayRig {
	t.Helper()
	r := newRelayRig(t, domain.RealtimeKindLive, configure)
	r.shape = func(call *RelayCall) {
		call.Ticket.Session.Credential.ProviderID = domain.ProviderGemini
		call.Path, call.RawQuery, call.Subprotocols = "/v1beta/interactions/live", "", nil
		call.Opening = []byte(duplexCreate)
		call.Interaction = &InteractionCall{Model: "gemini-live-duplex-1", Resumed: resumed}
	}
	return r
}

func usageEvent(event string, audio int, extra string) string {
	return fmt.Sprintf(`{"event_type":%q,"interaction_id":"int_1","usage":{"total_audio_seconds":%d%s}}`, event, audio, extra)
}

func pass(t *testing.T, vendor, client *websocket.Conn, frame string) {
	t.Helper()
	send(t, vendor, websocket.MessageText, []byte(frame))
	require.Equal(t, frame, string(readFrame(t, client).data), "the client gets the event unchanged")
}

// billed sums what was reported by rate id. The session's own rate is "".
func billed(reports []domain.RealtimeUsageReport) map[string]domain.Usage {
	sums := map[string]domain.Usage{}
	for i := range reports {
		if reports[i].Usage == nil {
			continue
		}
		sum := sums[reports[i].Model]
		sum.AudioSeconds += reports[i].Usage.AudioSeconds
		sum.PromptTokens += reports[i].Usage.PromptTokens
		sum.CompletionTokens += reports[i].Usage.CompletionTokens
		sum.CacheReadTokens += reports[i].Usage.CacheReadTokens
		sums[reports[i].Model] = sum
	}
	return sums
}

// @scenario "A duplex session is billed by the seconds Google reports"
func TestInteractionIsBilledByTheSecondsGoogleStates(t *testing.T) {
	t.Parallel()
	r := newInteractionRig(t, false, nil)
	client, vendor := r.dial()
	assert.True(t, bytes.Equal([]byte(duplexCreate), r.vendor.frame().data), "the opening goes out as it was given")

	pass(t, vendor, client, `{"event_type":"interaction.created","interaction_id":"int_1"}`)
	pass(t, vendor, client, `{"event_type":"output.audio.append","data":"QUJD"}`)
	pass(t, vendor, client, usageEvent("interaction.status_update", 15, ""))
	r.registry.awaitReports(t, 1)
	pass(t, vendor, client, usageEvent("interaction.status_update", 30, ""))
	pass(t, vendor, client, usageEvent("interaction.completed", 42, ""))

	assert.Equal(t, websocket.StatusNormalClosure, readClose(t, client).Code, "the relay ends with the interaction")
	require.Error(t, r.vendor.closeError(), "and takes no second interaction on the same socket")
	assert.Equal(t, ReasonVendorClosed, r.metrics.awaitEnded(t))
	reports := r.registry.snapshot()
	assert.InDelta(t, 42, billed(reports)[""].AudioSeconds, 0.001, "running totals are never added up")
	assert.True(t, reports[len(reports)-1].Final)
}

// @scenario "Video, standby and thinking are billed at their own rates"
func TestInteractionPartsAreRatedApart(t *testing.T) {
	t.Parallel()
	r := newInteractionRig(t, false, nil)
	client, vendor := r.dial()

	thinking := `,"total_audio_video_seconds":%d,"total_standby_seconds":4,
		"total_input_tokens":%d,"total_cached_tokens":100,"total_output_tokens":%d,"total_thought_tokens":50,
		"output_tokens_by_modality":[{"modality":"audio","tokens":30},{"modality":"text","tokens":10}]`
	pass(t, vendor, client, usageEvent("interaction.status_update", 10, fmt.Sprintf(thinking, 5, 400, 40)))
	r.registry.awaitReports(t, 4)
	pass(t, vendor, client, usageEvent("interaction.completed", 10, fmt.Sprintf(thinking, 20, 900, 40)))
	readClose(t, client)
	r.metrics.awaitEnded(t)

	sums := billed(r.registry.snapshot())
	assert.InDelta(t, 10, sums[""].AudioSeconds, 0.001)
	assert.InDelta(t, 20, sums["gemini/gemini-live-duplex-1:video"].AudioSeconds, 0.001)
	assert.InDelta(t, 4, sums["gemini/gemini-live-duplex-1:standby"].AudioSeconds, 0.001)
	tokens := sums["gemini/gemini-live-duplex-1:thinking"]
	assert.Equal(t, 900, tokens.PromptTokens)
	assert.Equal(t, 60, tokens.CompletionTokens, "thoughts are output, and audio output is paid by the second")
	assert.Equal(t, 100, tokens.CacheReadTokens)
}

// @scenario "A duplex session that drops is billed by the gateway's clock"
func TestInteractionWithoutFinalTotalsIsSettledByOurClock(t *testing.T) {
	t.Parallel()
	now := time.Now()
	for name, tc := range map[string]struct {
		event Event
		want  float64
	}{
		"dropped after it opened": {Event{Started: true}, 61},
		"refused by Google":       {Event{Failed: true}, 0},
		"final totals stated":     {Event{Closed: true, Totals: &InteractionTotals{AudioSeconds: 42}}, 42},
	} {
		s := &session{
			manager: NewManager(Options{}), seen: map[string]struct{}{},
			interaction: newInteractionMeter(InteractionCall{Model: "gemini-live-duplex-1"}, now.Add(-61*time.Second)),
		}
		s.observeInteraction(tc.event)
		s.settleInteraction(now)
		assert.InDelta(t, tc.want, s.meter.Seconds(), 0.001, name)
	}
}

func TestInteractionThatDropsClosesTheClient(t *testing.T) {
	t.Parallel()
	r := newInteractionRig(t, false, nil)
	client, vendor := r.dial()
	pass(t, vendor, client, `{"event_type":"interaction.created","interaction_id":"int_1"}`)
	require.NoError(t, vendor.CloseNow())

	closed := readClose(t, client)
	assert.Equal(t, "provider_connection_lost", closed.Reason)
	assert.Equal(t, ReasonVendorClosed, r.metrics.awaitEnded(t))
}

// @scenario "A session Google refuses is not billed"
func TestInteractionGoogleRefusesIsFree(t *testing.T) {
	t.Parallel()
	r := newInteractionRig(t, false, nil)
	client, vendor := r.dial()
	pass(t, vendor, client, `{"event_type":"error","error":{"code":"quota_exceeded","message":"No session left."}}`)
	require.NoError(t, vendor.Close(websocket.StatusInternalError, "quota"))

	assert.Equal(t, websocket.StatusInternalError, readClose(t, client).Code, "Google's close code is passed on")
	r.metrics.awaitEnded(t)
	reports := r.registry.snapshot()
	require.Len(t, reports, 1)
	assert.True(t, reports[0].Final)
	assert.Nil(t, reports[0].Usage)
}

// @scenario "A duplex session is ended by the budget even when Google reports nothing"
func TestInteractionBudgetHoldsWhileGoogleIsSilent(t *testing.T) {
	t.Parallel()
	r := newInteractionRig(t, false, func(o *Options) { o.Timing.InteractionSilence = 10 * time.Millisecond })
	r.registry.receipt = func(int, domain.RealtimeUsageReport) domain.RealtimeUsageReceipt {
		return domain.RealtimeUsageReceipt{
			Status: domain.RealtimeReportRecorded, Budget: domain.RealtimeBudgetState{Exceeded: true, Scope: "virtual_key"},
		}
	}
	client, _ := r.dial()
	r.vendor.frame()

	failure := readFrame(t, client).data
	assert.Equal(t, "error", gjson.GetBytes(failure, "event_type").String(), "in the shape of Google's own errors")
	assert.Equal(t, "budget_exceeded", gjson.GetBytes(failure, "error.code").String())
	closed := readClose(t, client)
	assert.Equal(t, websocket.StatusPolicyViolation, closed.Code)
	assert.Equal(t, ReasonBudgetExceeded, closed.Reason)
	assert.JSONEq(t, interactionCompleteFrame, string(r.vendor.frame().data), "Google is asked to end the session")
	assert.Equal(t, ReasonBudgetExceeded, r.metrics.awaitEnded(t))
}

// @scenario "A client that leaves ends the duplex session at Google"
func TestInteractionIsCompletedWhenTheClientLeaves(t *testing.T) {
	t.Parallel()
	r := newInteractionRig(t, false, nil)
	client, vendor := r.dial()
	r.vendor.frame()
	pass(t, vendor, client, usageEvent("interaction.status_update", 15, ""))
	go func() { _ = client.Close(websocket.StatusNormalClosure, "") }()

	assert.JSONEq(t, interactionCompleteFrame, string(r.vendor.frame().data))
	send(t, vendor, websocket.MessageText, []byte(usageEvent("interaction.completed", 21, "")))
	require.Error(t, r.vendor.closeError(), "the socket is closed although Google leaves it open")
	assert.Equal(t, ReasonClientClosed, r.metrics.awaitEnded(t))
	assert.InDelta(t, 21, billed(r.registry.snapshot())[""].AudioSeconds, 0.001)
}

// @scenario "Leaving for the next connection does not end the interaction"
func TestInteractionGoesOnAcrossAReconnection(t *testing.T) {
	t.Parallel()
	r := newInteractionRig(t, false, nil)
	client, vendor := r.dial()
	r.vendor.frame()
	pass(t, vendor, client, `{"event_type":"interaction.requires_reconnection","interaction_id":"int_1"}`)
	go func() { _ = client.Close(websocket.StatusNormalClosure, "") }()

	require.Error(t, r.vendor.closeError())
	assert.Empty(t, r.vendor.frames, "Google is not asked to end it")
	assert.Equal(t, ReasonClientClosed, r.metrics.awaitEnded(t))
}

// @scenario "Leaving for the next connection does not end the interaction"
func TestInteractionGoesOnAfterTheClientDetaches(t *testing.T) {
	t.Parallel()
	r := newInteractionRig(t, false, nil)
	client, _ := r.dial()
	r.vendor.frame()
	send(t, client, websocket.MessageText, []byte(`{"event_type":"interaction.disconnect"}`))
	assert.JSONEq(t, `{"event_type":"interaction.disconnect"}`, string(r.vendor.frame().data))
	go func() { _ = client.Close(websocket.StatusNormalClosure, "") }()

	require.Error(t, r.vendor.closeError())
	assert.Empty(t, r.vendor.frames, "Google is not asked to end it")
	assert.Equal(t, ReasonClientClosed, r.metrics.awaitEnded(t))
}

// @scenario "A resumed duplex session is not billed twice"
func TestResumedInteractionBillsItsOwnConnectionOnly(t *testing.T) {
	t.Parallel()
	start := time.Now()
	meter := newInteractionMeter(InteractionCall{Model: "gemini-live-duplex-1", Resumed: true}, start)
	first := InteractionTotals{AudioSeconds: 615, VideoSeconds: 8, Thinking: domain.Usage{PromptTokens: 500, TotalTokens: 500}}
	meter.observe(first, false, start.Add(15*time.Second))

	assert.InDelta(t, 8, meter.latest.VideoSeconds, 0.001)
	assert.InDelta(t, 7, meter.latest.AudioSeconds, 0.001, "600 of the 623 seconds were billed on the first connection")
	assert.Zero(t, meter.latest.Thinking.TotalTokens)

	second := first
	second.AudioSeconds, second.Thinking = 640, domain.Usage{PromptTokens: 700, TotalTokens: 700}
	meter.observe(second, true, start.Add(40*time.Second))
	assert.InDelta(t, 32, meter.latest.AudioSeconds, 0.001)
	assert.Equal(t, 200, meter.latest.Thinking.PromptTokens)
	assert.InDelta(t, 40, meter.latest.seconds(), 0.001)
}

func TestInteractionClockFillsOnlyWhatGoogleDidNotState(t *testing.T) {
	t.Parallel()
	start := time.Now()
	meter := newInteractionMeter(InteractionCall{Model: "gemini-live-duplex-1"}, start)
	meter.observe(InteractionTotals{AudioSeconds: 10}, false, start.Add(15*time.Second))
	meter.observeClock(start.Add(60 * time.Second))
	assert.InDelta(t, 60, meter.latest.AudioSeconds, 0.001)

	meter.observe(InteractionTotals{AudioSeconds: 65}, false, start.Add(66*time.Second))
	assert.InDelta(t, 65, meter.latest.AudioSeconds, 0.001, "Google's next total replaces the clock")

	meter.observe(InteractionTotals{AudioSeconds: 65, VideoSeconds: 5}, false, start.Add(71*time.Second))
	meter.observeClock(start.Add(80 * time.Second))
	assert.InDelta(t, 15, meter.latest.VideoSeconds, 0.001, "a session that streams video is taken to go on doing so")
}

// @scenario "Seconds billed by the clock are not billed again when Google states them"
func TestInteractionClockCoversWhatGoogleStatesLater(t *testing.T) {
	t.Parallel()
	start := time.Now()
	meter := newInteractionMeter(InteractionCall{Model: "gemini-live-duplex-1"}, start)
	meter.observeClock(start.Add(45 * time.Second))
	assert.InDelta(t, 45, meter.latest.AudioSeconds, 0.001)

	meter.observe(InteractionTotals{VideoSeconds: 46}, true, start.Add(46*time.Second))
	assert.InDelta(t, 46, meter.latest.seconds(), 0.001, "one second was still unbilled")
	assert.InDelta(t, 1, meter.latest.VideoSeconds, 0.001)
}

func TestInteractionReportsWaitWhileTheQueueIsFull(t *testing.T) {
	t.Parallel()
	r := newInteractionRig(t, false, nil)
	now := time.Now()
	s := &session{
		manager: r.manager, seen: map[string]struct{}{},
		interaction: newInteractionMeter(InteractionCall{Model: "gemini-live-duplex-1"}, now),
	}
	s.queue = make([]domain.RealtimeUsageReport, maxQueuedReports-interactionQueueReserve+1)
	s.interaction.observe(InteractionTotals{VideoSeconds: 20}, false, now)
	s.offerInteraction(now, false)
	assert.Len(t, s.queue, maxQueuedReports-interactionQueueReserve+1)

	s.queue = s.queue[:0]
	s.offerInteraction(now, false)
	require.Len(t, s.queue, 1)
	assert.InDelta(t, 20, s.queue[0].Usage.AudioSeconds, 0.001, "the seconds that waited are reported in full")
}

// @scenario "A duplex session is billed in full when the client's socket breaks"
func TestInteractionIsBilledInFullWhenTheClientBreaks(t *testing.T) {
	t.Parallel()
	r := newInteractionRig(t, false, nil)
	client, vendor := r.dial()
	r.vendor.frame()
	pass(t, vendor, client, usageEvent("interaction.status_update", 15, ""))
	require.NoError(t, client.CloseNow())
	send(t, vendor, websocket.MessageText, []byte(`{"event_type":"output.audio.append","data":"QUJD"}`))
	send(t, vendor, websocket.MessageText, []byte(`{"event_type":"output.audio.append","data":"QUJD"}`))

	assert.JSONEq(t, interactionCompleteFrame, string(r.vendor.frame().data))
	send(t, vendor, websocket.MessageText, []byte(usageEvent("interaction.completed", 21, "")))
	assert.Equal(t, ReasonClientClosed, r.metrics.awaitEnded(t))
	assert.InDelta(t, 21, billed(r.registry.snapshot())[""].AudioSeconds, 0.001)
}

// @scenario "A duplex session is billed by the seconds Google reports"
func TestObserveInteractionEventReadsBatchedAndBinaryFrames(t *testing.T) {
	t.Parallel()
	event := ObserveInteractionEvent([]byte(`{"events":[{"event_type":"output.audio.append","data":"QUJD"},` +
		usageEvent("interaction.status_update", 15, "") + "," + usageEvent("interaction.completed", 18, "") + `]}`))
	require.NotNil(t, event.Totals)
	assert.InDelta(t, 18, event.Totals.AudioSeconds, 0.001)
	assert.True(t, event.Closed)

	r := newInteractionRig(t, false, nil)
	client, vendor := r.dial()
	send(t, vendor, websocket.MessageBinary, []byte(usageEvent("interaction.completed", 9, "")))
	assert.Equal(t, websocket.MessageBinary, readFrame(t, client).kind)
	assert.InDelta(t, 9, billed(r.registry.awaitReports(t, 1))[""].AudioSeconds, 0.001)
}
