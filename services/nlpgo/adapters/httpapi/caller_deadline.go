package httpapi

import (
	"context"
	"net/http"
	"strconv"
	"strings"

	"github.com/langwatch/langwatch/services/nlpgo/app/engine/blocks/blocktimeout"
)

// CallerTimeoutHeader carries how long the caller waits for the whole answer,
// in milliseconds. Closing the connection says when it gave up, which is too
// late for a run that has to answer "busy" before then.
const CallerTimeoutHeader = "X-LangWatch-Timeout-Ms"

// withCallerDeadline puts the caller's deadline on ctx. A missing, malformed or
// non-positive value sets none.
func withCallerDeadline(ctx context.Context, r *http.Request) (context.Context, context.CancelFunc) {
	ms, err := strconv.Atoi(strings.TrimSpace(r.Header.Get(CallerTimeoutHeader)))
	timeout := blocktimeout.FromMillis(ms)
	if err != nil || timeout <= 0 {
		return ctx, func() {}
	}
	return context.WithTimeout(ctx, timeout)
}
