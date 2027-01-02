//go:build linux

package codeblock_test

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/services/nlpgo/app/engine/blocks/codeblock"
)

// A readable process holding a credential disables code blocks, and the reason
// says what to do about that process: a shell that started the engine and a
// process in another PID namespace are not fixed by an execute-only binary.

const holderPidEnv = "NLPGO_TEST_HOLDER_PID"

// @scenario "a credential in the environment that starts the engine disables code blocks with advice to start it without one"
func TestCredentialHolder_TheProcessThatStartedTheEngine(t *testing.T) {
	// sh stays the engine's parent: the command after it keeps it from exec'ing.
	starter := []string{"/bin/sh", "-c", `"$0" "$@"; exit $?`, os.Args[0]}
	runChildCommand(t, starter, "holder-started-the-engine", roleSecretEnv+"="+credentialCanary)
}

// @scenario "a credential held in another PID namespace disables code blocks with advice that fits it"
func TestCredentialHolder_AProcessInAnotherPIDNamespace(t *testing.T) {
	// --kill-child ends the namespace with unshare: left running, the holder
	// would disable code blocks for every test after this one.
	unshare := []string{"unshare", "--user", "--pid", "--fork", "--kill-child"}
	if err := exec.Command(unshare[0], append(unshare[1:], "true")...).Run(); err != nil { //nolint:gosec // fixed arguments
		t.Skipf("this host cannot start a process in a PID namespace of its own: %v", err)
	}
	cmd := exec.Command(unshare[0], append(unshare[1:], "env", roleSecretEnv+"="+credentialCanary, "sleep", "120")...) //nolint:gosec // fixed arguments
	cmd.Env = []string{"PATH=" + os.Getenv("PATH")}
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	require.NoError(t, cmd.Start())
	holder := 0
	t.Cleanup(func() { endHolder(t, cmd, holder) })
	require.Eventually(t, func() bool {
		holder = childHolding(cmd.Process.Pid, credentialCanary)
		return holder != 0
	}, 5*time.Second, 20*time.Millisecond, "the process in the new namespace never took the credential")
	runChild(t, "holder-in-another-pid-namespace", holderPidEnv+"="+strconv.Itoa(holder))
}

// endHolder kills unshare's process group and waits until the holder is gone.
func endHolder(t *testing.T, cmd *exec.Cmd, holder int) {
	t.Helper()
	_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
	_, _ = cmd.Process.Wait()
	if holder == 0 {
		return
	}
	require.Eventually(t, func() bool { return processEnded(holder) }, 5*time.Second, 20*time.Millisecond,
		"process %d still holds the credential after its test", holder)
}

// processEnded reaps pid if it became this process's child (the engine under
// test marks itself subreaper), and reports it gone or a zombie.
func processEnded(pid int) bool {
	var status syscall.WaitStatus
	_, _ = syscall.Wait4(pid, &status, syscall.WNOHANG, nil)
	stat, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/stat")
	if err != nil {
		return true
	}
	fields := strings.Fields(string(stat[bytes.LastIndexByte(stat, ')')+1:]))
	return len(fields) > 0 && fields[0] == "Z"
}

// childHolding returns the child of parent whose environment holds value, or 0.
func childHolding(parent int, value string) int {
	entries, _ := os.ReadDir("/proc")
	for _, entry := range entries {
		pid, err := strconv.Atoi(entry.Name())
		if err != nil {
			continue
		}
		stat, err := os.ReadFile("/proc/" + entry.Name() + "/stat")
		if err != nil {
			continue
		}
		fields := strings.Fields(string(stat[bytes.LastIndexByte(stat, ')')+1:]))
		if len(fields) < 2 || fields[1] != strconv.Itoa(parent) {
			continue
		}
		if environ, err := os.ReadFile("/proc/" + entry.Name() + "/environ"); err == nil && bytes.Contains(environ, []byte(value)) {
			return pid
		}
	}
	return 0
}

// runHolderCase builds the executor and requires code blocks to be refused
// naming holder, with the advice that fits it.
func runHolderCase(t *testing.T, holder int, advice string) {
	t.Helper()
	exe, err := codeblock.New(codeblock.Options{Python: casePython()})
	require.NoError(t, err)
	res, err := exe.Execute(context.Background(), codeblock.Request{
		Code:            trivialBlock,
		DeclaredOutputs: []string{"answer"},
		Timeout:         30 * time.Second,
	})
	require.NoError(t, err)
	require.NotNil(t, res.Error, "code blocks must refuse to run beside a readable holder")
	require.Equal(t, codeblock.RunnerErrorType, res.Error.Type, "the refusal is the runner's structured error: %+v", res.Error)
	want := fmt.Sprintf("process %d holds %s and its environment is readable by user code; %s", holder, roleSecretEnv, advice)
	assert.Equal(t, want, res.Error.Exposure)
	assert.Equal(t, codeblock.DisabledMessage, res.Error.Message, "the author of the code is told nothing about the server")
}

func init() {
	acceptsHide["holder-started-the-engine"] = true
	lambdaCases["holder-started-the-engine"] = func(t *testing.T) {
		t.Helper()
		runHolderCase(t, os.Getppid(), "it started the engine, and /proc shows the environment it was started with, so unsetting "+roleSecretEnv+" there is not enough: stop it, and start the engine from a process started without "+roleSecretEnv)
	}
	acceptsHide["holder-in-another-pid-namespace"] = true
	lambdaCases["holder-in-another-pid-namespace"] = func(t *testing.T) {
		t.Helper()
		holder, err := strconv.Atoi(os.Getenv(holderPidEnv))
		require.NoError(t, err)
		runHolderCase(t, holder, "it runs in another PID namespace, so stop it, or run the engine in a PID namespace of its own with its own /proc mounted")
	}
}
