package ciguard_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/tools/ciguard"
)

const (
	noIPv6Step = "      - run: sudo sysctl -w net.ipv6.conf.default.disable_ipv6=1\n"
	suitesStep = "      - run: |\n          mkdir -p out\n          go run ./cmd/packagesuites\n"
	selectStep = "      - run: |\n          go run ./cmd/packagesuites -graph graph.json \\\n            -select > selection.txt\n"
	jobHead    = "name: suites\non: push\njobs:\n  suites:\n    runs-on: ubuntu-latest\n    steps:\n"
)

func containerAddressProblems(t *testing.T, steps string) []string {
	t.Helper()
	root := t.TempDir()
	dir := filepath.Join(root, ".github", "workflows")
	require.NoError(t, os.MkdirAll(dir, 0o750))
	require.NoError(t, os.WriteFile(filepath.Join(dir, "suites.yml"), []byte(jobHead+steps), 0o600))
	problems, err := ciguard.ContainerAddressProblems(root)
	require.NoError(t, err)

	return problems
}

// @scenario "A container removed during a browser suite does not change the runner's addresses"
func TestContainerAddresses(t *testing.T) {
	assert.Empty(t, containerAddressProblems(t, noIPv6Step+suitesStep))
	assert.Empty(t, containerAddressProblems(t, "      - run: pnpm lint\n"))
	assert.Empty(t, containerAddressProblems(t, selectStep), "a job that only lists the suites")
	assert.Empty(t, containerAddressProblems(t, selectStep+noIPv6Step+suitesStep))

	for name, steps := range map[string]string{
		"no step":                     suitesStep,
		"lists, then runs":            selectStep + suitesStep,
		"lists and runs in one step":  selectStep + "          go run ./cmd/packagesuites\n",
		"runs over several lines":     "      - run: |\n          go run ./cmd/packagesuites \\\n            -max-shards 8\n",
		"set too late":                suitesStep + noIPv6Step,
		"left on":                     strings.Replace(noIPv6Step, "=1", "=0", 1) + suitesStep,
		"commented out":               "      - run: 'true # sudo sysctl -w net.ipv6.conf.default.disable_ipv6=1'\n" + suitesStep,
		"set in the suites' own step": suitesStep + "          sudo sysctl -w net.ipv6.conf.default.disable_ipv6=1\n",
		"skipped step":                strings.Replace(noIPv6Step, "\n", "\n        if: ${{ false }}\n", 1) + suitesStep,
		"skipped in the script":       "      - run: |\n          if false; then\n            sudo sysctl -w net.ipv6.conf.default.disable_ipv6=1\n          fi\n" + suitesStep,
		"existing interface":          strings.Replace(noIPv6Step, "default", "eth0", 1) + suitesStep,
	} {
		assert.Contains(t, strings.Join(containerAddressProblems(t, steps), "\n"), "removed container", name)
	}
}

// @scenario "A container removed during a browser suite does not change the runner's addresses"
func TestContainerAddressesInThisRepository(t *testing.T) {
	problems, err := ciguard.ContainerAddressProblems(filepath.Join("..", ".."))
	require.NoError(t, err)
	assert.Empty(t, problems)
}
