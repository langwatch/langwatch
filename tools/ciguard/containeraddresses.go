package ciguard

import (
	"fmt"
	"regexp"
	"slices"
	"strings"

	"github.com/langwatch/langwatch/pkg/ciscan"
)

// Spec: specs/ci/browser-test-lane.feature

// noContainerIPv6 is a step's whole script, so nothing around it can skip it. It applies to
// interfaces created after it, so it goes before any suite's containers.
const noContainerIPv6 = "sudo sysctl -w net.ipv6.conf.default.disable_ipv6=1"

var (
	packageSuitesCommand = regexp.MustCompile(`(?m)^\s*go run \./cmd/packagesuites\b[^\n;&|]*`)
	selectFlag           = regexp.MustCompile(`\s--?select(\s|$)`)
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
				"%s job %q runs the package suites without an earlier step that always runs %#q and nothing else, so a removed container fails a browser suite",
				w.Path, name, noContainerIPv6))
		}
	}

	return problems, nil
}

// changesAddresses reports whether the steps run the package suites before turning IPv6 off.
func changesAddresses(steps []ciscan.Step) bool {
	suites := slices.IndexFunc(steps, func(s ciscan.Step) bool { return runsPackageSuites(s.Run) })
	off := slices.IndexFunc(steps, func(s ciscan.Step) bool { return s.If == "" && strings.TrimSpace(s.Run) == noContainerIPv6 })

	return suites != -1 && (off == -1 || off > suites)
}

// runsPackageSuites reports whether a script runs the suites: with -select the command only
// lists them.
func runsPackageSuites(script string) bool {
	joined := strings.ReplaceAll(script, "\\\n", " ")

	return slices.ContainsFunc(packageSuitesCommand.FindAllString(joined, -1), func(command string) bool {
		return !selectFlag.MatchString(command)
	})
}
