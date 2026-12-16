package controlplane

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"go.opentelemetry.io/contrib/instrumentation/net/http/otelhttp"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/pkg/clog"
	"github.com/langwatch/langwatch/services/langyagent/app"
)

// Finalizer posts a turn's durable final result to the control plane's
// langy-internal ingest.
//
// Unlike the Revoker, this call IS a durability guarantee: it is the path by
// which a completed turn reaches the event log when the relay dropped, or when
// the control plane was restarting as the turn ended. So it retries for long
// enough to outlast a rollout, which is safe because the ingest is idempotent
// on turnId (the turn-terminal slot keeps exactly one terminal per turn).
type Finalizer struct {
	client         *http.Client
	internalSecret string
	// window bounds the whole delivery; backoffBase and backoffCap shape the
	// waits between attempts. Fields so a test can shrink them.
	window      time.Duration
	backoffBase time.Duration
	backoffCap  time.Duration
}

// finalizeWindow is how long a finished turn keeps retrying its final. An api
// rollout (drain, boot, upgrade gate, readiness) takes a few minutes; ten
// outlasts one with margin, and bounds how long the turn holds its worker.
const finalizeWindow = 10 * time.Minute

const (
	finalizeBackoffBase = 500 * time.Millisecond
	finalizeBackoffCap  = 10 * time.Second
)

// NewFinalizer builds a Finalizer. The internal secret is the SAME shared secret
// the control plane uses to call us (LANGY_INTERNAL_SECRET) — this direction
// needs no new credential and no new configuration, exactly like the Revoker.
// timeout bounds one attempt, not the delivery.
func NewFinalizer(internalSecret string, timeout time.Duration) *Finalizer {
	if timeout <= 0 {
		timeout = 5 * time.Second
	}
	return &Finalizer{
		// otelhttp injects traceparent (and opens a CLIENT span), so the
		// durable result ingest on the control plane joins the turn's trace.
		client: &http.Client{
			Timeout:   timeout,
			Transport: otelhttp.NewTransport(nil),
		},
		internalSecret: internalSecret,
		window:         finalizeWindow,
		backoffBase:    finalizeBackoffBase,
		backoffCap:     finalizeBackoffCap,
	}
}

// Finalize posts result for turnID to the control plane at endpoint, retrying
// network failures, 5xx and 429 with capped exponential backoff until the
// window or ctx runs out. A 4xx other than 429 is our own bug and is returned
// at once. A missing secret, endpoint, or required id makes it a no-op: a hard
// error here must never break a finished turn.
func (f *Finalizer) Finalize(ctx context.Context, endpoint, turnID string, result app.TurnResult) error {
	if f == nil || f.internalSecret == "" {
		return nil
	}
	if endpoint == "" || turnID == "" || result.ProjectID == "" || result.ConversationID == "" {
		return nil
	}

	body, err := json.Marshal(result)
	if err != nil {
		return fmt.Errorf("marshal turn result: %w", err)
	}
	target := strings.TrimRight(endpoint, "/") +
		"/api/internal/langy/turn/" + url.PathEscape(turnID) + "/result"

	ctx, cancel := context.WithTimeout(ctx, f.window)
	defer cancel()
	backoff := f.backoffBase
	for attempt := 1; ; attempt++ {
		err := f.postOnce(ctx, target, body)
		if err == nil {
			return nil
		}
		if !retryableFinalizeError(err) {
			return err
		}
		clog.Get(ctx).Warn("turn result post failed; retrying",
			zap.String("turn_id", turnID), zap.Int("attempt", attempt), zap.Error(err))
		select {
		case <-ctx.Done():
			return fmt.Errorf("turn result undelivered after %d attempts: %w", attempt, err)
		case <-time.After(backoff):
		}
		backoff = min(backoff*2, f.backoffCap)
	}
}

func (f *Finalizer) postOnce(ctx context.Context, target string, body []byte) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, target, bytes.NewReader(body))
	if err != nil {
		return fmt.Errorf("build turn-result request: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+f.internalSecret)

	resp, err := f.client.Do(req)
	if err != nil {
		return fmt.Errorf("post turn result: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode < 300 {
		return nil
	}
	return &httpStatusError{status: resp.StatusCode}
}

// httpStatusError carries a non-2xx status so the classifier can tell a
// transient 5xx from a permanent 4xx.
type httpStatusError struct{ status int }

func (e *httpStatusError) Error() string {
	return fmt.Sprintf("control plane returned %d", e.status)
}

// retryableFinalizeError reports whether a failed post is worth another try:
// transport failures (connection refused while the api restarts, resets,
// timeouts), 5xx and 429 are transient; any other 4xx never succeeds.
func retryableFinalizeError(err error) bool {
	var se *httpStatusError
	if errors.As(err, &se) {
		return se.status >= 500 || se.status == http.StatusTooManyRequests
	}
	return true
}
