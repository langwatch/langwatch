package httpapi

import (
	"context"
	"net/http"
	"strings"

	"github.com/langwatch/langwatch/services/nlpgo/app/engine/blocks/codeblock"
)

// RunPriorityHeader says how urgent the caller's run is. "background" is a run
// nobody waits for. Any other value, or none, is a run somebody waits for.
const RunPriorityHeader = "X-LangWatch-Run-Priority"

const backgroundPriority = "background"

// withRunPriority puts the caller's priority on ctx, where the code blocks of
// the run read it.
func withRunPriority(ctx context.Context, r *http.Request) context.Context {
	if strings.TrimSpace(r.Header.Get(RunPriorityHeader)) != backgroundPriority {
		return ctx
	}
	return codeblock.WithBackground(ctx)
}
