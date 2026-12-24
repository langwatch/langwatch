package httpapi

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap"
	"go.uber.org/zap/zapcore"
	"go.uber.org/zap/zaptest/observer"

	"github.com/langwatch/langwatch/pkg/clog"
	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/pkg/logsafe"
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

const promptMarker = "MARKER-the-private-sentence-of-the-prompt"

// @scenario "A failed request's log line never holds the request"
func TestFailedRequestLineNeverHoldsThePrompt(t *testing.T) {
	core, logs := observer.New(zapcore.DebugLevel)
	ctx := logsafe.NewContext(clog.Set(context.Background(), zap.New(core)))
	logsafe.Hold(ctx, []byte(`{"model":"gpt-5-mini","messages":[{"role":"user","content":"`+promptMarker+`"}]}`))
	w := httptest.NewRecorder()

	writeHandlerError(ctx, w, herr.New(ctx, domain.ErrGatewayUnavailable,
		herr.M{"reason": "gateway_dispatch", "message": "failed on " + promptMarker},
		fmt.Errorf("dispatch: %w", &gatewaydomain.UpstreamError{
			StatusCode: 503, Provider: "openai", ErrorCode: "overloaded", Message: promptMarker,
		}),
		errors.New("dial tcp: connection refused")))

	entries := logs.FilterMessage("request_failed").All()
	require.Len(t, entries, 1)
	fields := entries[0].ContextMap()
	assert.NotContains(t, fmt.Sprint(fields), "MARKER")
	assert.Equal(t, "gateway_dispatch", fields["reason"])
	assert.Equal(t, logsafe.Withheld, fields["message"])
	assert.Contains(t, fmt.Sprint(fields["reasons"]), "answered 503 openai overloaded")
	assert.Contains(t, fmt.Sprint(fields["reasons"]), "dial tcp: connection refused")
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
			logsafe.Middleware(handler).ServeHTTP(httptest.NewRecorder(), r)

			entries := logs.FilterMessage(line).All()
			require.Len(t, entries, 1)
			assert.NotContains(t, fmt.Sprint(entries[0].ContextMap()), "MARKER")
		})
	}
}
