package pipeline

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"

	"go.opentelemetry.io/otel/attribute"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/sdk/trace/tracetest"
	"go.uber.org/zap"
	"go.uber.org/zap/zaptest/observer"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// A guardrail that cannot be evaluated is not a guardrail that passed. Before
// this, every evaluation error was logged and the request proceeded, so a
// control plane outage silently disabled every guardrail an operator had
// switched on while the UI kept showing them as active.

func bundleWithGuardrail(requestFailOpen, responseFailOpen bool) *domain.Bundle {
	return &domain.Bundle{
		Config: domain.BundleConfig{
			Guardrails: domain.GuardrailsConfig{
				Pre:              []domain.GuardrailEntry{{ID: "guard_1", Evaluator: "pii"}},
				Post:             []domain.GuardrailEntry{{ID: "guard_2", Evaluator: "pii"}},
				RequestFailOpen:  requestFailOpen,
				ResponseFailOpen: responseFailOpen,
			},
		},
	}
}

func TestGuardrailOutcome(t *testing.T) {
	logger := zap.NewNop()
	ctx := context.Background()

	t.Run("given the guardrail could not be evaluated", func(t *testing.T) {
		t.Run("when the key has not opted into fail-open, the request stops", func(t *testing.T) {
			err := guardrailOutcome(ctx, guardrailOutcomeInput{
				direction: "request",
				err:       errors.New("control plane unreachable"),
				failOpen:  false,
				logger:    logger,
			})
			if err == nil {
				t.Fatal("expected the request to be stopped, got nil")
			}
			if !herr.IsCode(err, domain.ErrGuardrailUpstreamUnavailable) {
				t.Fatalf("err = %v, want %v", err, domain.ErrGuardrailUpstreamUnavailable)
			}
			var refusal herr.E
			if !errors.As(err, &refusal) || !refusal.Retryable {
				t.Fatalf("err = %v, want one the client may retry", err)
			}
		})

		t.Run("when the key opted into fail-open, the request proceeds", func(t *testing.T) {
			err := guardrailOutcome(ctx, guardrailOutcomeInput{
				direction: "request",
				err:       errors.New("control plane unreachable"),
				failOpen:  true,
				logger:    logger,
			})
			if err != nil {
				t.Fatalf("expected the request to proceed, got %v", err)
			}
		})
	})

	for reason, isRetryable := range map[string]bool{"the judge's key was refused": false, "the judge is rate limited": true} {
		/** @scenario "an evaluator that could not judge is a 503 with its reason" */
		t.Run("given an evaluator that could not judge as "+reason+", the caller reads why and whether to retry", func(t *testing.T) {
			unjudged := guardrailOutcomeInput{
				direction: "request", logger: logger,
				err: &domain.GuardrailUnjudgedError{Reason: reason, IsRetryable: isRetryable},
			}
			err := guardrailOutcome(ctx, unjudged)
			var refusal herr.E
			if !errors.As(err, &refusal) || refusal.Code != domain.ErrGuardrailUpstreamUnavailable {
				t.Fatalf("err = %v, want %v", err, domain.ErrGuardrailUpstreamUnavailable)
			}
			if refusal.Retryable != isRetryable || refusal.Meta["message"] != reason {
				t.Fatalf("refusal = %+v, want the reason and retryable %v", refusal, isRetryable)
			}
			unjudged.failOpen = true
			if err := guardrailOutcome(ctx, unjudged); err != nil {
				t.Fatalf("a key that fails open was refused: %v", err)
			}
		})
	}

	t.Run("given a verdict was returned", func(t *testing.T) {
		t.Run("when it blocks, the request stops with guardrail_blocked", func(t *testing.T) {
			err := guardrailOutcome(ctx, guardrailOutcomeInput{
				direction: "request",
				verdict:   domain.GuardrailVerdict{Action: domain.GuardrailBlock, Message: "PII detected"},
				logger:    logger,
			})
			if err == nil {
				t.Fatal("expected the request to be blocked, got nil")
			}
			if !herr.IsCode(err, domain.ErrGuardrailBlocked) {
				t.Fatalf("err = %v, want %v", err, domain.ErrGuardrailBlocked)
			}
		})

		/** @scenario "a guardrail that failed open is recorded on the span" */
		t.Run("when a guardrail failed open, the request proceeds and the span says so", func(t *testing.T) {
			exporter := tracetest.NewInMemoryExporter()
			provider := sdktrace.NewTracerProvider(sdktrace.WithSyncer(exporter))
			t.Cleanup(func() { _ = provider.Shutdown(context.Background()) })
			spanCtx, span := provider.Tracer("test").Start(ctx, "gateway.request")
			core, logged := observer.New(zap.WarnLevel)

			err := guardrailOutcome(spanCtx, guardrailOutcomeInput{
				direction: "request",
				verdict: domain.GuardrailVerdict{
					Action: domain.GuardrailAllow, FailedOpen: true, FailOpenReason: "gr-1: no verdict in time",
				},
				logger: zap.New(core),
			})
			span.End()

			if err != nil {
				t.Fatalf("expected the request to proceed, got %v", err)
			}
			recorded := exporter.GetSpans()[0]
			if !slices.Contains(recorded.Attributes, attribute.Bool("langwatch.guardrail.fail_open", true)) {
				t.Errorf("the pass was not recorded on the span: %+v", recorded.Attributes)
			}
			cause := attribute.String("langwatch.guardrail.cause", "gr-1: no verdict in time")
			if len(recorded.Events) != 1 || !slices.Contains(recorded.Events[0].Attributes, cause) {
				t.Errorf("expected one event with the cause, got %+v", recorded.Events)
			}
			line := fmt.Sprint(logged.FilterMessage("guardrail_fail_open").All()[0].ContextMap())
			if !strings.Contains(line, "cause:") || strings.Contains(line, "no verdict in time") {
				t.Errorf("expected the log line to state the cause without its text, got %s", line)
			}
		})

		t.Run("when it allows, the request proceeds", func(t *testing.T) {
			err := guardrailOutcome(ctx, guardrailOutcomeInput{
				direction: "request",
				verdict:   domain.GuardrailVerdict{Action: domain.GuardrailAllow},
				logger:    logger,
			})
			if err != nil {
				t.Fatalf("expected the request to proceed, got %v", err)
			}
		})
	})
}

func unreachableControlPlane(context.Context, *domain.Bundle, *domain.Request) (domain.GuardrailVerdict, error) {
	return domain.GuardrailVerdict{Action: domain.GuardrailAllow}, errors.New("control plane unreachable")
}

func allowingPre(context.Context, *domain.Bundle, *domain.Request) (domain.GuardrailVerdict, error) {
	return domain.GuardrailVerdict{Action: domain.GuardrailAllow}, nil
}

func allowingPost(context.Context, *domain.Bundle, *domain.Request, *domain.Response) (domain.GuardrailVerdict, error) {
	return domain.GuardrailVerdict{Action: domain.GuardrailAllow}, nil
}

func failingPost(context.Context, *domain.Bundle, *domain.Request, *domain.Response) (domain.GuardrailVerdict, error) {
	return domain.GuardrailVerdict{Action: domain.GuardrailAllow}, errors.New("control plane unreachable")
}

func allowingChunk(context.Context, *domain.Bundle, *domain.Request, []byte) (domain.GuardrailVerdict, error) {
	return domain.GuardrailVerdict{Action: domain.GuardrailAllow}, nil
}

func callWithGuardrail(requestFailOpen, responseFailOpen bool) *Call {
	return &Call{
		Bundle:  bundleWithGuardrail(requestFailOpen, responseFailOpen),
		Request: &domain.Request{Body: []byte(`{"messages":[]}`)},
	}
}

/** @scenario "the check endpoint being unreachable blocks by default" */
func TestGuardrailInterceptorFailsClosedOnEvaluationError(t *testing.T) {
	logger := zap.NewNop()

	// The request direction on a sync call. This is the path a plain
	// completion takes.
	t.Run("given a sync call whose request guardrail cannot be evaluated", func(t *testing.T) {
		dispatched := false
		handler := Guardrail(GuardrailFuncs{Pre: unreachableControlPlane, Post: allowingPost, Chunk: allowingChunk}, nil, logger).
			Sync(func(context.Context, *Call) (*domain.Response, error) {
				dispatched = true
				return &domain.Response{}, nil
			})

		_, err := handler(context.Background(), callWithGuardrail(false, false))
		if err == nil {
			t.Fatal("expected a fail-closed guardrail to stop the request")
		}
		if !herr.IsCode(err, domain.ErrGuardrailUpstreamUnavailable) {
			t.Fatalf("err = %v, want %v", err, domain.ErrGuardrailUpstreamUnavailable)
		}
		if dispatched {
			t.Fatal("the provider must not be called when a fail-closed guardrail cannot be evaluated")
		}
	})

	// The response direction has its own branch, and a provider call has
	// already happened by the time it runs. The response must not reach the
	// caller unchecked.
	t.Run("given a sync call whose response guardrail cannot be evaluated", func(t *testing.T) {
		handler := Guardrail(GuardrailFuncs{Pre: allowingPre, Post: failingPost, Chunk: allowingChunk}, nil, logger).
			Sync(func(context.Context, *Call) (*domain.Response, error) {
				return &domain.Response{}, nil
			})

		resp, err := handler(context.Background(), callWithGuardrail(false, false))
		if err == nil {
			t.Fatal("expected the unchecked response to be withheld")
		}
		if resp != nil {
			t.Fatal("the response must not be returned when its guardrail could not be evaluated")
		}
	})

	// Stream has its own fail-closed branch and is the one most likely to be
	// regressed back to allowing, because the failure is invisible until the
	// stream is already open.
	t.Run("given a streaming call whose request guardrail cannot be evaluated", func(t *testing.T) {
		opened := false
		stream := Guardrail(GuardrailFuncs{Pre: unreachableControlPlane, Post: allowingPost, Chunk: allowingChunk}, nil, logger).
			Stream(func(context.Context, *Call) (domain.StreamIterator, error) {
				opened = true
				return nil, nil
			})

		iter, err := stream(context.Background(), callWithGuardrail(false, false))
		if err == nil {
			t.Fatal("expected a fail-closed guardrail to stop the stream")
		}
		if iter != nil {
			t.Fatal("no iterator may be handed back when the guardrail could not be evaluated")
		}
		if opened {
			t.Fatal("the provider stream must not be opened when a fail-closed guardrail cannot be evaluated")
		}
	})
}

/** @scenario "a key that opted into fail-open passes traffic through" */
func TestGuardrailInterceptorFailsOpenWhenTheKeyOptedIn(t *testing.T) {
	logger := zap.NewNop()

	exporter := tracetest.NewInMemoryExporter()
	provider := sdktrace.NewTracerProvider(sdktrace.WithSyncer(exporter))
	t.Cleanup(func() { _ = provider.Shutdown(context.Background()) })
	ctx, span := provider.Tracer("test").Start(context.Background(), "gateway.request")

	dispatched := false
	handler := Guardrail(GuardrailFuncs{Pre: unreachableControlPlane, Post: allowingPost, Chunk: allowingChunk}, nil, logger).
		Sync(func(context.Context, *Call) (*domain.Response, error) {
			dispatched = true
			return &domain.Response{}, nil
		})

	if _, err := handler(ctx, callWithGuardrail(true, true)); err != nil {
		t.Fatalf("expected a fail-open guardrail to let the request through, got %v", err)
	}
	if !dispatched {
		t.Fatal("the provider should have been called")
	}

	// Passing traffic through an unevaluated guardrail is a degradation, and
	// the request that skipped it is the one being traced. Without this the
	// bypass is invisible to whoever is looking at the trace.
	span.End()
	spans := exporter.GetSpans()
	if len(spans) != 1 {
		t.Fatalf("expected one span, got %d", len(spans))
	}
	var failOpen bool
	for _, attr := range spans[0].Attributes {
		if attr.Key == "langwatch.guardrail.fail_open" {
			failOpen = attr.Value.AsBool()
		}
	}
	if !failOpen {
		t.Errorf("the fail-open bypass was not recorded on the span: %+v", spans[0].Attributes)
	}
	var recorded bool
	for _, event := range spans[0].Events {
		if event.Name == "guardrail_fail_open" {
			recorded = true
		}
	}
	if !recorded {
		t.Errorf("expected a guardrail_fail_open event on the span, got %+v", spans[0].Events)
	}
}

func TestGuardrailOutcomeMarksAnAllowWithNoVerdict(t *testing.T) {
	for _, test := range []struct {
		name     string
		verdict  domain.GuardrailVerdict
		failOpen bool
	}{
		{"a pass", domain.GuardrailVerdict{Action: domain.GuardrailAllow}, false},
		{"a fail open", domain.GuardrailVerdict{
			Action: domain.GuardrailAllow, FailedOpen: true, FailOpenReason: "guardrail did not answer in time",
		}, true},
	} {
		t.Run(test.name, func(t *testing.T) {
			exporter := tracetest.NewInMemoryExporter()
			provider := sdktrace.NewTracerProvider(sdktrace.WithSyncer(exporter))
			ctx, span := provider.Tracer("test").Start(context.Background(), "request")

			err := guardrailOutcome(ctx, guardrailOutcomeInput{
				direction: "request", verdict: test.verdict, logger: zap.NewNop(),
			})
			span.End()

			if err != nil {
				t.Fatalf("expected the request to proceed, got %v", err)
			}
			marked := false
			for _, attr := range exporter.GetSpans()[0].Attributes {
				marked = marked || (attr.Key == "langwatch.guardrail.fail_open" && attr.Value.AsBool())
			}
			if marked != test.failOpen {
				t.Errorf("fail_open on the span = %v, want %v", marked, test.failOpen)
			}
		})
	}
}

type threeChunks struct{ read int }

func (s *threeChunks) Next(context.Context) bool { s.read++; return s.read <= 3 }
func (s *threeChunks) Chunk() []byte             { return []byte("chunk") }
func (s *threeChunks) Usage() domain.Usage       { return domain.Usage{} }
func (s *threeChunks) Err() error                { return nil }
func (s *threeChunks) Close() error              { return nil }

/** @scenario "a stream chunk let through without a verdict marks the span and the log" */
func TestStreamChunkThatFailsOpenIsReportedOncePerStream(t *testing.T) {
	exporter := tracetest.NewInMemoryExporter()
	provider := sdktrace.NewTracerProvider(sdktrace.WithSyncer(exporter))
	ctx, span := provider.Tracer("test").Start(context.Background(), "gateway.request")
	core, logs := observer.New(zap.WarnLevel)

	unjudged := func(context.Context, *domain.Bundle, *domain.Request, []byte) (domain.GuardrailVerdict, error) {
		return domain.GuardrailVerdict{
			Action: domain.GuardrailAllow, FailedOpen: true, FailOpenReason: "no verdict in 50ms",
		}, nil
	}
	stream := Guardrail(GuardrailFuncs{Pre: allowingPre, Post: allowingPost, Chunk: unjudged}, nil, zap.New(core)).
		Stream(func(context.Context, *Call) (domain.StreamIterator, error) { return &threeChunks{}, nil })
	call := callWithGuardrail(false, false)
	call.Bundle.Config.Guardrails.Post = nil
	call.Bundle.Config.Guardrails.StreamChunk = []domain.GuardrailEntry{{ID: "guard_3", Evaluator: "exact"}}
	iter, err := stream(ctx, call)
	if err != nil {
		t.Fatalf("expected the stream to open, got %v", err)
	}
	chunks := 0
	for iter.Next(ctx) {
		chunks++
	}
	span.End()

	if chunks != 3 {
		t.Errorf("chunks = %d, want every chunk let through", chunks)
	}
	if got := logs.FilterMessage("guardrail_fail_open").Len(); got != 1 {
		t.Errorf("warnings = %d, want one per stream", got)
	}
	spans := exporter.GetSpans()
	if len(spans) != 1 || len(spans[0].Events) != 1 || spans[0].Events[0].Name != "guardrail_fail_open" {
		t.Fatalf("expected one guardrail_fail_open event, got %+v", spans)
	}
	attributes := map[string]string{}
	for _, attr := range spans[0].Attributes {
		attributes[string(attr.Key)] = attr.Value.String()
	}
	if attributes["langwatch.guardrail.fail_open"] != "true" ||
		attributes["langwatch.guardrail.direction"] != "stream_chunk" {
		t.Errorf("the bypass was not marked on the span: %v", attributes)
	}
}
