package pipeline

// The Trace interceptor carries BundleConfig.TraceContent to AITraceParams on
// every exit, so a structural key's bodies are dropped on a failure too.
//
// Spec: specs/ai-gateway/trace-content.feature

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/pkg/aitrace"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

func structuralBundle() *domain.Bundle {
	return &domain.Bundle{
		ProjectID:    "proj_test",
		VirtualKeyID: "vk_test",
		Config: domain.BundleConfig{
			TraceProjectID: "proj_test",
			TraceContent:   aitrace.TraceContentStructural,
		},
	}
}

// @scenario "The pipeline hands the key's trace content to the span"
func TestTracePassesTraceContentToEndParams(t *testing.T) {
	request := &domain.Request{
		Type:     domain.RequestTypeSystemOne,
		Resolved: &domain.ResolvedModel{ModelID: "jev-1.14.0", ProviderID: domain.ProviderTypeSafe},
	}

	t.Run("when the sync call succeeds", func(t *testing.T) {
		captured := newCapturedEnd()
		next := func(context.Context, *Call) (*domain.Response, error) { return &domain.Response{}, nil }

		_, err := Trace(passThroughBegin, captured.End).Sync(next)(context.Background(), &Call{
			Bundle: structuralBundle(), Request: request, Meta: &MetaAccumulator{},
		})

		require.NoError(t, err)
		captured.WaitForEnd(t)
		assert.Equal(t, aitrace.TraceContentStructural, captured.params.TraceContent)
	})

	t.Run("when the sync call fails upstream", func(t *testing.T) {
		captured := newCapturedEnd()
		next := func(context.Context, *Call) (*domain.Response, error) {
			return nil, &domain.UpstreamError{StatusCode: 502}
		}

		_, err := Trace(passThroughBegin, captured.End).Sync(next)(context.Background(), &Call{
			Bundle: structuralBundle(), Request: request, Meta: &MetaAccumulator{},
		})

		require.Error(t, err)
		captured.WaitForEnd(t)
		assert.Equal(t, aitrace.TraceContentStructural, captured.params.TraceContent)
	})

	t.Run("when the stream never establishes", func(t *testing.T) {
		captured := newCapturedEnd()
		next := func(context.Context, *Call) (domain.StreamIterator, error) {
			return nil, &domain.UpstreamError{StatusCode: 504}
		}

		_, err := Trace(passThroughBegin, captured.End).Stream(next)(context.Background(), &Call{
			Bundle: structuralBundle(), Request: request, Meta: &MetaAccumulator{},
		})

		require.Error(t, err)
		captured.WaitForEnd(t)
		assert.Equal(t, aitrace.TraceContentStructural, captured.params.TraceContent)
	})

	t.Run("when the stream closes", func(t *testing.T) {
		captured := newCapturedEnd()
		next := func(context.Context, *Call) (domain.StreamIterator, error) {
			return newChunkedStub([][]byte{[]byte("data: {}\n\n")}), nil
		}

		iter, err := Trace(passThroughBegin, captured.End).Stream(next)(context.Background(), &Call{
			Bundle: structuralBundle(), Request: request, Meta: &MetaAccumulator{},
		})

		require.NoError(t, err)
		for iter.Next(context.Background()) {
			_ = iter.Chunk()
		}
		captured.WaitForEnd(t)
		assert.Equal(t, aitrace.TraceContentStructural, captured.params.TraceContent)
	})
}
