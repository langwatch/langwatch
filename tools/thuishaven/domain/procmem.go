package domain

import (
	"strconv"
	"strings"
)

// ParseMeminfo reads the queue's memory figures from Linux's /proc/meminfo.
// ok is false when the total or the available figure is missing. An available
// figure of zero reads as one byte: zero is how MemStat says it was not read.
func ParseMeminfo(raw string) (m MemStat, ok bool) {
	kib := map[string]uint64{}
	for line := range strings.SplitSeq(raw, "\n") {
		name, rest, found := strings.Cut(line, ":")
		if !found {
			continue
		}
		fields := strings.Fields(rest)
		if len(fields) == 0 {
			continue
		}
		if n, err := strconv.ParseUint(fields[0], 10, 64); err == nil {
			kib[name] = n
		}
	}
	available, read := kib["MemAvailable"]
	if read {
		available = max(available<<10, 1)
	}
	m = MemStat{
		Procfs:         true,
		TotalBytes:     kib["MemTotal"] << 10,
		AvailableBytes: available,
		SwapTotalBytes: kib["SwapTotal"] << 10,
		SwapUsedBytes:  (kib["SwapTotal"] - min(kib["SwapFree"], kib["SwapTotal"])) << 10,
	}
	return m, m.Known()
}

// ParseMemoryStall reads the "full avg60" percentage from Linux's
// /proc/pressure/memory; ok is false on a kernel without that line.
func ParseMemoryStall(raw string) (percent float64, ok bool) {
	for line := range strings.SplitSeq(raw, "\n") {
		fields := strings.Fields(line)
		if len(fields) == 0 || fields[0] != "full" {
			continue
		}
		for _, field := range fields[1:] {
			if value, found := strings.CutPrefix(field, "avg60="); found {
				percent, err := strconv.ParseFloat(value, 64)
				return percent, err == nil
			}
		}
	}
	return 0, false
}
