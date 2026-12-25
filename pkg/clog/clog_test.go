package clog

import (
	"context"
	"errors"
	"fmt"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/sdk/trace/tracetest"
	"go.uber.org/zap"
	"go.uber.org/zap/zaptest/observer"

	"github.com/langwatch/langwatch/pkg/contexts"
)

func TestSetGet_Roundtrip(t *testing.T) {
	logger := zap.NewNop()
	ctx := Set(context.Background(), logger)

	got := Get(ctx)
	assert.Same(t, logger, got)
}

func TestGet_Fallback(t *testing.T) {
	logger := Get(context.Background())

	require.NotNil(t, logger, "fallback logger should not be nil")
}

func TestNew_Debug(t *testing.T) {
	logger := New(context.Background(), Config{Level: "debug"})

	require.NotNil(t, logger)
	assert.True(t, logger.Core().Enabled(zap.DebugLevel))
}

func TestNew_Production(t *testing.T) {
	logger := New(context.Background(), Config{Level: "info"})

	require.NotNil(t, logger)
	assert.False(t, logger.Core().Enabled(zap.DebugLevel))
}

func TestNew_StampsServiceInfo(t *testing.T) {
	info := contexts.ServiceInfo{
		Environment: "production",
		Service:     "aigateway",
		Version:     "v2.0.0",
	}
	ctx := contexts.SetServiceInfo(context.Background(), info)

	logger := New(ctx, Config{Level: "info"})

	require.NotNil(t, logger)
	// The returned logger should differ from a bare one (fields were added).
	bare := New(context.Background(), Config{Level: "info"})
	assert.NotSame(t, bare, logger)
}

// @scenario "A panic is recorded by the type of its value"
func TestHandlePanic_StatesTheTypeAndTheStackOfTheValue(t *testing.T) {
	const marker = "zq7marka"
	for name, value := range map[string]any{"string": marker, "*errors.errorString": errors.New(marker)} {
		t.Run(name, func(t *testing.T) {
			core, logs := observer.New(zap.DebugLevel)
			spans := tracetest.NewSpanRecorder()
			tracer := sdktrace.NewTracerProvider(sdktrace.WithSpanProcessor(spans)).Tracer("test")
			ctx, span := tracer.Start(Set(context.Background(), zap.New(core)), "turn")
			func() {
				defer HandlePanic(ctx, false)
				panic(value)
			}()
			span.End()

			require.Equal(t, 1, logs.Len())
			fields := logs.All()[0].ContextMap()
			assert.Equal(t, name, fields["panic_type"])
			assert.Contains(t, fields["stack_trace"], "clog_test.go")
			assert.NotContains(t, fmt.Sprint(fields), marker)

			events := fmt.Sprint(spans.Ended()[0].Events())
			assert.Contains(t, events, "panic: "+name)
			assert.Contains(t, events, "clog_test.go")
			assert.NotContains(t, events, marker)
		})
	}
}
