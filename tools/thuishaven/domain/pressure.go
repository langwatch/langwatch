package domain

import "time"

// Pressure is how much trouble the machine is in. It is deliberately coarse:
// three levels, each with one response, so a reader can tell what haven will do
// without knowing the thresholds. See ADR-090.
type Pressure int

const (
	// Green is an unloaded machine: admit heavy runs at full width, demote nothing.
	Green Pressure = iota
	// Amber demotes the unfocused stacks and stops admitting at full width. It
	// does not refuse work.
	Amber
	// Red additionally refuses a heavy run that finds no free slot.
	Red
)

// String renders a level for the doctor.
func (p Pressure) String() string {
	switch p {
	case Amber:
		return "amber"
	case Red:
		return "red"
	default:
		return "green"
	}
}

// MemStat is what the machine reports about its own memory right now.
//
// Summed process RSS is deliberately absent. GroupRSS sums `ps` output, which
// double-counts shared pages and overstates by several GB — it is fine for
// "what is this stack roughly costing" in the doctor, and wrong as a control
// input. The honest signals are how hard the compressor is working and whether
// swap is filling.
type MemStat struct {
	TotalBytes uint64
	// CompressedBytes is the memory the compressor OCCUPIES, not the (much
	// larger) amount it has stored. On the machine that motivated ADR-090 those
	// two read 2 GiB and 10 GiB; quoting the wrong one overstates by five times.
	CompressedBytes uint64
	SwapUsedBytes   uint64
	SwapTotalBytes  uint64
	// AvailableBytes is free, inactive and speculative pages: what the machine
	// can hand out without paging. Zero when unread.
	AvailableBytes uint64
	// Procfs marks a Linux sample, which has no compressor to judge by.
	Procfs bool
	// StallPercent is the share of the last minute in which every runnable task
	// waited for memory (the "full avg60" line of Linux's /proc/pressure/memory).
	StallPercent float64
}

// Known reports that the sample says how much memory is available. Without it
// the check queue holds back (QueuePressure).
func (m MemStat) Known() bool { return m.TotalBytes > 0 && m.AvailableBytes > 0 }

// Pressure thresholds, as fractions. Picked from what was observed on a
// laptop running several worktrees, not from anything the OS enforces — so
// they are a heuristic, and ADR-090 says so rather than implying it measured
// a limit the system actually applies.
const (
	redSwapFraction   = 0.75
	amberCompFraction = 0.10
	redCompFraction   = 0.20
)

// Linux thresholds. Red is the line at which one more compiler has pushed a
// shared machine into swap: under a fifth available, a tenth of the last minute
// spent stalled on memory, or amber with swap all but full. Full swap alone is
// no level: Linux leaves cold pages there long after the shortage has passed.
const (
	redAvailableFraction   = 0.20
	amberAvailableFraction = 0.25
	redSwapFullFraction    = 0.95
	redStallPercent        = 10
)

// ClassifyPressure reads a level off the machine. An undetectable machine is
// green: a governor that cannot see must not throttle.
//
// The compressor alone can raise the level; swap only escalates a busy
// compressor to red. macOS keeps swap in use for hours after pressure ends, so
// swap alone throttled every unfocused stack 20x on a machine 86% free.
func ClassifyPressure(m MemStat) Pressure {
	if m.TotalBytes == 0 {
		return Green
	}
	if m.Procfs {
		return classifyProcfs(m)
	}
	compFraction := float64(m.CompressedBytes) / float64(m.TotalBytes)
	swapFraction := 0.0
	if m.SwapTotalBytes > 0 {
		swapFraction = float64(m.SwapUsedBytes) / float64(m.SwapTotalBytes)
	}
	switch {
	case compFraction > redCompFraction || (swapFraction > redSwapFraction && compFraction > amberCompFraction):
		return Red
	case compFraction > amberCompFraction:
		return Amber
	default:
		return Green
	}
}

// classifyProcfs reads the level off a Linux sample. One with no available
// figure is green here, as any unreadable machine is; the queue holds back.
func classifyProcfs(m MemStat) Pressure {
	if !m.Known() {
		return Green
	}
	available := float64(m.AvailableBytes) / float64(m.TotalBytes)
	swapFull := m.SwapTotalBytes > 0 && float64(m.SwapUsedBytes)/float64(m.SwapTotalBytes) > redSwapFullFraction
	switch {
	case available < redAvailableFraction || m.StallPercent >= redStallPercent:
		return Red
	case available < amberAvailableFraction && swapFull:
		return Red
	case available < amberAvailableFraction:
		return Amber
	default:
		return Green
	}
}

// heavyRunBudget is what one heavy run is assumed to want. Sized from the
// measured 573 MB per vitest fork times a default width, rounded to something
// a reader can hold in their head.
const heavyRunBudget = uint64(3) << 30

// CallerKind is who asked for a heavy run. It decides the wait ceiling, because
// it decides the prompt-cache floor.
//
// Measured across 40 transcripts (14,121 cache-writing requests, ~53M
// cache-write tokens): sub-agent sessions write the five-minute cache 100% of
// the time and main sessions write the one-hour cache 100% of the time, with no
// request writing both. So a sub-agent parked past five minutes returns to a
// cold cache, and a main session has an hour of headroom.
type CallerKind int

const (
	// SubAgent holds the five-minute cache. This is the population that expires,
	// and the one a fleet of parallel agents is made of.
	SubAgent CallerKind = iota
	// MainSession holds the one-hour cache.
	MainSession
	// Interactive is a human at a terminal. Not an idle API session at all.
	Interactive
)

// CacheFloor is how long this caller can be idle before its prompt cache goes.
func (c CallerKind) CacheFloor() time.Duration {
	if c == SubAgent {
		return 5 * time.Minute
	}
	return time.Hour
}

// LongFailsafe is the existing wait ceiling from the shared check queue. It
// sits comfortably inside a one-hour floor, which is why only a sub-agent needs
// anything tighter.
const LongFailsafe = 30 * time.Minute

// subAgentCeiling leaves a minute of margin under the five-minute floor for the
// model's own round-trip after the tool returns.
const subAgentCeiling = 4 * time.Minute

// WaitCeiling is the longest haven may hold this caller waiting for a slot.
func (c CallerKind) WaitCeiling() time.Duration {
	if c == SubAgent {
		return subAgentCeiling
	}
	return LongFailsafe
}

// CallerFromAgentID reads the caller kind off the hook payload's agent id.
// Present means a sub-agent; absent means a main session.
//
// An absent agent id IS the main-session signal, so there is no third state to
// resolve: a caller that cannot be identified is indistinguishable from a main
// session and gets the long failsafe. Defaulting the other way would be the
// tighter ceiling but the wrong one far more often — every main session would
// be handed a sub-agent's cache floor and wait ceiling on the strength of a
// field that is empty by design, so the runs that queue would narrow and
// background under conditions where they had no need to.
func CallerFromAgentID(agentID string, interactive bool) CallerKind {
	switch {
	case interactive:
		return Interactive
	case agentID != "":
		return SubAgent
	default:
		return MainSession
	}
}

// PressureRecord is what the daemon publishes and other processes read.
// Versioned so a newer daemon and an older reader can disagree safely.
type PressureRecord struct {
	Version   int       `json:"version"`
	Level     string    `json:"level"`
	WrittenAt time.Time `json:"writtenAt"`
	// Capacity is the idle-headroom tier (domain/capacity.go); an older daemon
	// leaves it empty, which readers treat as no reading.
	Capacity CapacityReading `json:"capacity,omitzero"`
}

// PressureRecordVersion is the current record shape. A reader that does not
// know the version treats the record as absent.
const PressureRecordVersion = 1

// PressureStaleAfter is how old a record may be before it stops being believed.
// Generously more than the daemon's 10s tick, so an ordinary scheduling hiccup
// does not blind every reader on the machine.
const PressureStaleAfter = 90 * time.Second

// ReadPressure interprets a published record. Absent, unparseable, stale, or
// written by a version this build does not know all resolve to green, which
// disables narrowing and refusal — and nothing else. Slot counting never
// depends on this.
func ReadPressure(rec PressureRecord, ok bool, now time.Time) Pressure {
	if !ok || rec.Version != PressureRecordVersion {
		return Green
	}
	if now.Sub(rec.WrittenAt) > PressureStaleAfter {
		return Green
	}
	switch rec.Level {
	case "red":
		return Red
	case "amber":
		return Amber
	default:
		return Green
	}
}
