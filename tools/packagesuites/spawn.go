package packagesuites

import (
	"context"
	"errors"
	"io"
	"os"
	"os/exec"
	"time"
)

var timeNow = time.Now

// PnpmSpawn starts pnpm in the current directory with the process environment plus env.
func PnpmSpawn(args, env []string, out io.Writer) (func() int, error) {
	cmd := exec.CommandContext(context.Background(), "pnpm", args...)
	cmd.Env = append(os.Environ(), env...)
	if out == nil {
		cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	} else {
		cmd.Stdout, cmd.Stderr = out, out
	}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	return func() int { return exitCode(cmd.Wait(), cmd.ProcessState) }, nil
}

// exitCode is the script's exit code, 1 when it was killed or never reported one.
func exitCode(err error, state *os.ProcessState) int {
	var exit *exec.ExitError
	if errors.As(err, &exit) && exit.ExitCode() >= 0 {
		return exit.ExitCode()
	}
	if err == nil && state != nil {
		return state.ExitCode()
	}
	return 1
}
