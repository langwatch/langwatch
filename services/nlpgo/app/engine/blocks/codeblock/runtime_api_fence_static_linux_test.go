//go:build linux

package codeblock_test

import (
	"bytes"
	"os"
	"os/exec"
	"testing"

	"github.com/stretchr/testify/require"
)

// fenceReadsNothingEditable compiles runner.py from stdin and names every
// function fence_runtime_api defines that reads a global or a closure cell:
// user code can edit either, and so change what the hook decides.
const fenceReadsNothingEditable = `import dis, sys, types

def nested(code):
    for const in code.co_consts:
        if isinstance(const, types.CodeType):
            yield const
            yield from nested(const)

module = compile(sys.stdin.read(), "runner.py", "exec")
fence = next(c for c in nested(module) if c.co_name == "fence_runtime_api")
editable = sorted({
    f"{code.co_name}: {ins.opname} {ins.argval}"
    for code in nested(fence) if not code.co_name.startswith("<")
    for ins in dis.get_instructions(code)
    if ins.opname.startswith(("LOAD_GLOBAL", "LOAD_NAME", "LOAD_DEREF", "LOAD_CLOSURE", "LOAD_FROM_DICT"))
} | {f"{code.co_name}: closes over {code.co_freevars}" for code in nested(fence) if code.co_freevars})
print("\n".join(editable))
sys.exit(1 if editable else 0)
`

// @scenario "on AWS Lambda, the runner refuses user code the usual routes to the Lambda runtime API"
func TestTheRuntimeAPIFenceReadsNoGlobalAndNoClosureCell(t *testing.T) {
	requirePython(t)
	source, err := os.ReadFile("runner.py")
	require.NoError(t, err)
	cmd := exec.Command("python3", "-I", "-c", fenceReadsNothingEditable)
	cmd.Stdin = bytes.NewReader(source)
	out, err := cmd.CombinedOutput()
	require.NoError(t, err, "these functions of the fence read state user code can edit:\n%s", out)
}
