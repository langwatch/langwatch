package ciguard

import (
	"fmt"
	"regexp"
	"slices"

	"github.com/langwatch/langwatch/pkg/ciscan"
)

// Spec: specs/ci/browser-test-lane.feature

// The setting applies to interfaces created after it, so it goes before any suite's containers.
var (
	noContainerIPv6  = regexp.MustCompile(`(?m)^\s*sudo sysctl -w net\.ipv6\.conf\.default\.disable_ipv6=1\s*$`)
	runsPackageSuite = regexp.MustCompile(`(?m)^\s*go run \./cmd/packagesuites\b`)
)

// ContainerAddressProblems reports every job that runs the package suites, browser lanes
// among them, on a runner where a container coming or going changes the IP addresses.
func ContainerAddressProblems(root string) ([]string, error) {
	workflows, err := ciscan.LoadAll(root)
	if err != nil {
		return nil, err
	}
	var problems []string
	for _, w := range workflows {
		for _, name := range w.JobNames() {
			if !changesAddresses(w.Jobs[name].Steps) {
				continue
			}
			problems = append(problems, fmt.Sprintf(
				"%s job %q runs the package suites without `sudo sysctl -w net.ipv6.conf.default.disable_ipv6=1` in an earlier step, so a removed container fails a browser suite",
				w.Path, name))
		}
	}

	return problems, nil
}

// changesAddresses reports whether the steps run the package suites before turning IPv6 off.
func changesAddresses(steps []ciscan.Step) bool {
	suites := slices.IndexFunc(steps, func(s ciscan.Step) bool { return runsPackageSuite.MatchString(s.Run) })
	off := slices.IndexFunc(steps, func(s ciscan.Step) bool { return noContainerIPv6.MatchString(s.Run) })

	return suites != -1 && (off == -1 || off > suites)
}
