// Package voicesession supervises brokered voice calls: one server-side
// socket per call that carries events only, read for usage and used to end
// the call. Media never reaches this process.
package voicesession

import (
	"fmt"
	"math"
	"time"

	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// The observers below turn one vendor server event into what it means for
// metering. They are pure and hold no socket, so a frame-by-frame relay can
// call them on the frames it forwards.

// Observation is one usage report read off a vendor server event.
type Observation struct {
	// ReportKey names the report so a resend is recorded once.
	ReportKey string
	// PricedAs is domain.RealtimePricedAsTranscription for input transcription.
	PricedAs string
	// Model rates the report under another model, by the vendor's name or its
	// catalog id. Empty for the session's own.
	Model string
	Usage domain.Usage
}

// Event is what one vendor server event means for a supervised call.
type Event struct {
	// At is when the event was read off the vendor's socket. Zero means now.
	At time.Time
	// Usage is the report the event carries, when it carries one.
	Usage *Observation
	// Seconds is OpenAI Live's cumulative session duration. Read it only
	// when HasSeconds is set, and never sum two of them.
	Seconds    float64
	HasSeconds bool
	// Closed is set when the vendor says the session is over.
	Closed      bool
	CloseReason string
	// Transcriber is the transcription model a Realtime session now runs, by
	// the vendor's own name. Empty when the event states none.
	Transcriber string

	// Totals is Google Live Interactions' running usage of the interaction.
	Totals *InteractionTotals
	// Started and Failed are the vendor taking the session and stating an
	// error. Reconnect is the vendor asking the client for a new socket.
	Started   bool
	Failed    bool
	Reconnect bool
}

func (e Event) readAt() time.Time {
	if e.At.IsZero() {
		return time.Now()
	}
	return e.At
}

// empty reports an event the supervisor has nothing to do with.
func (e Event) empty() bool {
	return e.Usage == nil && e.Totals == nil && !e.HasSeconds && e.Transcriber == "" &&
		!e.Closed && !e.Started && !e.Failed && !e.Reconnect
}

// OpenAI Live server events the supervisor reads. Everything else is dropped.
const (
	liveEventStarted  = "session.started"
	liveEventUsage    = "session.usage.updated"
	liveEventClosed   = "session.closed"
	liveEventEnvelope = "response.event"

	liveEventInputAudio  = "session.input_audio.append"
	liveEventOutputAudio = "session.output_audio.delta"

	responsesEventCompleted = "response.completed"
)

// PeekEventType reads the type of a vendor event without building a parsed
// tree. It also works on the first bytes of a frame, which is how a large
// audio frame is recognized before the rest of it is read.
func PeekEventType(frame []byte) string {
	return gjson.GetBytes(frame, "type").String()
}

// IsReflectedAudio reports whether an OpenAI Live event carries the call's
// audio, which the sideband receives as base64 and must never keep.
func IsReflectedAudio(eventType string) bool {
	return eventType == liveEventInputAudio || eventType == liveEventOutputAudio
}

// The Realtime events that state the session's configuration as it stands.
const (
	realtimeEventCreated = "session.created"
	realtimeEventUpdated = "session.updated"
)

// ObserveRealtimeEvent reads one Realtime server event: response.done keyed by
// the response id, an input transcription keyed by its item id, or the
// transcription model of a session that was created or updated.
func ObserveRealtimeEvent(frame []byte) Event {
	switch PeekEventType(frame) {
	case realtimeEventCreated, realtimeEventUpdated:
		return Event{Transcriber: gjson.GetBytes(frame, "session.audio.input.transcription.model").String()}
	}
	entry, ok := domain.ParseRealtimeSocketEvent(frame)
	if !ok {
		return Event{}
	}
	return Event{Usage: &Observation{
		ReportKey: entry.ReportKey,
		PricedAs:  entry.PricedAs,
		Usage:     entry.Usage,
	}}
}

// ObserveLiveEvent reads one OpenAI Live server event: the start, a cumulative
// duration snapshot, the close, or a delegated Responses completion.
func ObserveLiveEvent(frame []byte) Event {
	root := gjson.ParseBytes(frame)
	switch root.Get("type").String() {
	case liveEventStarted:
		return Event{Started: true}
	case liveEventUsage:
		seconds := root.Get("usage.seconds")
		return Event{Seconds: max(seconds.Float(), 0), HasSeconds: seconds.Type == gjson.Number}
	case liveEventClosed:
		seconds := root.Get("usage.seconds")
		return Event{
			Closed:      true,
			CloseReason: root.Get("reason").String(),
			Seconds:     max(seconds.Float(), 0),
			HasSeconds:  seconds.Type == gjson.Number,
		}
	case liveEventEnvelope:
		if usage, ok := observeDelegatedResponse(root.Get("event")); ok {
			return Event{Usage: &usage}
		}
	}
	return Event{}
}

// observeDelegatedResponse reads the token usage of a finished backend
// response, rated under the backend model and keyed by the response id.
func observeDelegatedResponse(event gjson.Result) (Observation, bool) {
	if event.Get("type").String() != responsesEventCompleted {
		return Observation{}, false
	}
	response := event.Get("response")
	id, usage := response.Get("id").String(), response.Get("usage")
	if id == "" || !usage.IsObject() {
		return Observation{}, false
	}
	return Observation{ReportKey: id, Model: response.Get("model").String(), Usage: ResponsesUsage(usage)}, true
}

// ResponsesUsage maps a Responses API usage object the way the Responses
// lane does: input_tokens includes what was read from the prompt cache and
// written to it, and both are also reported on their own.
func ResponsesUsage(usage gjson.Result) domain.Usage {
	in := int(max(usage.Get("input_tokens").Int(), 0))
	out := int(max(usage.Get("output_tokens").Int(), 0))
	return domain.Usage{
		PromptTokens:        in,
		CompletionTokens:    out,
		TotalTokens:         in + out,
		CacheReadTokens:     int(max(usage.Get("input_tokens_details.cached_tokens").Int(), 0)),
		CacheCreationTokens: int(max(usage.Get("input_tokens_details.cache_write_tokens").Int(), 0)),
		ReasoningTokens:     int(max(usage.Get("output_tokens_details.reasoning_tokens").Int(), 0)),
	}
}

// LiveMeter turns OpenAI Live's cumulative duration snapshots into deltas.
// A delta that was sent and not acknowledged is offered again unchanged, so
// a failed report is retried under the same key and counted once.
type LiveMeter struct {
	stated float64
	// estimated is the gateway's own measure since the vendor's last statement.
	estimated float64
	reported  float64
	lastKey   string
	lastSent  time.Time
	inflight  *liveDelta
}

type liveDelta struct {
	upTo        float64
	observation Observation
}

// Observe records the vendor's cumulative snapshot, which replaces an estimate.
// A snapshot below an earlier one is ignored, and what was reported stays billed.
func (m *LiveMeter) Observe(seconds float64) {
	m.stated, m.estimated = max(m.stated, seconds), 0
}

// Estimate records the gateway's own cumulative measure until the vendor states one.
func (m *LiveMeter) Estimate(seconds float64) {
	m.estimated = max(m.estimated, seconds)
}

// Seconds is the latest cumulative duration.
func (m *LiveMeter) Seconds() float64 { return max(m.stated, m.estimated) }

// Pending answers the delta to report now, if any. A new delta is offered
// at most once per minInterval unless force is set.
func (m *LiveMeter) Pending(now time.Time, minInterval time.Duration, force bool) (Observation, bool) {
	if m.inflight != nil {
		return m.inflight.observation, true
	}
	cumulative := m.Seconds()
	delta := math.Round((cumulative-m.reported)*1000) / 1000
	if delta <= 0 {
		return Observation{}, false
	}
	if !force && !m.lastSent.IsZero() && now.Sub(m.lastSent) < minInterval {
		return Observation{}, false
	}
	m.lastSent = now
	m.inflight = &liveDelta{upTo: cumulative, observation: Observation{
		ReportKey: liveReportKey(cumulative, m.lastKey),
		Usage:     domain.Usage{AudioSeconds: delta},
	}}
	return m.inflight.observation, true
}

// Behind reports whether an offered delta predates the latest snapshot, in
// which case more is left to report once it is recorded.
func (m *LiveMeter) Behind() bool {
	return m.inflight != nil && m.inflight.upTo < m.Seconds()
}

// Ack marks the offered delta as recorded.
func (m *LiveMeter) Ack() {
	if m.inflight == nil {
		return
	}
	m.reported = m.inflight.upTo
	m.lastKey = m.inflight.observation.ReportKey
	m.inflight = nil
}

// liveReportKey is u-<cumulative whole seconds>. Two reports inside the
// same second get the milliseconds appended, so the second is not dropped
// as a duplicate of the first.
func liveReportKey(cumulative float64, lastKey string) string {
	whole := int64(math.Floor(cumulative))
	key := fmt.Sprintf("u-%d", whole)
	if key != lastKey {
		return key
	}
	return fmt.Sprintf("u-%d-%03d", whole, int64(math.Round((cumulative-float64(whole))*1000)))
}
