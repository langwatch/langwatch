package domain

import (
	"strings"
	"time"
)

// MemoryReading is what haven itself knows about the machine's memory: a level,
// and whether the memory could be read at all.
type MemoryReading struct {
	Level Pressure
	Known bool
}

// ReadMemory classifies one sample.
func ReadMemory(m MemStat) MemoryReading {
	return MemoryReading{Level: ClassifyPressure(m), Known: m.Known()}
}

// PublishedMemory is the daemon's reading, ok only when a queue may act on it: a
// fresh record of a known version. A green record with no available figure comes
// from a daemon that could not read the memory, so the caller measures instead.
func PublishedMemory(rec PressureRecord, ok bool, now time.Time) (MemoryReading, bool) {
	if !ok || rec.Version != PressureRecordVersion || now.Sub(rec.WrittenAt) > PressureStaleAfter {
		return MemoryReading{}, false
	}
	level := ReadPressure(rec, ok, now)
	if level == Green && rec.Capacity.AvailableBytes == 0 {
		return MemoryReading{}, false
	}
	return MemoryReading{Level: level, Known: true}, true
}

// PublishedRecord is the daemon's record as a reader found it.
type PublishedRecord struct {
	Record PressureRecord
	Found  bool
}

// SettleReadings is what the daemon published, with whatever it lacks measured
// now: measure samples the memory and the 1-minute load, and runs at most once.
func SettleReadings(published PublishedRecord, now time.Time, measure func() (MemStat, MachineLoad)) (MemoryReading, CapacityReading) {
	memory, known := PublishedMemory(published.Record, published.Found, now)
	capacity, fresh := ReadCapacity(published.Record, published.Found, now)
	if known && fresh {
		return memory, capacity
	}
	mem, load := measure()
	if !known {
		memory = ReadMemory(mem)
	}
	if !fresh {
		capacity = MeasureCapacity(CapacityNormal, load)
	}
	return memory, capacity
}

// QueuePressureRequest is everything QueuePressure decides from.
type QueuePressureRequest struct {
	// Hint is CHECK_PRESSURE, the level a launcher or a person set at the start.
	Hint   string
	Memory MemoryReading
	// AtLaunch is a run's first look; later looks believe the machine.
	AtLaunch bool
	CI       string
}

// QueuePressureLevel is the level the check queue admits against.
type QueuePressureLevel struct {
	Level Pressure
	// Hinted marks a level that came from CHECK_PRESSURE, so it holds for this
	// run alone and says nothing about the machine.
	Hinted bool
	// Unread marks a level assumed because the memory could not be read.
	Unread bool
}

// QueuePressure resolves the level for a run. A CHECK_PRESSURE level counts at
// launch and for as long as haven cannot read the memory; a misspelled one is
// ignored, like a CHECK_SLOTS typo. CI reads green: a runner runs one job and
// its queue is off. Unread memory holds the queue to one check.
func QueuePressure(r QueuePressureRequest) QueuePressureLevel {
	hint, hinted := parsePressure(r.Hint)
	switch {
	case hinted && (r.AtLaunch || !r.Memory.Known):
		return QueuePressureLevel{Level: hint, Hinted: true}
	case isTruthyEnv(r.CI):
		return QueuePressureLevel{Level: Green}
	case r.Memory.Known:
		return QueuePressureLevel{Level: r.Memory.Level}
	default:
		return QueuePressureLevel{Level: Red, Unread: true}
	}
}

func parsePressure(raw string) (Pressure, bool) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "green":
		return Green, true
	case "amber":
		return Amber, true
	case "red":
		return Red, true
	}
	return Green, false
}
