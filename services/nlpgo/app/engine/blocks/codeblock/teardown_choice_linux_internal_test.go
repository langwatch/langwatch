//go:build linux

package codeblock

import (
	"os"
	"os/exec"
	"syscall"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"golang.org/x/sys/unix"
)

// @scenario "off AWS Lambda, teardown never sweeps for strays"
func TestChooseTeardownSweepsForStraysOnlyOnLambda(t *testing.T) {
	refused := func() bool { return false }
	allowed := func() bool { return true }
	cases := []struct {
		name       string
		groupHolds bool
		confinable func() bool
		onLambda   bool
		want       runTeardown
	}{
		{"the group holds", true, refused, true, teardownGroup},
		{"confinement holds", false, allowed, true, teardownConfined},
		{"on Lambda with neither", false, refused, true, teardownStrays},
		{"elsewhere with neither", false, refused, false, teardownGroup},
		{"elsewhere with confinement", false, allowed, false, teardownConfined},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			assert.Equal(t, c.want, chooseTeardown(c.groupHolds, c.confinable, c.onLambda))
		})
	}
}

// @scenario "off AWS Lambda, an engine that is its container's PID 1 claims no orphan by adoption alone"
func TestSweepClaimsByAdoptionOnlyWhereAdoptionTiesTheOrphanToARun(t *testing.T) {
	// A real process stands in for the orphan, so its command line is real.
	cmd := exec.Command("sleep", "30")
	require.NoError(t, cmd.Start())
	t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
	entry, ok := readProcEntry(cmd.Process.Pid)
	require.True(t, ok)
	itsOwn, runner := commandLine(cmd.Args), commandLine([]string{"python3", "-s", "-c", "runner"})

	savedSubreaper, savedParent, savedStart := subreaperActive, engineParent, engineStartTicks
	t.Cleanup(func() { subreaperActive, engineParent, engineStartTicks = savedSubreaper, savedParent, savedStart })
	subreaperActive, engineStartTicks = true, entry.startTicks-1
	cases := []struct {
		name         string
		selfPid      int
		engineParent int
		strays       bool
		ppid         int
		argv         string
		want         bool
	}{
		{"an engine that is PID 1 adopts every orphan in the container", 1, 0, false, 1, runner, false},
		{"as PID 1, a fork that never exec'd still runs the interpreter's command line", 1, 0, false, 1, itsOwn, true},
		{"an engine below PID 1 adopts only its own descendants", 40, 1, false, 40, runner, true},
		{"on Lambda the stray sweep still claims an orphan of PID 1", 1, 0, true, 1, runner, true},
		{"on Lambda the sweep claims one the engine's parent adopted", 40, 7, true, 7, runner, true},
		{"no parent is no adopter: an exec session's root", 1, 0, true, 0, itsOwn, false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			engineParent = c.engineParent
			orphan := entry
			orphan.ppid = c.ppid
			// No token and no directory: the verdict rests on adoption alone.
			run := runScope{pid: 900, pgid: 900, argv: c.argv, strays: c.strays}
			pass := sweep{scope: run, selfPid: c.selfPid, live: map[int]uint64{}}
			assert.Equal(t, c.want, pass.claims(orphan))
		})
	}
}

// @scenario "off AWS Lambda, an engine that is its container's PID 1 claims no orphan by adoption alone"
func TestSweepCollectsADeadChildOfTheEngineButNotARunsInterpreter(t *testing.T) {
	// A killed fork has no command line left to tie it by; as the engine's
	// child, only the engine can collect it.
	cmd := exec.Command("true")
	require.NoError(t, cmd.Start())
	t.Cleanup(func() { _ = cmd.Wait() })
	var entry procEntry
	require.Eventually(t, func() bool {
		var ok bool
		entry, ok = readProcEntry(cmd.Process.Pid)
		return ok && entry.zombie
	}, 5*time.Second, 10*time.Millisecond)

	saved := subreaperActive
	t.Cleanup(func() { subreaperActive = saved })
	subreaperActive = false // as when the engine is PID 1: adoption alone claims nothing
	run := runScope{pid: 900, pgid: 900, argv: commandLine([]string{"python3", "-s", "-c", "runner"})}
	dead := sweep{scope: run, selfPid: os.Getpid(), live: map[int]uint64{}}
	assert.True(t, dead.claims(entry), "a dead child of the engine is left uncollected")
	running := sweep{scope: run, selfPid: os.Getpid(), live: map[int]uint64{entry.pid: entry.startTicks}}
	assert.False(t, running.claims(entry), "an execution's own interpreter is its exec.Cmd's to collect")
}

// @scenario "teardown signals a swept process only while its pid still names it"
func TestKillClaimedSparesAPidThatNamesAnotherProcess(t *testing.T) {
	cmd := exec.Command("sleep", "30")
	require.NoError(t, cmd.Start())
	t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
	entry, ok := readProcEntry(cmd.Process.Pid)
	require.True(t, ok)

	stale := entry
	stale.startTicks++
	killClaimed(stale)
	time.Sleep(50 * time.Millisecond)
	after, ok := readProcEntry(entry.pid)
	require.True(t, ok)
	require.False(t, after.zombie, "a pid whose start time changed must not be killed")

	killClaimed(entry)
	state, err := cmd.Process.Wait()
	require.NoError(t, err)
	status, ok := state.Sys().(syscall.WaitStatus)
	require.True(t, ok)
	assert.Equal(t, syscall.SIGKILL, status.Signal())
}

// @scenario "teardown signals a swept process only while its pid still names it"
func TestKillClaimedFallsBackWhenThePidfdSignalIsRefused(t *testing.T) {
	refuse := func(int, syscall.Signal, *unix.Siginfo, int) error { return unix.EPERM }
	saved := pidfdSendSignal
	pidfdSendSignal = refuse
	t.Cleanup(func() { pidfdSendSignal = saved })
	cmd := exec.Command("sleep", "30")
	require.NoError(t, cmd.Start())
	t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
	entry, ok := readProcEntry(cmd.Process.Pid)
	require.True(t, ok)

	killClaimed(entry)
	state, err := cmd.Process.Wait()
	require.NoError(t, err)
	status, ok := state.Sys().(syscall.WaitStatus)
	require.True(t, ok)
	assert.Equal(t, syscall.SIGKILL, status.Signal(), "a refused pidfd signal falls back to kill")
}

// @scenario "the start-up record names what the platform refused"
func TestPlatformRefusalsNameEachPrctl(t *testing.T) {
	enableProcessHardening()
	keys := map[string]bool{}
	for _, field := range platformRefusals() {
		keys[field.Key] = field.String != ""
	}
	assert.Equal(t, map[string]bool{"prctl": true, "subreaper": true, "confinement": true}, keys)
}
