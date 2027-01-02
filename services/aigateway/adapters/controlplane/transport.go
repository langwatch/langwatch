package controlplane

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httptrace"
	"sync/atomic"
	"time"

	"go.uber.org/zap"
)

// IdleConnTimeout is how long the gateway keeps an unused connection to the
// control plane. It stays well below the control plane's own 65 s
// (PUBLIC_LISTENER_TIMEOUTS.keepAliveTimeout in packages/process) and the 60 s
// of a proxy between them, so the gateway is the side that closes first.
const IdleConnTimeout = 45 * time.Second

// NewTransport is the connection pool for calls to the control plane.
func NewTransport() *http.Transport {
	return &http.Transport{
		MaxIdleConnsPerHost: 100,
		IdleConnTimeout:     IdleConnTimeout,
		ForceAttemptHTTP2:   true,
	}
}

// signedReadVia is signedPostVia for a POST that only reads. It sends once more
// when a reused connection closed unanswered: the control plane had most likely
// not read the call, and if it had, a second read changes nothing there. Each
// send is signed anew, because the control plane accepts a nonce once.
func (c *Client) signedReadVia(ctx context.Context, client *http.Client, sent signedRequest) (*http.Response, error) {
	var conn connWatch
	resp, err := c.signedPostVia(httptrace.WithClientTrace(ctx, conn.trace()), client, sent)
	if err == nil || ctx.Err() != nil || !conn.closedUnanswered(err) {
		return resp, err
	}
	c.logger.Info("controlplane_reused_connection_closed", zap.String("path", sent.path))
	return c.signedPostVia(ctx, client, sent)
}

// connWatch notes what happened on the connection a call was sent on.
type connWatch struct{ reused, answered atomic.Bool }

func (w *connWatch) trace() *httptrace.ClientTrace {
	return &httptrace.ClientTrace{
		GotConn:              func(info httptrace.GotConnInfo) { w.reused.Store(info.Reused) },
		GotFirstResponseByte: func() { w.answered.Store(true) },
	}
}

// closedUnanswered tells a connection that closed under the call from one that
// was still open when the call ran out of time.
func (w *connWatch) closedUnanswered(err error) bool {
	var failure net.Error
	timedOut := errors.As(err, &failure) && failure.Timeout()
	return w.reused.Load() && !w.answered.Load() && !timedOut
}
