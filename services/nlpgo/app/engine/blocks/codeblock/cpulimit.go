package codeblock

import (
	"io/fs"
	"path"
	"strconv"
	"strings"
)

// cpuLimitOf is how many CPUs the process's control group may use, or 0 when it
// has no limit or names none. The Go runtime rounds the limit up to at least 2
// CPUs, so GOMAXPROCS cannot tell a quarter of a CPU from two.
func cpuLimitOf(root fs.FS) float64 {
	if limit := cgroupV2Limit(root); limit > 0 {
		return limit
	}
	// Version 1, as a container sees its own group.
	quota := readFields(root, "sys/fs/cgroup/cpu/cpu.cfs_quota_us")
	period := readFields(root, "sys/fs/cgroup/cpu/cpu.cfs_period_us")
	return cpusOf(append(quota, period...))
}

// cgroupV2Limit is the lowest limit from the process's own group up to the top
// one it can see: a parent's limit holds for its children too.
func cgroupV2Limit(root fs.FS) float64 {
	lowest := 0.0
	for group := cgroupV2Path(root); ; group = path.Dir(group) {
		limit := cpusOf(readFields(root, path.Join("sys/fs/cgroup", group, "cpu.max")))
		if limit > 0 && (lowest == 0 || limit < lowest) {
			lowest = limit
		}
		if group == "/" {
			return lowest
		}
	}
}

// cgroupV2Path is the process's group in the unified hierarchy, "/" when the
// kernel names none.
func cgroupV2Path(root fs.FS) string {
	content, err := fs.ReadFile(root, "proc/self/cgroup")
	if err != nil {
		return "/"
	}
	for line := range strings.Lines(string(content)) {
		if group, ok := strings.CutPrefix(strings.TrimSpace(line), "0::"); ok {
			return path.Join("/", group)
		}
	}
	return "/"
}

func readFields(root fs.FS, name string) []string {
	content, err := fs.ReadFile(root, name)
	if err != nil {
		return nil
	}
	return strings.Fields(string(content))
}

// cpusOf reads a quota and its period. "max", -1 and anything malformed are no
// limit.
func cpusOf(fields []string) float64 {
	if len(fields) != 2 {
		return 0
	}
	quota, quotaErr := strconv.ParseFloat(fields[0], 64)
	period, periodErr := strconv.ParseFloat(fields[1], 64)
	if quotaErr != nil || periodErr != nil || quota <= 0 || period <= 0 {
		return 0
	}
	return quota / period
}
