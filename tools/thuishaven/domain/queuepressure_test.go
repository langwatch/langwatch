package domain

import (
	"testing"
	"time"
)

const meminfoSample = `MemTotal:       32000000 kB
MemFree:          500000 kB
MemAvailable:    8000000 kB
SwapTotal:      16000000 kB
SwapFree:        4000000 kB
`

// @scenario "Linux memory is read from its own accounts"
func TestParseMeminfo(t *testing.T) {
	m, ok := ParseMeminfo(meminfoSample)
	want := MemStat{TotalBytes: 32000000 << 10, AvailableBytes: 8000000 << 10, SwapTotalBytes: 16000000 << 10, SwapUsedBytes: 12000000 << 10, Procfs: true}
	if !ok || m != want {
		t.Fatalf("got %+v %v, want %+v", m, ok, want)
	}
	if m, ok := ParseMeminfo("MemTotal: 32000000 kB\n"); ok || m.Known() {
		t.Fatalf("no available figure is no reading, got %+v %v", m, ok)
	}
	if m, ok := ParseMeminfo("MemTotal: 32000000 kB\nMemAvailable: 0 kB\n"); !ok || ClassifyPressure(m) != Red {
		t.Fatalf("nothing available is a red reading, got %+v %v", m, ok)
	}
}

// @scenario "Linux memory is read from its own accounts"
func TestParseMemoryStall(t *testing.T) {
	raw := "some avg10=18.66 avg60=28.87 avg300=17.37 total=31\nfull avg10=6.54 avg60=9.23 avg300=5.48 total=15\n"
	if got, ok := ParseMemoryStall(raw); !ok || got != 9.23 {
		t.Fatalf("got %v %v, want the full line's avg60", got, ok)
	}
	if _, ok := ParseMemoryStall("nope"); ok {
		t.Fatal("a file in another shape is no reading")
	}
}

// @scenario "Linux memory is classified by what is available, stalls and swap"
func TestClassifyPressureOnLinux(t *testing.T) {
	linux := func(availableGiB uint64, swapUsedGiB uint64, stall float64) MemStat {
		return MemStat{Procfs: true, TotalBytes: 100 * gib, AvailableBytes: availableGiB * gib, SwapTotalBytes: 100 * gib, SwapUsedBytes: swapUsedGiB * gib, StallPercent: stall}
	}
	cases := []struct {
		name string
		in   MemStat
		want Pressure
	}{
		{"15% available is green", linux(15, 0, 0), Green},
		{"under 15% is amber", linux(14, 0, 0), Amber},
		{"a tenth is still amber", linux(10, 0, 0), Amber},
		{"under a tenth is red", linux(9, 0, 0), Red},
		{"a stalled machine is red whatever is available", linux(60, 0, 10), Red},
		{"full swap turns amber red", linux(14, 96, 0), Red},
		{"full swap alone stays green", linux(40, 100, 0), Green},
		{"an unread machine is green for the stacks", MemStat{Procfs: true, TotalBytes: 100 * gib}, Green},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := ClassifyPressure(c.in); got != c.want {
				t.Fatalf("got %s, want %s", got, c.want)
			}
		})
	}
}

// @scenario "CHECK_PRESSURE is a hint for the start of a run"
// @scenario "Memory that cannot be read holds the queue to one check"
// @scenario "CI keeps the runtime limits it had before the pressure policy"
func TestQueuePressure(t *testing.T) {
	green, red := MemoryReading{Level: Green, Known: true}, MemoryReading{Level: Red, Known: true}
	unread := MemoryReading{}
	cases := []struct {
		name string
		in   QueuePressureRequest
		want QueuePressureLevel
	}{
		{"a hint decides the start", QueuePressureRequest{Hint: "red", Memory: green, AtLaunch: true}, QueuePressureLevel{Level: Red, Hinted: true}},
		{"case and spaces do not matter", QueuePressureRequest{Hint: " AMBER ", Memory: green, AtLaunch: true}, QueuePressureLevel{Level: Amber, Hinted: true}},
		{"a reading replaces a red hint", QueuePressureRequest{Hint: "red", Memory: green}, QueuePressureLevel{Level: Green}},
		{"a reading replaces a green hint", QueuePressureRequest{Hint: "green", Memory: red}, QueuePressureLevel{Level: Red}},
		{"the hint stands while memory is unread", QueuePressureRequest{Hint: "amber", Memory: unread}, QueuePressureLevel{Level: Amber, Hinted: true}},
		{"a typo is ignored", QueuePressureRequest{Hint: "bananas", Memory: red, AtLaunch: true}, QueuePressureLevel{Level: Red}},
		{"unread memory without a hint is red", QueuePressureRequest{Memory: unread, AtLaunch: true}, QueuePressureLevel{Level: Red, Unread: true}},
		{"CI reads green", QueuePressureRequest{Memory: red, CI: " true "}, QueuePressureLevel{Level: Green}},
		{"CI reads green with unread memory", QueuePressureRequest{Memory: unread, CI: "1"}, QueuePressureLevel{Level: Green}},
		{"CI=false is not CI", QueuePressureRequest{Memory: red, CI: "false"}, QueuePressureLevel{Level: Red}},
		{"a hint wins under CI", QueuePressureRequest{Hint: "red", Memory: green, CI: "true", AtLaunch: true}, QueuePressureLevel{Level: Red, Hinted: true}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := QueuePressure(c.in); got != c.want {
				t.Fatalf("got %+v, want %+v", got, c.want)
			}
		})
	}
}

// @scenario "A slot reads the published memory pressure instead of measuring it"
// @scenario "A slot measures the pressure when no fresh level is published"
func TestSettleReadings(t *testing.T) {
	now := time.Now()
	measured := MemStat{TotalBytes: 100 * gib, AvailableBytes: 5 * gib, Procfs: true}
	record := func(change func(*PressureRecord)) PressureRecord {
		rec := PressureRecord{
			Version: PressureRecordVersion, Level: "amber", WrittenAt: now.Add(-5 * time.Second),
			Capacity: CapacityReading{Tier: CapacityNormal, Load1: 3, AvailableBytes: 50 * gib},
		}
		if change != nil {
			change(&rec)
		}
		return rec
	}
	cases := []struct {
		name     string
		rec      PressureRecord
		ok       bool
		want     Pressure
		measures int
	}{
		{"a fresh record is believed without probing", record(nil), true, Amber, 0},
		{"a missing record is measured", PressureRecord{}, false, Red, 1},
		{"an unknown version is measured", record(func(r *PressureRecord) { r.Version = 99 }), true, Red, 1},
		{"a stale record is measured", record(func(r *PressureRecord) { r.WrittenAt = now.Add(-PressureStaleAfter - time.Second) }), true, Red, 1},
		{"a green record that never read the memory is measured", record(func(r *PressureRecord) { r.Level, r.Capacity.AvailableBytes = "green", 0 }), true, Red, 1},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			measures := 0
			memory, _ := SettleReadings(PublishedRecord{Record: c.rec, Found: c.ok}, now, func() (MemStat, MachineLoad) {
				measures++
				return measured, SampleLoad(2, 10, measured)
			})
			if memory != (MemoryReading{Level: c.want, Known: true}) || measures != c.measures {
				t.Fatalf("got %+v after %d probes, want %s after %d", memory, measures, c.want, c.measures)
			}
		})
	}
}
