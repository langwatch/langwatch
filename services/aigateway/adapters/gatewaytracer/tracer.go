package gatewaytracer

import (
	"bufio"
	"net"
	"net/http"

	otelapi "go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/propagation"
	"go.opentelemetry.io/otel/trace"

	"github.com/langwatch/langwatch/pkg/clog"
	"github.com/langwatch/langwatch/pkg/otelsetup"
)

// Middleware creates a chi middleware that wraps each request in a gateway span.
// It uses the globally-registered TracerProvider (set by pkg/otelsetup).
func Middleware(spanNamer func(*http.Request) string) func(http.Handler) http.Handler {
	tracer := otelapi.Tracer("langwatch-ai-gateway")

	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			name := "lw_gateway.request"
			if spanNamer != nil {
				if n := spanNamer(r); n != "" {
					name = n
				}
			}

			// Always start a fresh root — never inherit client traceparent.
			// The customer's inbound trace (if they propagated one) is
			// OBSERVED — kept distinct from our own new-root ops trace below.
			observedSC := trace.SpanContextFromContext(
				otelapi.GetTextMapPropagator().Extract(
					r.Context(), propagation.HeaderCarrier(r.Header),
				),
			)

			// Our ops trace ID is ours; the customer's trace is separate. Preserve
			// the causal relationship as a span link, though: this lets Grafana jump
			// between a Langy/app trace and the gateway-owned trace without trusting
			// an externally supplied trace ID as the parent of internal telemetry.
			spanOptions := []trace.SpanStartOption{
				trace.WithNewRoot(),
				trace.WithSpanKind(trace.SpanKindServer),
				trace.WithAttributes(
					attribute.String(otelsetup.AttrLangWatchOrigin, OriginGateway),
					attribute.String("http.request.method", r.Method),
					attribute.String("url.path", r.URL.Path),
				),
			}
			if observedSC.IsValid() {
				spanOptions = append(spanOptions,
					trace.WithLinks(trace.Link{SpanContext: observedSC}),
					trace.WithAttributes(
						attribute.String(clog.FieldObservedTraceID, observedSC.TraceID().String()),
						attribute.String(clog.FieldObservedSpanID, observedSC.SpanID().String()),
					),
				)
			}

			ctx, span := tracer.Start(r.Context(), name, spanOptions...)
			sc := span.SpanContext()
			if sc.IsValid() {
				w.Header().Set(HeaderTraceID, sc.TraceID().String())
				w.Header().Set(HeaderSpanID, sc.SpanID().String())
			}
			// Stamp our own trace_id/span_id (WithSpanContext reads the active
			// span) plus the customer's observed.trace_id/observed.span_id on
			// the context logger, so every downstream log line carries the
			// correlation.
			ctx = clog.WithSpanContext(ctx)
			ctx = clog.WithObserved(ctx, observedSC)

			rec := &statusRecorder{ResponseWriter: w, status: 200}
			defer func() {
				if rec.hijacked {
					span.SetAttributes(attribute.Bool("http.connection.hijacked", true))
				}
				// A 4xx is the caller's request refused (a probe on "/", a bad
				// key, a 404), not a gateway failure: OTel leaves a server
				// span UNSET for it, so it does not count against error SLOs.
				// The status code stays on the span as an attribute.
				switch {
				case rec.status >= 500:
					span.SetStatus(codes.Error, http.StatusText(rec.status))
				case rec.status < 400:
					span.SetStatus(codes.Ok, "")
				}
				span.SetAttributes(attribute.Int("http.response.status_code", rec.status))
				span.End()
			}()

			next.ServeHTTP(rec, r.WithContext(ctx))
		})
	}
}

// DefaultSpanName maps routes to canonical span names.
func DefaultSpanName(r *http.Request) string {
	switch r.URL.Path {
	case "/v1/chat/completions":
		return "lw_gateway.chat_completions"
	case "/v1/messages":
		return "lw_gateway.messages"
	case "/v1/embeddings":
		return "lw_gateway.embeddings"
	case "/v1/decisions", "/v1beta/decisions":
		return "lw_gateway.decisions"
	case "/v1/systemone":
		return "lw_gateway.systemone"
	case "/v1/models":
		return "lw_gateway.models"
	}
	return "lw_gateway.request"
}

type statusRecorder struct {
	http.ResponseWriter
	status int
	// hijacked is set once a handler took the connection over.
	hijacked bool
}

// Hijack hands the connection to the handler. The status written before it,
// 101 on a WebSocket upgrade, is what the span keeps.
func (r *statusRecorder) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	conn, rw, err := http.NewResponseController(r.ResponseWriter).Hijack()
	if err == nil {
		r.hijacked = true
	}
	return conn, rw, err
}

func (r *statusRecorder) WriteHeader(code int) {
	r.status = code
	r.ResponseWriter.WriteHeader(code)
}

func (r *statusRecorder) Unwrap() http.ResponseWriter {
	return r.ResponseWriter
}

func (r *statusRecorder) Flush() {
	if f, ok := r.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}
