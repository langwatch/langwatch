package httpapi

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"syscall"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap"
	"go.uber.org/zap/zapcore"
	"go.uber.org/zap/zaptest/observer"

	"github.com/langwatch/langwatch/pkg/clog"
	"github.com/langwatch/langwatch/pkg/herr"
	gatewaydomain "github.com/langwatch/langwatch/services/aigateway/domain"
	"github.com/langwatch/langwatch/services/nlpgo/app"
	"github.com/langwatch/langwatch/services/nlpgo/domain"
)

// @scenario "A failed request is logged before the error response is written"
func TestWriteHandlerErrorLogsWithFaultAttribution(t *testing.T) {
	cases := []struct {
		code  herr.Code
		fault string
		level zapcore.Level
	}{
		{domain.ErrBadRequest, "customer", zapcore.InfoLevel},
		{domain.ErrInternal, "platform", zapcore.ErrorLevel},
	}
	for _, tc := range cases {
		core, logs := observer.New(zapcore.DebugLevel)
		ctx := clog.Set(context.Background(), zap.New(core))
		w := httptest.NewRecorder()

		writeHandlerError(ctx, w, herr.New(ctx, tc.code, herr.M{"reason": "engine_error"}))

		entries := logs.FilterMessage("request_failed").All()
		require.Len(t, entries, 1, "code %s", tc.code)
		assert.Equal(t, tc.level, entries[0].Level)
		fields := entries[0].ContextMap()
		assert.Equal(t, tc.fault, fields["fault"])
		assert.Equal(t, tc.code.String(), fields["code"])
		assert.Equal(t, "engine_error", fields["reason"])
		// The herr response still reaches the client.
		assert.GreaterOrEqual(t, w.Code, http.StatusBadRequest)
	}
}

// promptMarker is short on purpose: no length of private text is safe to log.
const promptMarker = "zq7marka"

// @scenario "A failed request's log line never holds the request"
func TestFailedRequestLineNeverHoldsThePrompt(t *testing.T) {
	core, logs := observer.New(zapcore.DebugLevel)
	ctx := clog.Set(context.Background(), zap.New(core))
	w := httptest.NewRecorder()

	writeHandlerError(ctx, w, herr.New(ctx, domain.ErrGatewayUnavailable,
		herr.M{"reason": "dispatcher_error", "message": "failed on " + promptMarker},
		fmt.Errorf("dispatch: %w", &gatewaydomain.UpstreamError{
			StatusCode: 503, Provider: "openai", ErrorCode: "overloaded", Message: promptMarker,
		}),
		fmt.Errorf("dial %s: %w", promptMarker, syscall.ECONNREFUSED)))

	entries := logs.FilterMessage("request_failed").All()
	require.Len(t, entries, 1)
	fields := entries[0].ContextMap()
	assert.NotContains(t, fmt.Sprint(fields), promptMarker)
	assert.Equal(t, "dispatcher_error", fields["reason"])
	assert.Contains(t, fields["raised_at"], "handler_errors_test.go:")
	assert.Contains(t, fmt.Sprint(fields["reasons"]), "answered 503 openai overloaded")
	assert.Contains(t, fmt.Sprint(fields["reasons"]), "connection refused")
	assert.Contains(t, w.Body.String(), promptMarker, "the caller's answer is unchanged")
}

// @scenario "A failed request's log line never holds the request"
func TestAStudioRunThatFailsLogsNothingOfTheWorkflow(t *testing.T) {
	body := `{"type":"execute_flow","payload":{"workflow":{"workflow_id":"wf","nodes":[],"edges":[]},"inputs":[{"q":"` +
		promptMarker + `"}]}}`
	failure := errors.New("cannot use input " + promptMarker)
	application := app.New(app.WithWorkflowExecutor(&failingExecutor{execErr: failure, streamErr: failure}))
	handlers := map[string]http.HandlerFunc{
		"request_failed":       executeSyncHandler(application),
		"studio_stream_failed": executeStreamHandler(application, DefaultStreamHeartbeat, DefaultStreamIdleTimeout),
	}
	for line, handler := range handlers {
		t.Run(line, func(t *testing.T) {
			core, logs := observer.New(zapcore.DebugLevel)
			r := httptest.NewRequest(http.MethodPost, "/go/studio/execute", strings.NewReader(body))
			r = r.WithContext(clog.Set(r.Context(), zap.New(core)))
			w := httptest.NewRecorder()
			handler.ServeHTTP(w, r)
			if line == "studio_stream_failed" {
				assert.Contains(t, w.Body.String(), promptMarker, "the author still reads the failure")
			}

			entries := logs.FilterMessage(line).All()
			require.Len(t, entries, 1)
			assert.NotContains(t, fmt.Sprint(entries[0].ContextMap()), promptMarker)
		})
	}
}

// @scenario "A failed request's log line never holds the request"
func TestAPlaygroundCallTheProviderRefusesLogsNothingItSaid(t *testing.T) {
	refused := &gatewaydomain.UpstreamError{
		StatusCode: http.StatusTooManyRequests, Provider: "openai", Model: "gpt-5-mini",
		Message: "slow down, " + promptMarker, ErrorCode: "rate_limit_exceeded",
	}
	ended := &fakeStream{closed: true, err: refused}
	proxies := map[string]PlaygroundProxy{
		"provider_refused":         &fakeProxy{syncErr: refused},
		"playground_stream_failed": &endedProxy{stream: ended},
	}
	for line, proxy := range proxies {
		t.Run(line, func(t *testing.T) {
			core, logs := observer.New(zapcore.DebugLevel)
			ctx := clog.Set(context.Background(), zap.New(core))
			w := httptest.NewRecorder()
			if line == "provider_refused" {
				handleSync(ctx, w, proxy, playgroundProxyRequest{})
			} else {
				handleStream(ctx, w, proxy, playgroundProxyRequest{})
			}

			entries := logs.FilterMessage(line).All()
			require.Len(t, entries, 1)
			fields := fmt.Sprint(entries[0].ContextMap())
			assert.NotContains(t, fields, promptMarker)
			assert.Contains(t, fields, "429")
			assert.Contains(t, fields, "rate_limit_exceeded")
			assert.Contains(t, w.Body.String(), promptMarker, "the caller still reads the provider's sentence")
		})
	}
}

// endedProxy answers a stream that is already over.
type endedProxy struct {
	fakeProxy
	stream *fakeStream
}

func (p *endedProxy) DispatchStream(context.Context, playgroundProxyRequest) (playgroundProxyStream, error) {
	return p.stream, nil
}
