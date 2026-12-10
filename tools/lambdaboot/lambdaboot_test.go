package lambdaboot

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
)

const healthy = `{"statusCode": 200, "body": "{\"status\":\"healthy\"}"}`

func okInvoke(string, []byte) (string, error) { return healthy, nil }

// fakeDocker answers the docker calls Boot makes and records each one.
type fakeDocker struct {
	peakBytes int64
	oomKills  int
	// portErr fails `docker port`; gone makes `docker exec` fail, as when the
	// kernel killed the emulator itself, and `docker inspect` say OOMKilled.
	portErr error
	gone    bool
	// status replaces the /proc status lines exec answers.
	status *string
	calls  [][]string
}

func (f *fakeDocker) run(name string, args ...string) (string, error) {
	f.calls = append(f.calls, append([]string{name}, args...))
	switch args[0] {
	case "image":
		return `["uv","run","python","-m","awslambdaric"]|["langevals.server.handler"]` + "\n", nil
	case "run":
		return "c0ffee\n", nil
	case "port":
		return "127.0.0.1:49153\n", f.portErr
	case "inspect":
		return fmt.Sprintf("%t\n", f.gone), nil
	case "exec":
		if f.gone {
			return "", errors.New("container is not running")
		}
		if f.status != nil {
			return fmt.Sprintf("oom_kill %d\n", f.oomKills) + *f.status, nil
		}
		// The emulator, uv and Python: their peaks add up to peakBytes.
		rie, uv := f.peakBytes/16, f.peakBytes/16
		python := f.peakBytes - rie - uv
		return fmt.Sprintf("low 0\nhigh 0\nmax 3\noom %d\noom_kill %d\n", f.oomKills, f.oomKills) +
			fmt.Sprintf("Name:\taws-lambda-rie\nVmHWM:\t%d kB\n", rie>>10) +
			fmt.Sprintf("Name:\tuv\nVmHWM:\t%d kB\n", uv>>10) +
			fmt.Sprintf("Name:\tpython\nVmHWM:\t%d kB\nVmRSS:\t1 kB\n", python>>10), nil
	case "rm":
		return "", nil
	}
	return "", fmt.Errorf("unexpected docker call %v", args)
}

func (f *fakeDocker) call(verb string) []string {
	for _, c := range f.calls {
		if c[1] == verb {
			return c
		}
	}
	return nil
}

func boot(t *testing.T, evaluator string, budgetMB int, peakMB int64, oomKills int, answer string) (string, *fakeDocker, error) {
	t.Helper()
	docker := &fakeDocker{peakBytes: peakMB << 20, oomKills: oomKills}
	invoke := func(url string, _ []byte) (string, error) {
		if url != "http://127.0.0.1:49153/2015-03-31/functions/function/invocations" {
			t.Fatalf("invoked %s", url)
		}
		return answer, nil
	}
	report, err := Boot(Deps{Run: docker.run, Invoke: invoke}, Target{
		Evaluator: evaluator, Image: "langwatch-eval-" + evaluator + ":ci", Emulator: "/tmp/aws-lambda-rie", BudgetMB: budgetMB,
	})
	if docker.call("rm") == nil {
		t.Fatal("the container was not removed")
	}
	return report, docker, err
}

// @scenario "An image that starts well within its budget passes"
func TestImageWellWithinBudgetPasses(t *testing.T) {
	report, docker, err := boot(t, "openai", 512, 307, 0, healthy)
	if err != nil {
		t.Fatalf("want a pass, got %v", err)
	}
	if !strings.Contains(report, "307 MB of 512 MB") {
		t.Fatalf("report %q does not give the peak against the budget", report)
	}
	run := docker.call("run")
	for _, want := range [][]string{{"--memory", "512m"}, {"--memory-swap", "512m"}, {"--entrypoint", "/aws-lambda-rie"}} {
		at := slices.Index(run, want[0])
		if at < 0 || run[at+1] != want[1] {
			t.Fatalf("docker run %v lacks %s %s", run, want[0], want[1])
		}
	}
	if !slices.Contains(run, "AWS_LAMBDA_FUNCTION_MEMORY_SIZE=512") {
		t.Fatalf("docker run %v does not tell the function its memory", run)
	}
	if got := strings.Join(run[len(run)-7:], " "); got != "langwatch-eval-openai:ci uv run python -m awslambdaric langevals.server.handler" {
		t.Fatalf("the emulator does not start the image's own command: %q", got)
	}
}

// @scenario "An image killed for memory while it starts fails"
func TestImageKilledForMemoryFails(t *testing.T) {
	_, _, err := boot(t, "openai", 256, 256, 1, "")
	if !errors.Is(err, ErrOutOfMemory) {
		t.Fatalf("want ErrOutOfMemory, got %v", err)
	}
	for _, want := range []string{"openai", "256 MB"} {
		if !strings.Contains(err.Error(), want) {
			t.Fatalf("error %q does not name %s", err, want)
		}
	}
}

// @scenario "An image that starts too close to its budget fails before it runs out"
func TestImageTooCloseToBudgetFails(t *testing.T) {
	_, _, err := boot(t, "lingua", 1896, 1789, 0, healthy)
	if !errors.Is(err, ErrNoHeadroom) {
		t.Fatalf("want ErrNoHeadroom, got %v", err)
	}
	_, _, err = boot(t, "lingua", 2304, 1789, 0, healthy)
	if err != nil {
		t.Fatalf("1789 MB of 2304 MB leaves more than a sixth free, got %v", err)
	}
	// 768 MB allows exactly 640 MiB: the limit is compared in bytes, not rounded.
	if _, err := Boot(Deps{Run: (&fakeDocker{peakBytes: 640 << 20}).run, Invoke: okInvoke}, Target{Evaluator: "langevals", BudgetMB: 768}); err != nil {
		t.Fatalf("exactly 640 MiB of 768 MB: want a pass, got %v", err)
	}
	if _, err := Boot(Deps{Run: (&fakeDocker{peakBytes: 640<<20 + 512<<10}).run, Invoke: okInvoke}, Target{Evaluator: "langevals", BudgetMB: 768}); !errors.Is(err, ErrNoHeadroom) {
		t.Fatalf("640.5 MiB of 768 MB: want ErrNoHeadroom, got %v", err)
	}
}

// @scenario "An image that does not answer the health check fails"
func TestImageNotAnsweringHealthFails(t *testing.T) {
	answer := `{"statusCode": 500, "body": "Internal Server Error"}`
	_, _, err := boot(t, "azure", 512, 300, 0, answer)
	if !errors.Is(err, ErrUnhealthy) {
		t.Fatalf("want ErrUnhealthy, got %v", err)
	}
	if !strings.Contains(err.Error(), "Internal Server Error") {
		t.Fatalf("error %q does not quote the answer", err)
	}
	_, _, err = boot(t, "azure", 512, 300, 0, `{"errorType": "Runtime.ExitError"}`)
	if !errors.Is(err, ErrUnhealthy) {
		t.Fatalf("an answer with no status code: want ErrUnhealthy, got %v", err)
	}
}

func TestBootFailuresNeverPass(t *testing.T) {
	// @scenario "An image killed for memory while it starts fails"
	target := Target{Evaluator: "openai", Image: "img", Emulator: "/rie", BudgetMB: 256}
	refused := errors.New("connection reset by peer")
	for name, c := range map[string]struct {
		docker    fakeDocker
		invokeErr error
		want      error
	}{
		"the call drops and nothing was killed":    {fakeDocker{peakBytes: 100 << 20}, refused, ErrUnhealthy},
		"the call drops because Python was killed": {fakeDocker{peakBytes: 100 << 20, oomKills: 1}, refused, ErrOutOfMemory},
		"the emulator itself was killed":           {fakeDocker{gone: true}, refused, ErrOutOfMemory},
	} {
		t.Run(name, func(t *testing.T) {
			docker := c.docker
			invoke := func(string, []byte) (string, error) { return "", c.invokeErr }
			if _, err := Boot(Deps{Run: docker.run, Invoke: invoke}, target); !errors.Is(err, c.want) {
				t.Fatalf("want %v, got %v", c.want, err)
			}
			if docker.call("rm") == nil {
				t.Fatal("the container was not removed")
			}
		})
	}
}

func TestBootRefusesWhatItCannotMeasure(t *testing.T) {
	target := Target{Evaluator: "openai", Image: "img", Emulator: "/rie", BudgetMB: 512}
	invoke := func(string, []byte) (string, error) { return healthy, nil }
	noPeak := "Name:\tpython\nVmRSS:\t1 kB\n"
	docker := &fakeDocker{status: &noPeak}
	if _, err := Boot(Deps{Run: docker.run, Invoke: invoke}, target); err == nil {
		t.Fatal("no process peak was read, yet the check passed")
	}
	docker = &fakeDocker{portErr: errors.New("no port")}
	if _, err := Boot(Deps{Run: docker.run, Invoke: invoke}, target); err == nil || docker.call("rm") == nil {
		t.Fatalf("a failed docker port: err %v, removed %v", err, docker.call("rm") != nil)
	}
}
