package evaluatorblock

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"syscall"
	"time"
)

// notHandledHeader is set by packages/process/src/server.ts on a 503 from an app that is starting
// or shutting down: no handler saw the request, so sending it again cannot run it twice.
const notHandledHeader = "X-Langwatch-Not-Handled"

// defaultResendWaits adds up to about 80 seconds, longer than a restart of the app takes.
var defaultResendWaits = []time.Duration{
	500 * time.Millisecond, time.Second, 2 * time.Second, 4 * time.Second,
	5 * time.Second, 5 * time.Second, 5 * time.Second, 5 * time.Second, 5 * time.Second,
	5 * time.Second, 5 * time.Second, 5 * time.Second, 5 * time.Second, 5 * time.Second,
	5 * time.Second, 5 * time.Second, 5 * time.Second, 5 * time.Second,
}

// send posts the request, again only while the app never took it. A connection lost later may have
// run the evaluator and paid for it, so that failure is answered as it is.
func (e *Executor) send(ctx context.Context, req *http.Request) (*http.Response, error) {
	for _, wait := range e.resendWaits {
		resp, err := e.client.Do(req)
		if !neverTaken(resp, err) {
			return resp, err
		}
		if resp != nil {
			_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
			_ = resp.Body.Close()
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(wait):
		}
		if req.Body, err = req.GetBody(); err != nil {
			return nil, err
		}
	}
	return e.client.Do(req)
}

// connectionLostError is a call the app may have run: its answer is not known, and the row says so.
type connectionLostError struct{ cause error }

func (*connectionLostError) Error() string {
	return "The connection was lost while this was running, so its result is not known. Run it again to get a result."
}

func (e *connectionLostError) Unwrap() error { return e.cause }

func connectionWasLost(err error) bool {
	return errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) ||
		errors.Is(err, syscall.ECONNRESET) || errors.Is(err, syscall.EPIPE)
}

func neverTaken(resp *http.Response, err error) bool {
	if err != nil {
		// A stopped container's name does not resolve until it is back.
		var unresolved *net.DNSError
		return errors.Is(err, syscall.ECONNREFUSED) || errors.As(err, &unresolved)
	}
	return resp.StatusCode == http.StatusServiceUnavailable && resp.Header.Get(notHandledHeader) != ""
}
