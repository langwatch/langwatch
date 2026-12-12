package packagesuites

import (
	"bytes"
	"fmt"
	"io"
	"math"
	"strings"
	"sync"
	"time"
)

// Starter starts a job's script with its output going to out, or straight to the terminal when
// out is nil, and returns a wait that settles with its exit code.
type Starter func(job *Job, out io.Writer) (wait func() int, err error)

// Runner starts each job's script and settles with its exit code. Live, the output streams
// straight through; otherwise it is held and printed as one group when the script ends, so
// two suites never interleave.
type Runner struct {
	Live  bool
	Start Starter
	Out   io.Writer
	Now   func() time.Time

	mu         sync.Mutex
	unfinished []*held
}

type held struct {
	job   *Job
	title string
	mu    sync.Mutex
	buf   bytes.Buffer
}

func (h *held) Write(p []byte) (int, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.buf.Write(p)
}

func (h *held) bytes() []byte {
	h.mu.Lock()
	defer h.mu.Unlock()
	return bytes.Clone(h.buf.Bytes())
}

// Log prints one line, never inside another suite's group.
func (r *Runner) Log(line string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	fmt.Fprintln(r.Out, line)
}

// Title is the job's group title, which tools/suiteweights reads back.
func Title(job *Job) string {
	command := strings.Join(append([]string{job.Script}, PartArgs(job.Unit.Part)...), " ")
	return fmt.Sprintf("%s (%s) — pnpm run %s", job.Pkg().Name, job.Pkg().Dir, command)
}

// Run runs one job and returns its exit code, 1 when it has none.
func (r *Runner) Run(job *Job) int {
	startedAt := r.Now()
	title := Title(job)
	var hold *held
	if r.Live {
		r.Log("::group::" + title)
	} else {
		r.Log("started: " + title)
		hold = &held{job: job, title: title}
		r.mu.Lock()
		r.unfinished = append(r.unfinished, hold)
		r.mu.Unlock()
	}
	status := r.execute(job, hold)
	r.report(hold, r.Now().Sub(startedAt))
	return status
}

func (r *Runner) execute(job *Job, hold *held) int {
	var out io.Writer
	if hold != nil {
		out = hold
	}
	wait, err := r.Start(job, out)
	if err != nil {
		r.say(hold, fmt.Sprintf("could not start pnpm run %s: %v", job.Script, err))
		return 1
	}
	return wait()
}

func (r *Runner) say(hold *held, line string) {
	if hold == nil {
		r.Log(line)
		return
	}
	_, _ = hold.Write([]byte(line + "\n"))
}

func (r *Runner) report(hold *held, took time.Duration) {
	if hold == nil {
		r.Log("::endgroup::")
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if !r.forget(hold) {
		return
	}
	seconds := math.Floor(took.Seconds() + 0.5)
	r.printGroup(fmt.Sprintf("%s (%ds)", hold.title, int64(seconds)), hold.bytes())
}

// forget drops hold from the unfinished list, false when a cancellation already printed it.
func (r *Runner) forget(hold *held) bool {
	for i, pending := range r.unfinished {
		if pending == hold {
			r.unfinished = append(r.unfinished[:i:i], r.unfinished[i+1:]...)
			return true
		}
	}
	return false
}

func (r *Runner) printGroup(header string, output []byte) {
	fmt.Fprintln(r.Out, "::group::"+header)
	_, _ = r.Out.Write(output)
	fmt.Fprintln(r.Out, "::endgroup::")
}

// FlushUnfinished prints what the scripts still running have said so far, for a cancelled run.
func (r *Runner) FlushUnfinished() {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, pending := range r.unfinished {
		r.printGroup(pending.title+" (unfinished)", pending.bytes())
	}
	r.unfinished = nil
}
