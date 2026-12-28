package httpapi

import (
	"context"
	"net/http"
	"testing"
	"time"

	"github.com/langwatch/langwatch/services/nlpgo/app"
)

// deadlineRecordingExecutor records how long a run was told it has.
type deadlineRecordingExecutor struct {
	countingExecutor
	left  time.Duration
	named bool
}

func (d *deadlineRecordingExecutor) Execute(ctx context.Context, _ app.WorkflowRequest) (*app.WorkflowResult, error) {
	d.calls++
	var deadline time.Time
	deadline, d.named = ctx.Deadline()
	d.left = time.Until(deadline)
	return &app.WorkflowResult{}, nil
}

// @scenario "The caller's own deadline reaches the run"
func TestExecuteSync_TheCallersDeadlineReachesTheEngine(t *testing.T) {
	for value, want := range map[string]time.Duration{
		"300000":               5 * time.Minute,
		"":                     0,
		"0":                    0,
		"-5":                   0,
		"soon":                 0,
		"9223372036854775807":  0,
		"99999999999999999999": 0,
	} {
		t.Run(value, func(t *testing.T) {
			exec := &deadlineRecordingExecutor{}
			router := NewRouter(RouterDeps{App: app.New(app.WithWorkflowExecutor(exec))})

			rec := postExecuteSync(t, router, CallerTimeoutHeader, value)

			if rec.Code != http.StatusOK {
				t.Fatalf("status = %d; want 200, body: %q", rec.Code, rec.Body.String())
			}
			if exec.calls != 1 {
				t.Fatalf("the workflow executed %d time(s); want 1", exec.calls)
			}

			if exec.named != (want > 0) {
				t.Fatalf("deadline named = %v; want %v", exec.named, want > 0)
			}
			if exec.named && (exec.left > want || exec.left < want-time.Second) {
				t.Errorf("time left = %v; want about %v", exec.left, want)
			}
		})
	}
}
