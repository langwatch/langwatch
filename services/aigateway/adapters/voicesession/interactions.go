package voicesession

import (
	"fmt"
	"math"
	"time"

	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Google's Live Interactions socket names its events in event_type and states
// usage as running totals of the whole interaction: seconds of session time by
// what was streamed, and the tokens the model spent thinking.
const (
	// interactionQueueReserve is two rounds of the four reports a session can
	// have due: audio, video, standby and thinking.
	interactionQueueReserve = 8

	interactionEventStatus    = "interaction.status_update"
	interactionEventCompleted = "interaction.completed"
	interactionEventCancelled = "interaction.cancelled"
	interactionEventCanceled  = "interaction.canceled"
	interactionEventReconnect = "interaction.requires_reconnection"
	interactionEventCreated   = "interaction.created"
	interactionEventConnected = "interaction.connected"
	interactionEventError     = "error"

	// interactionDisconnect is the client leaving an interaction it means to
	// come back to.
	interactionDisconnect = "interaction.disconnect"

	interactionCompleteFrame = `{"event_type":"interaction.complete"}`
	interactionBudgetFrame   = `{"event_type":"error","error":{"code":"budget_exceeded",` +
		`"message":"The budget on this key is exhausted, so the gateway is closing this session."}}`
)

// InteractionTotals is one cumulative usage statement of an interaction.
type InteractionTotals struct {
	// AudioSeconds, VideoSeconds and StandbySeconds never overlap: a second
	// with video is in VideoSeconds only.
	AudioSeconds   float64
	VideoSeconds   float64
	StandbySeconds float64
	Thinking       domain.Usage
}

func (t InteractionTotals) seconds() float64 {
	return t.AudioSeconds + t.VideoSeconds + t.StandbySeconds
}

// InteractionCall is what the route knows of a Live Interactions socket.
type InteractionCall struct {
	// Model is the resolved model, which the session's rates are named after.
	Model string
	// Resumed is set when the client connected to an interaction that an
	// earlier socket started, whose totals this one carries on.
	Resumed bool
}

// ObserveInteractionEvent reads one Live Interactions server frame, which
// holds one event or a list of them under events.
func ObserveInteractionEvent(frame []byte) Event {
	root := gjson.ParseBytes(frame)
	batch := root.Get("events")
	if !batch.IsArray() {
		return observeInteractionEvent(root)
	}
	merged := Event{}
	for _, entry := range batch.Array() {
		event := observeInteractionEvent(entry)
		if event.Totals != nil {
			merged.Totals = event.Totals
		}
		merged.Closed = merged.Closed || event.Closed
		merged.Reconnect = merged.Reconnect || event.Reconnect
		merged.Started = merged.Started || event.Started
		merged.Failed = merged.Failed || event.Failed
	}
	return merged
}

func observeInteractionEvent(root gjson.Result) Event {
	event := Event{}
	switch root.Get("event_type").String() {
	case interactionEventStatus:
	case interactionEventCompleted, interactionEventCancelled, interactionEventCanceled:
		event.Closed = true
	case interactionEventReconnect:
		return Event{Reconnect: true}
	case interactionEventCreated, interactionEventConnected:
		return Event{Started: true}
	case interactionEventError:
		return Event{Failed: true}
	default:
		return Event{}
	}
	usage := root.Get("usage")
	if !usage.IsObject() {
		usage = root.Get("interaction.usage")
	}
	if usage.IsObject() {
		event.Totals = interactionTotals(usage)
	}
	return event
}

// skipsInteraction reports whether a frame carries nothing the meter reads. A
// head that does not show the event type yet is not skipped.
func skipsInteraction(head []byte) bool {
	switch gjson.GetBytes(head, "event_type").String() {
	case "", interactionEventStatus, interactionEventCompleted, interactionEventCancelled, interactionEventCanceled,
		interactionEventReconnect, interactionEventCreated, interactionEventConnected, interactionEventError:
		return false
	default:
		return true
	}
}

func interactionTotals(usage gjson.Result) *InteractionTotals {
	number := func(field string) float64 { return max(usage.Get(field).Float(), 0) }
	// Audio and video are billed by the second, so the tokens of either are
	// taken out of the thinking tokens where the vendor lists them.
	text := func(total, breakdown string) int {
		tokens := number(total)
		for _, entry := range usage.Get(breakdown).Array() {
			switch entry.Get("modality").String() {
			case "audio", "video", "image", "AUDIO", "VIDEO", "IMAGE":
				tokens -= entry.Get("tokens").Float()
			}
		}
		return int(max(tokens, 0))
	}
	thoughts := int(number("total_thought_tokens"))
	in := text("total_input_tokens", "input_tokens_by_modality") +
		text("total_tool_use_tokens", "tool_use_tokens_by_modality")
	out := text("total_output_tokens", "output_tokens_by_modality") + thoughts
	return &InteractionTotals{
		AudioSeconds:   number("total_audio_seconds"),
		VideoSeconds:   number("total_audio_video_seconds"),
		StandbySeconds: number("total_standby_seconds"),
		Thinking: domain.Usage{
			PromptTokens:     in,
			CompletionTokens: out,
			TotalTokens:      in + out,
			CacheReadTokens:  min(text("total_cached_tokens", "cached_tokens_by_modality"), in),
			ReasoningTokens:  thoughts,
		},
	}
}

// interactionMeter turns the running totals into reports. Audio seconds go to
// the session's LiveMeter; the rest is rated under rate ids of its own.
type interactionMeter struct {
	model string
	since time.Time
	// baseline is what earlier connections to the same interaction used. It
	// is read off the first statement of a resumed one.
	baseline *InteractionTotals
	latest   InteractionTotals
	reported InteractionTotals
	// stated is the seconds the vendor stated. estimated is what the clock
	// billed that the vendor has not stated since.
	stated    InteractionTotals
	estimated float64

	lastStated time.Time
	lastSent   time.Time
	// started and refused say how the vendor answered the first frame. A
	// refused session was never open, so its time is not billed.
	started bool
	refused bool
	// reconnecting is set once the vendor asked the client to open another
	// socket, after which leaving this one does not end the interaction.
	reconnecting bool
	// final is set once the vendor stated the totals of an ended interaction.
	final bool
}

func newInteractionMeter(call InteractionCall, now time.Time) *interactionMeter {
	meter := &interactionMeter{model: call.Model, since: now, lastStated: now}
	if !call.Resumed {
		meter.baseline = &InteractionTotals{}
	}
	return meter
}

// observe takes one statement of the totals. Totals never go down, so a lower
// number than one already seen is ignored.
func (m *interactionMeter) observe(totals InteractionTotals, final bool, now time.Time) {
	if m.baseline == nil {
		m.baseline = resumedBaseline(totals, m.elapsed(now))
	}
	m.lastStated, m.final = now, m.final || final
	used := subtractTotals(totals, *m.baseline)
	m.latest.AudioSeconds += m.unbilled(&m.stated.AudioSeconds, used.AudioSeconds)
	m.latest.VideoSeconds += m.unbilled(&m.stated.VideoSeconds, used.VideoSeconds)
	m.latest.StandbySeconds += m.unbilled(&m.stated.StandbySeconds, used.StandbySeconds)
	if used.Thinking.TotalTokens > m.latest.Thinking.TotalTokens {
		m.latest.Thinking = used.Thinking
	}
}

// unbilled is what a newly stated total adds to the bill. Seconds the clock
// billed already are covered, whichever part of the session they belong to.
func (m *interactionMeter) unbilled(stated *float64, total float64) float64 {
	grown := max(total-*stated, 0)
	*stated += grown
	covered := min(grown, m.estimated)
	m.estimated -= covered
	return grown - covered
}

// observeClock bills the seconds the socket has been open and the vendor has
// not stated, as video once the session has streamed video and as audio before.
func (m *interactionMeter) observeClock(now time.Time) {
	missing := m.elapsed(now) - m.latest.seconds()
	switch {
	case m.refused || missing <= 0:
		return
	case m.latest.VideoSeconds > 0:
		m.latest.VideoSeconds += missing
	default:
		m.latest.AudioSeconds += missing
	}
	m.estimated += missing
}

func (m *interactionMeter) elapsed(now time.Time) float64 {
	return math.Floor(now.Sub(m.since).Seconds())
}

// pending answers the reports for everything but audio seconds, at most once
// per minInterval unless force is set.
func (m *interactionMeter) pending(now time.Time, minInterval time.Duration, force bool) []Observation {
	if !force && !m.lastSent.IsZero() && now.Sub(m.lastSent) < minInterval {
		return nil
	}
	delta := subtractTotals(m.latest, m.reported)
	var due []Observation
	if delta.VideoSeconds > 0 {
		due = append(due, m.seconds(domain.GeminiLiveVideoRate, m.latest.VideoSeconds, delta.VideoSeconds))
	}
	if delta.StandbySeconds > 0 {
		due = append(due, m.seconds(domain.GeminiLiveStandbyRate, m.latest.StandbySeconds, delta.StandbySeconds))
	}
	if delta.Thinking.TotalTokens > 0 {
		due = append(due, Observation{
			ReportKey: fmt.Sprintf("t-%d", m.latest.Thinking.TotalTokens),
			Model:     domain.GeminiLiveRateID(m.model, domain.GeminiLiveThinkingRate),
			Usage:     delta.Thinking,
		})
	}
	if len(due) > 0 {
		m.lastSent, m.reported = now, m.latest
	}
	return due
}

func (m *interactionMeter) seconds(rate string, cumulative, delta float64) Observation {
	return Observation{
		ReportKey: fmt.Sprintf("%s-%d", rate, int64(cumulative)),
		Model:     domain.GeminiLiveRateID(m.model, rate),
		Usage:     domain.Usage{AudioSeconds: delta},
	}
}

// resumedBaseline splits the first totals of a resumed interaction into what
// this connection used, which is its own time, and what was billed before.
func resumedBaseline(totals InteractionTotals, elapsed float64) *InteractionTotals {
	baseline := totals
	for _, bucket := range []*float64{&baseline.VideoSeconds, &baseline.AudioSeconds, &baseline.StandbySeconds} {
		mine := min(elapsed, *bucket)
		*bucket -= mine
		elapsed -= mine
	}
	return &baseline
}

func subtractTotals(total, part InteractionTotals) InteractionTotals {
	in := max(total.Thinking.PromptTokens-part.Thinking.PromptTokens, 0)
	out := max(total.Thinking.CompletionTokens-part.Thinking.CompletionTokens, 0)
	return InteractionTotals{
		AudioSeconds:   max(total.AudioSeconds-part.AudioSeconds, 0),
		VideoSeconds:   max(total.VideoSeconds-part.VideoSeconds, 0),
		StandbySeconds: max(total.StandbySeconds-part.StandbySeconds, 0),
		Thinking: domain.Usage{
			PromptTokens:     in,
			CompletionTokens: out,
			TotalTokens:      in + out,
			CacheReadTokens:  max(total.Thinking.CacheReadTokens-part.Thinking.CacheReadTokens, 0),
			ReasoningTokens:  max(total.Thinking.ReasoningTokens-part.Thinking.ReasoningTokens, 0),
		},
	}
}

// observeInteraction records what one Live Interactions event means.
func (s *session) observeInteraction(event Event) {
	meter := s.interaction
	meter.started = meter.started || event.Started
	meter.refused = !meter.started && (meter.refused || event.Failed)
	meter.reconnecting = meter.reconnecting || event.Reconnect
	if event.Totals == nil {
		return
	}
	now := time.Now()
	meter.observe(*event.Totals, event.Closed, now)
	s.offerInteraction(now, event.Closed)
}

// offerInteraction queues what is due while the queue has room for it and for
// the final reports. Otherwise it stays in the meter for the next time.
func (s *session) offerInteraction(now time.Time, force bool) {
	if len(s.queue) <= maxQueuedReports-interactionQueueReserve {
		s.enqueueInteraction(now, force)
	}
}

func (s *session) enqueueInteraction(now time.Time, force bool) {
	s.meter.Observe(s.interaction.latest.AudioSeconds)
	due := s.interaction.pending(now, s.manager.timing.UsageInterval, force)
	for i := range due {
		s.enqueue(due[i])
	}
}

// checkInteractionClock bills the gateway's own clock while the vendor states
// no usage, so the key's budget still ends the session.
func (s *session) checkInteractionClock(now time.Time) {
	meter := s.interaction
	if meter == nil || meter.final || now.Sub(meter.lastStated) < s.manager.timing.InteractionSilence {
		return
	}
	meter.observeClock(now)
	s.offerInteraction(now, false)
}

// settleInteraction completes the bill of a socket that ended without the
// vendor's final totals.
func (s *session) settleInteraction(now time.Time) {
	if s.interaction == nil {
		return
	}
	if !s.interaction.final {
		s.interaction.observeClock(now)
	}
	s.enqueueInteraction(now, true)
}
