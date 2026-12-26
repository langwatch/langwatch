package httpapi

import (
	"context"
	"net/http"
	"testing"

	"github.com/langwatch/langwatch/services/nlpgo/app"
	"github.com/langwatch/langwatch/services/nlpgo/app/engine/blocks/codeblock"
)

// priorityRecordingExecutor records whether a run was marked as background.
type priorityRecordingExecutor struct {
	countingExecutor
	background bool
}

func (p *priorityRecordingExecutor) Execute(ctx context.Context, _ app.WorkflowRequest) (*app.WorkflowResult, error) {
	p.calls++
	p.background = codeblock.IsBackground(ctx)
	return &app.WorkflowResult{}, nil
}

// @scenario "A caller that names no priority is somebody who waits"
func TestExecuteSync_TheCallersPriorityReachesTheEngine(t *testing.T) {
	for name, tc := range map[string]struct {
		header, value string
		background    bool
	}{
		"a queued online evaluation": {header: RunPriorityHeader, value: "background", background: true},
		"an older caller":            {},
		"an unknown value":           {header: RunPriorityHeader, value: "urgent"},
	} {
		t.Run(name, func(t *testing.T) {
			exec := &priorityRecordingExecutor{}
			router := NewRouter(RouterDeps{App: app.New(app.WithWorkflowExecutor(exec))})

			rec := postExecuteSync(t, router, tc.header, tc.value)

			if rec.Code != http.StatusOK || exec.calls != 1 {
				t.Fatalf("status = %d after %d run(s); want 200 after 1", rec.Code, exec.calls)
			}
			if exec.background != tc.background {
				t.Errorf("background = %v; want %v", exec.background, tc.background)
			}
		})
	}
}
