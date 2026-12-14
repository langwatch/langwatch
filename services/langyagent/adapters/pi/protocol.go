// Package pi drives a langy-worker subprocess, the TypeScript wrapper
// embedding the pi coding agent, over the stdio JSONL protocol documented in
// services/langyworker/PROTOCOL.md. The pool provisions and spawns through it,
// and the app drives each turn through the app.CodingAgent port it
// implements.
package pi

import (
	"encoding/json"

	"github.com/langwatch/langwatch/services/langyagent/domain"
)

// protocolVersion is the wire version this manager speaks. The wrapper
// announces its own in the ready event; version 1 is the only one that exists.
const protocolVersion = 1

// command is a manager -> wrapper line. One struct covers all five command
// types; omitempty keeps each wire line minimal. Field names match
// services/langyworker/src/protocol.ts exactly.
type command struct {
	Type        string `json:"type"`
	TurnID      string `json:"turnId,omitempty"`
	Prompt      string `json:"prompt,omitempty"`
	System      string `json:"system,omitempty"`
	ResumeToken string `json:"resumeToken,omitempty"`
	DeadlineMs  int64  `json:"deadlineMs,omitempty"`
	// Text (steer only) is the person's message for the named turn.
	Text string `json:"text,omitempty"`
	// Images (turn only) carry name, mediaType and base64 data, the same
	// field names as domain.TurnImage and the wrapper's TurnCommand.
	Images []domain.TurnImage `json:"images,omitempty"`
}

// planItem is one row of a wrapper plan event.
type planItem struct {
	Content string `json:"content"`
	Status  string `json:"status"`
}

// wireEvent is a wrapper -> manager line, decoded typed: every event type's
// fields share this one struct (json.Unmarshal leaves absent fields zero), so
// the reader does a single decode per line with no boxed-any allocation.
type wireEvent struct {
	Type     string `json:"type"`
	Protocol int    `json:"protocol"`
	// ready: whether the wrapper continued a persisted session its home still
	// held. Absent (an older wrapper) decodes false, which keeps the
	// transcript-seed path.
	Resumed bool   `json:"resumed"`
	TurnID  string `json:"turnId"`
	// delta / reasoning
	Text string `json:"text"`
	// tool lifecycle. IDs are opaque strings: the responses lane emits
	// composite ids ("call_...|fc_..."), never parse them.
	ID      string          `json:"id"`
	Name    string          `json:"name"`
	Input   json.RawMessage `json:"input"`
	Output  string          `json:"output"`
	IsError bool            `json:"isError"`
	// tool_end: the call ran in the developer's shared folder through the
	// local control path (a local_* tool, or bash while a folder is
	// connected). Absent, so false, when it ran in the sandbox.
	Local bool `json:"local"`
	// plan
	Items []planItem `json:"items"`
	// turn_done
	Outcome      string `json:"outcome"`
	ErrorMessage string `json:"errorMessage"`
	// handoff
	Seed string `json:"seed"`
	// guided_turn: the wrapper's guided turn end guard reporting what it did
	// (continued the turn, or gave up on a second bare end), which segment of
	// the turn it read (1, plus one per card answered inside the turn) and
	// what the turn owed, in the guard's own words.
	Event   string   `json:"event"`
	Segment int      `json:"segment"`
	Missing []string `json:"missing"`
	// retrying: a model call failed for a transient reason and is made again
	// after DelayMs; Attempt counts retries from 1 up to MaxAttempts.
	Attempt     int   `json:"attempt"`
	MaxAttempts int   `json:"maxAttempts"`
	DelayMs     int64 `json:"delayMs"`
}

// Event type discriminants (wrapper -> manager).
const (
	eventReady        = "ready"
	eventPong         = "pong"
	eventTurnStarted  = "turn_started"
	eventDelta        = "delta"
	eventReasoning    = "reasoning"
	eventToolStart    = "tool_start"
	eventToolUpdate   = "tool_update"
	eventToolEnd      = "tool_end"
	eventPlan         = "plan"
	eventGuidedTurn   = "guided_turn"
	eventRetrying     = "retrying"
	eventRetrySettled = "retry_settled"
	eventTurnDone     = "turn_done"
	eventHandoff      = "handoff"
)

// guided_turn event kinds, logged under these names so a log grep finds them.
const (
	guidedTurnContinued = "guided_turn_continued"
	guidedTurnBareEnd   = "guided_turn_bare_end"
)

// turn_done outcomes.
const (
	outcomeOK      = "ok"
	outcomeError   = "error"
	outcomeAborted = "aborted"
)

// isTerminal reports whether an event type closes its turn. PROTOCOL.md
// invariant 1: exactly one terminal per turnId, and nothing follows it.
func isTerminal(t string) bool {
	return t == eventTurnDone || t == eventHandoff
}
