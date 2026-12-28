//go:build linux

package codeblock_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"runtime"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"
	"unsafe"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap"
	"go.uber.org/zap/zapcore"
	"go.uber.org/zap/zaptest/observer"

	"github.com/langwatch/langwatch/pkg/cloudcredentials"
	"github.com/langwatch/langwatch/services/nlpgo/app/engine"
	"github.com/langwatch/langwatch/services/nlpgo/app/engine/blocks/codeblock"
	"github.com/langwatch/langwatch/services/nlpgo/app/engine/blocks/httpblock"
	"github.com/langwatch/langwatch/services/nlpgo/app/engine/dsl"
)

// Lambda's seccomp answers EPERM to prctl(PR_SET_DUMPABLE). A filter cannot be
// removed, so each case runs in a re-executed copy of this test binary that
// installs one; the parent reports the child's verdict.

const (
	caseEnv      = "NLPGO_TEST_HIDE_CASE"
	hideModeEnv  = "NLPGO_CODE_BLOCK_HIDE"
	skipExitCode = 77
	childTimeout = 90 * time.Second
	trivialBlock = "def execute():\n    return {'answer': 42}\n"
)

// seccompNumbers returns the syscall numbers of seccomp(2) and prctl(2) and the
// audit architecture for this build; the standard library does not export
// seccomp's.
func seccompNumbers() (seccompNr, prctlNr, auditArch uint32, ok bool) {
	switch runtime.GOARCH {
	case "amd64":
		return 317, 157, 0xC000003E, true
	case "arm64":
		return 277, 167, 0xC00000B7, true
	}
	return 0, 0, 0, false
}

// refusePrSetDumpable makes every thread of this process answer the given errno
// to prctl(PR_SET_DUMPABLE) and prctl(PR_SET_CHILD_SUBREAPER), plus any further
// prctl options named, and nothing else, as AWS Lambda does (it also refuses
// PR_SET_PDEATHSIG, which nothing here uses).
func refusePrSetDumpable(refusal syscall.Errno, alsoRefused ...uint32) error {
	seccompNr, prctlNr, arch, ok := seccompNumbers()
	if !ok {
		return fmt.Errorf("unsupported architecture %s", runtime.GOARCH)
	}
	const (
		ldAbs = 0x20 // BPF_LD | BPF_W | BPF_ABS
		jeq   = 0x15 // BPF_JMP | BPF_JEQ | BPF_K
		ret   = 0x06 // BPF_RET | BPF_K
		allow = 0x7fff0000
	)
	errnoRet := uint32(0x00050000) | uint32(refusal)   // SECCOMP_RET_ERRNO | errno
	options := append([]uint32{4, 36}, alsoRefused...) // PR_SET_DUMPABLE, PR_SET_CHILD_SUBREAPER
	n := uint8(len(options))
	prog := []syscall.SockFilter{
		{Code: ldAbs, K: 4},                       // arch
		{Code: jeq, Jt: 0, Jf: 2 + n, K: arch},    // other arch -> allow
		{Code: ldAbs, K: 0},                       // syscall number
		{Code: jeq, Jt: 0, Jf: 1 + n, K: prctlNr}, // not prctl -> allow
		{Code: ldAbs, K: 16},                      // args[0], the prctl option
	}
	for i, option := range options {
		prog = append(prog, syscall.SockFilter{Code: jeq, Jt: n - uint8(i), K: option}) // -> refuse
	}
	prog = append(prog, syscall.SockFilter{Code: ret, K: allow}, syscall.SockFilter{Code: ret, K: errnoRet})
	fprog := syscall.SockFprog{Len: uint16(len(prog)), Filter: &prog[0]}

	// no_new_privs is per thread: pin this goroutine so seccomp(2) runs on the
	// thread that set it. The child process exits after its case, so the thread
	// is never unlocked.
	runtime.LockOSThread()

	const prSetNoNewPrivs = 38
	if _, _, errno := syscall.Syscall6(syscall.SYS_PRCTL, prSetNoNewPrivs, 1, 0, 0, 0, 0); errno != 0 {
		return fmt.Errorf("PR_SET_NO_NEW_PRIVS: %w", errno)
	}
	const setModeFilter, tsync = 1, 1
	if _, _, errno := syscall.Syscall(uintptr(seccompNr), setModeFilter, tsync, uintptr(unsafe.Pointer(&fprog))); errno != 0 {
		return fmt.Errorf("seccomp(SET_MODE_FILTER): %w", errno)
	}
	return nil
}

// childEnvFor builds one case's environment without leaking the settings of the
// machine running the tests, its cloud credentials among them.
func childEnvFor(name string, extra ...string) []string {
	env := []string{}
	for _, kv := range os.Environ() {
		key := strings.SplitN(kv, "=", 2)[0]
		if key == caseEnv || key == hideModeEnv || cloudcredentials.IsAmbient(key) {
			continue
		}
		if strings.HasPrefix(kv, "NLPGO_") || strings.HasPrefix(kv, "AWS_LAMBDA_") {
			continue
		}
		env = append(env, kv)
	}
	env = append(env, caseEnv+"="+name)
	return append(env, extra...)
}

// runChild re-executes this test binary on the child entry point and fails the
// parent with the child's output when the child's assertions fail.
func runChild(t *testing.T, name string, extra ...string) {
	t.Helper()
	runChildBinary(t, os.Args[0], name, extra...)
}

// runChildBinary is runChild from a given copy of this test binary, which is
// how a case runs the engine from an execute-only file.
func runChildBinary(t *testing.T, binary, name string, extra ...string) {
	t.Helper()
	runChildCommand(t, []string{binary}, name, extra...)
}

// runChildCommand is runChild through argv, which ends in this test binary or
// its copy and may start with a process that starts it.
func runChildCommand(t *testing.T, argv []string, name string, extra ...string) {
	t.Helper()
	requirePython(t)
	ctx, cancel := context.WithTimeout(context.Background(), childTimeout)
	defer cancel()
	argv = append(slices.Clone(argv), "-test.run=^TestHideRefusedChild$", "-test.v", "-test.timeout=80s")
	cmd := exec.CommandContext(ctx, argv[0], argv[1:]...) //nolint:gosec,nolintlint // this test binary or its copy; gosec taint flags it on some runs only
	cmd.Env = childEnvFor(name, extra...)
	var out bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &out
	err := cmd.Run()
	if exitErr, ok := err.(*exec.ExitError); ok && exitErr.ExitCode() == skipExitCode {
		// CI logs are not verbose: a skip there would pass unseen.
		if os.Getenv("CI") != "" {
			t.Fatalf("child exited %d (cannot run this case here); CI must run it: %s", skipExitCode, out.String())
		}
		t.Skipf("cannot run this case on this host: %s", out.String())
	}
	require.NoError(t, err, "child case %s failed:\n%s", name, out.String())
}

// @scenario "a platform that lets the engine hide its process files runs code blocks in strict mode"
// @scenario "the engine reports its hide mode once at start-up"
func TestHideRefused_StrictWhenPlatformAllowsIt(t *testing.T) {
	runChild(t, "not-refused")
}

// @scenario "a platform that refuses the hide step runs code blocks when the image ships the engine and python execute-only"
// @scenario "the engine reports its hide mode once at start-up"
func TestHideRefused_StrictWhenTheImageIsExecuteOnly(t *testing.T) {
	runExecOnly(t, "refused-exec-only", true)
}

// @scenario "a platform that refuses the hide step serves no code blocks when the engine's binary is readable"
// @scenario "a code block refused by the server tells its author nothing about the server"
// @scenario "the engine reports its hide mode once at start-up"
func TestHideRefused_DisabledWhenTheEngineIsReadable(t *testing.T) {
	runChild(t, "refused-readable")
}

// @scenario "a platform that refuses the hide step serves no code blocks when the interpreter is readable"
// @scenario "the engine reports its hide mode once at start-up"
func TestHideRefused_DisabledWhenTheInterpreterIsReadable(t *testing.T) {
	runExecOnly(t, "refused-readable-python", false)
}

// @scenario "a platform that refuses the hide step and PR_GET_DUMPABLE still tells a hidden process from a readable one"
func TestHideRefused_WithoutGetDumpable(t *testing.T) {
	t.Run("an execute-only engine and interpreter run in strict mode", func(t *testing.T) {
		runExecOnly(t, "refused-exec-only-no-get-dumpable", true)
	})
	t.Run("a readable engine disables code blocks", func(t *testing.T) {
		runChild(t, "refused-readable-no-get-dumpable")
	})
	t.Run("a readable runner exits 1 with the hide message", func(t *testing.T) {
		runChild(t, "runner-readable-no-get-dumpable")
	})
	t.Run("an execute-only runner continues", func(t *testing.T) {
		runExecOnly(t, "runner-exec-only-no-get-dumpable", true)
	})
}

// @scenario "a platform that lets the engine hide its process files runs code blocks in strict mode"
// @scenario "a platform that refuses the hide step serves no code blocks when the interpreter is readable"
func TestHideRefused_RunnerFailsWhenStillReadable(t *testing.T) {
	t.Run("given prctl is refused and the interpreter is readable", func(t *testing.T) {
		t.Run("the runner exits 1 with the hide message", func(t *testing.T) {
			runChild(t, "runner-readable")
		})
		t.Run("the retired best-effort flag changes nothing", func(t *testing.T) {
			runChild(t, "runner-readable-old-flag")
		})
	})
}

// @scenario "a platform that refuses the hide step runs code blocks when the image ships the engine and python execute-only"
func TestHideRefused_RunnerContinuesWhenExecuteOnly(t *testing.T) {
	runExecOnly(t, "runner-exec-only", true)
}

// runExecOnly runs a case from an execute-only copy of this test binary, with
// python execute-only too when execOnlyPython says so.
func runExecOnly(t *testing.T, name string, execOnlyPython bool) {
	t.Helper()
	requirePython(t)
	requireUnprivilegedForExecOnly(t)
	python := mustLookPath(t, "python3")
	if execOnlyPython {
		python = execOnlyCopy(t, python)
	}
	runChildBinary(t, execOnlyCopy(t, os.Args[0]), name, lambdaPythonEnv+"="+python)
}

// TestHideRefusedChild is the child entry point. It does nothing unless the
// parent set the case marker.
func TestHideRefusedChild(t *testing.T) {
	name := os.Getenv(caseEnv)
	if name == "" {
		t.Skip("entry point for the re-executed child; run through TestHideRefused_*")
	}
	if acceptsHide[name] {
		exitSkippedIfHostRefusesHide()
	} else if err := refusePrSetDumpable(syscall.EPERM, extraRefusals[name]...); err != nil {
		fmt.Fprintf(os.Stderr, "seccomp install failed: %v\n", err)
		os.Exit(skipExitCode)
	}
	if c := runnerCases[name]; c != nil {
		runRunnerCase(t, *c)
	} else if run := lambdaCases[name]; run != nil {
		run(t)
	} else {
		runExecutorCase(t, name)
	}
}

// runnerCase is one run of runner.py alone under a filter answering EPERM.
type runnerCase struct {
	oldFlag     bool
	wantFailure bool
}

var runnerCases = map[string]*runnerCase{
	"runner-readable":                  {wantFailure: true},
	"runner-readable-old-flag":         {oldFlag: true, wantFailure: true},
	"runner-readable-no-get-dumpable":  {wantFailure: true},
	"runner-exec-only":                 {wantFailure: false},
	"runner-exec-only-no-get-dumpable": {wantFailure: false},
}

// acceptsHide names the cases whose platform accepts PR_SET_DUMPABLE.
var acceptsHide = map[string]bool{"not-refused": true}

// prGetDumpable is the prctl option a no-get-dumpable case also refuses.
const prGetDumpable = 3

// extraRefusals names the cases whose platform refuses more prctl options.
var extraRefusals = map[string][]uint32{
	"refused-exec-only-no-get-dumpable": {prGetDumpable},
	"refused-readable-no-get-dumpable":  {prGetDumpable},
	"runner-readable-no-get-dumpable":   {prGetDumpable},
	"runner-exec-only-no-get-dumpable":  {prGetDumpable},
}

// lambdaCases are the credential cases, registered by their own file.
var lambdaCases = map[string]func(t *testing.T){}

// exitSkippedIfHostRefusesHide ends the child with the skip code when this host
// already refuses PR_SET_DUMPABLE, where strict mode cannot be expected.
func exitSkippedIfHostRefusesHide() {
	const prSetDumpable = 4
	if _, _, errno := syscall.Syscall6(syscall.SYS_PRCTL, prSetDumpable, 1, 0, 0, 0, 0); errno != 0 {
		fmt.Fprintf(os.Stderr, "this host already refuses PR_SET_DUMPABLE (%v), so strict mode cannot be asserted\n", errno)
		os.Exit(skipExitCode)
	}
}

// casePython is the interpreter the parent chose for this case.
func casePython() string {
	if python := os.Getenv(lambdaPythonEnv); python != "" {
		return python
	}
	return "python3"
}

func runExecutorCase(t *testing.T, name string) {
	t.Helper()
	core, logs := observer.New(zapcore.DebugLevel)
	exe, err := codeblock.New(codeblock.Options{Python: casePython(), Logger: zap.New(core), EgressAllowedHosts: []string{"127.0.0.1"}})
	require.NoError(t, err, "codeblock.New must never abort the engine over the hide step")

	assertHideModeLogged(t, logs, name)

	res, runErr := exe.Execute(context.Background(), codeblock.Request{
		Code:            trivialBlock,
		DeclaredOutputs: []string{"answer"},
		Timeout:         30 * time.Second,
	})
	require.NoError(t, runErr)
	require.NotNil(t, res)

	want := executorCases[name]
	switch want.refusal {
	case "":
		require.Nil(t, res.Error, "expected success, got %+v\nstderr: %s", res.Error, res.Stderr)
		assert.EqualValues(t, 42, res.Outputs["answer"])
	case engineReadable:
		require.NotNil(t, res.Error)
		assert.Equal(t, codeblock.DisabledMessage, res.Error.Message)
		assert.Contains(t, res.Error.Exposure, engineReadable)
		assert.Contains(t, res.Error.Exposure, syscall.EPERM.Error())
		assertOtherBlocksRunThroughEngine(t, exe)
	default:
		require.NotNil(t, res.Error)
		assert.Equal(t, codeblock.DisabledMessage, res.Error.Message)
		assert.Contains(t, res.Error.Exposure, want.refusal)
	}
}

const engineReadable = "the engine's own process files are readable by user code"

// executorCases is what each executor case expects: the mode it logs and the
// start of the refusal, "" when a trivial block runs. A no-get-dumpable case
// also refuses PR_GET_DUMPABLE, so the outcome is read from who owns /proc.
var executorCases = map[string]struct {
	mode    string
	refusal string
}{
	"not-refused":                       {"strict", ""},
	"refused-exec-only":                 {"strict", ""},
	"refused-exec-only-no-get-dumpable": {"strict", ""},
	"refused-readable":                  {"disabled", engineReadable},
	"refused-readable-no-get-dumpable":  {"disabled", engineReadable},
	"refused-readable-python":           {"disabled", "the interpreter cannot hide a run from user code"},
}

// assertOtherBlocksRunThroughEngine builds an engine around this disabled
// executor and runs a code node and an HTTP node as Studio component runs: the
// code node carries the disabled error while the HTTP node still answers.
func assertOtherBlocksRunThroughEngine(t *testing.T, exe *codeblock.Executor) {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"ok":"yes"}`))
	}))
	defer srv.Close()
	eng := engine.New(engine.Options{
		Code: exe,
		HTTP: httpblock.New(httpblock.Options{SSRF: httpblock.SSRFOptions{AllowedHosts: []string{"127.0.0.1"}}}),
	})
	field := func(id, typ string, value any) dsl.Field {
		raw, err := json.Marshal(value)
		require.NoError(t, err)
		return dsl.Field{Identifier: id, Type: dsl.FieldType(typ), Value: raw}
	}
	wf := &dsl.Workflow{
		WorkflowID: "hide-refused",
		Nodes: []dsl.Node{
			{ID: "code-1", Type: dsl.ComponentCode, Data: dsl.Component{
				Parameters: []dsl.Field{field("code", "code", trivialBlock)},
				Outputs:    []dsl.Field{{Identifier: "answer", Type: dsl.FieldTypeStr}},
			}},
			{ID: "http-1", Type: dsl.ComponentHTTP, Data: dsl.Component{
				Parameters: []dsl.Field{
					field("url", "str", srv.URL),
					field("method", "str", "GET"),
					field("output_path", "str", "$.ok"),
				},
			}},
		},
	}
	run := func(nodeID string) *engine.NodeState {
		res, err := eng.Execute(context.Background(), engine.ExecuteRequest{Workflow: wf, NodeID: nodeID, Inputs: map[string]any{}})
		require.NoError(t, err)
		require.Contains(t, res.Nodes, nodeID)
		return res.Nodes[nodeID]
	}

	httpState := run("http-1")
	require.Nil(t, httpState.Error, "node http-1 must not be touched by the disabled code executor")
	assert.Equal(t, "yes", httpState.Outputs["value"], "node http-1 output")

	codeState := run("code-1")
	require.NotNil(t, codeState.Error, "node code-1 must carry the error")
	assert.Equal(t, codeblock.DisabledMessage, codeState.Error.Message, "node code-1 error")
}

// assertHideModeLogged checks the one operator-facing record of the mode:
// info when strict, a warning naming the exposure when disabled.
func assertHideModeLogged(t *testing.T, logs *observer.ObservedLogs, name string) {
	t.Helper()
	want := executorCases[name]
	require.NotEmpty(t, want.mode, "case %s names no expected mode", name)
	level := zapcore.InfoLevel
	if want.mode == "disabled" {
		level = zapcore.WarnLevel
	}
	entries := logs.FilterMessage("nlpgo_code_block_hide_mode").All()
	require.Len(t, entries, 1, "the mode is logged exactly once")
	assert.Equal(t, level, entries[0].Level)
	assert.Equal(t, want.mode, entries[0].ContextMap()["mode"])
	if want.mode == "disabled" {
		assert.Contains(t, entries[0].ContextMap()["exposure"], want.refusal, "the log names what is exposed")
	}
	fields := entries[0].ContextMap()
	wantPrctl := syscall.EPERM.Error()
	if acceptsHide[name] {
		wantPrctl = "accepted"
	}
	assert.Equal(t, wantPrctl, fields["prctl"], "the record names what the platform answered to PR_SET_DUMPABLE")
	// This child's filter refuses neither, so a refusal here is the host's own.
	assert.NotEmpty(t, fields["subreaper"], "the record names the answer to PR_SET_CHILD_SUBREAPER")
	if confinement, _ := fields["confinement"].(string); confinement != "accepted" {
		assert.Contains(t, confinement, "prctl(PR_SET_", "a refused confinement names the prctl")
	}
}

func runRunnerCase(t *testing.T, c runnerCase) {
	t.Helper()
	source, err := os.ReadFile("runner.py")
	require.NoError(t, err)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, casePython(), "-c", string(source)) //nolint:gosec // fixed interpreter running the checked-in runner.py
	cmd.Env = []string{"PATH=" + os.Getenv("PATH")}
	if c.oldFlag {
		cmd.Env = append(cmd.Env, hideModeEnv+"=best-effort")
	}
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	runErr := cmd.Run()

	const hideFailure = "this process is still readable"
	if c.wantFailure {
		exitErr, ok := runErr.(*exec.ExitError)
		require.True(t, ok, "expected the runner to exit non-zero, got %v", runErr)
		assert.Equal(t, 1, exitErr.ExitCode())
		assert.Contains(t, stderr.String(), hideFailure)
		return
	}
	assert.NotContains(t, stderr.String(), hideFailure, "an execute-only interpreter is hidden by exec")
	// The next thing the runner does is ask for its payload; this harness has none.
	assert.Contains(t, stderr.String(), "runner: invalid JSON in the payload")
}
