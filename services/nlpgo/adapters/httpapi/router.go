// Package httpapi is the driving HTTP adapter for nlpgo. It mounts the
// /go/* surface (the Go engine and gateway proxy) and exposes health
// endpoints. Any other path returns a typed 502 (go-only mode); there
// is no Python service to proxy to.
package httpapi

import (
	"context"
	"crypto/ed25519"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/pkg/health"
	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/pkg/httpmiddleware"
	"github.com/langwatch/langwatch/pkg/otelsetup"
	gatewaydomain "github.com/langwatch/langwatch/services/aigateway/domain"
	"github.com/langwatch/langwatch/services/nlpgo/adapters/litellm"
	"github.com/langwatch/langwatch/services/nlpgo/app"
	"github.com/langwatch/langwatch/services/nlpgo/domain"
)

// RouterDeps are the dependencies the router needs.
type RouterDeps struct {
	App     *app.App
	Logger  *zap.Logger
	Health  *health.Registry
	Version string
	// MaxRequestBodyBytes caps per-request body size. 0 = no cap (used
	// by tests). In production the operator sets this via env.
	MaxRequestBodyBytes int64
	// PlaygroundProxy serves /go/proxy/v1/* by forwarding to the
	// in-process aigateway dispatcher. nil → /go/proxy/v1/* returns the
	// 501 stub (used by tests that don't exercise the playground path).
	PlaygroundProxy PlaygroundProxy
	// ModelCatalog names the output token limit each model takes on
	// /go/proxy/v1/*. nil keeps the engine's name rule for every model.
	ModelCatalog litellm.OutputTokensLookup
	// StreamHeartbeat is the is_alive_response cadence for
	// /go/studio/execute, from the operator's
	// NLPGO_ENGINE_STREAM_HEARTBEAT_SECONDS. Zero → DefaultStreamHeartbeat.
	StreamHeartbeat time.Duration
	// StreamIdleTimeout closes /go/studio/execute when the engine
	// stream emits nothing for this long, from the operator's
	// NLPGO_ENGINE_STREAM_IDLE_TIMEOUT_SECONDS. Zero →
	// DefaultStreamIdleTimeout.
	StreamIdleTimeout time.Duration
	// InternalSecret is the secret shared with the LangWatch app, from the
	// operator's LANGWATCH_NLP_INTERNAL_SECRET. Every /go/* route requires
	// it in the X-LangWatch-NLP-Secret header. Empty leaves those routes
	// open, which is what lets an install configured before this variable
	// existed keep serving; see RequireInternalSecret.
	InternalSecret string
	// OTel is the OpenTelemetry provider whose `ForceFlush` is called
	// after each /go/studio/* request, so spans for the just-finished
	// workflow ship to the collector before the Lambda runtime freezes
	// the process. nil → no per-request flush (tests, dev runs without
	// telemetry).
	OTel *otelsetup.Provider
	// PrivateEndpointsVerifyKeys check the signed private endpoint bindings
	// the app sends (ADR-203), from LANGWATCH_PRIVATE_ENDPOINTS_VERIFY_KEY. An
	// envelope verifies under any of them. Empty refuses every request that
	// carries bindings; requests without them keep today's endpoint rules.
	PrivateEndpointsVerifyKeys []ed25519.PublicKey
}

// NewRouter assembles the chi router.
func NewRouter(deps RouterDeps) http.Handler {
	registerErrorStatuses()

	r := chi.NewRouter()

	r.Use(httpmiddleware.RequestID)
	r.Use(httpmiddleware.Recover())
	r.Use(httpmiddleware.Telemetry())
	if deps.Version != "" {
		r.Use(httpmiddleware.Version("X-LangWatch-NLPGO-Version", deps.Version))
	}
	if deps.MaxRequestBodyBytes > 0 {
		r.Use(httpmiddleware.MaxBodyBytes(deps.MaxRequestBodyBytes))
	}

	if deps.Health != nil {
		r.Get("/healthz", deps.Health.Liveness)
		r.Get("/readyz", deps.Health.Readiness)
		r.Get("/startupz", deps.Health.Startup)
	}

	// The health routes above stay open: Kubernetes probes and the compose
	// healthcheck call them, and they report liveness only. Everything the
	// app actually drives lives under /go and is guarded.
	r.Route("/go", func(g chi.Router) {
		g.Use(RequireInternalSecret(deps.InternalSecret))
		g.Use(withPrivateEndpointsVerifyKeys(deps.PrivateEndpointsVerifyKeys))
		g.Get("/version", versionHandler(deps.Version))
		g.Route("/studio", func(s chi.Router) {
			if deps.OTel != nil {
				s.Use(forceFlushMiddleware(deps.OTel))
			}
			s.Post("/execute_sync", executeSyncHandler(deps.App))
			s.Post("/execute", executeStreamHandler(deps.App, deps.StreamHeartbeat, deps.StreamIdleTimeout))
		})
		g.Post("/evaluators/lingua/language_detection/evaluate", languageDetectionHandler)
		g.HandleFunc("/proxy/v1/*", proxyPassthroughHandler(deps.PlaygroundProxy, deps.ModelCatalog))
		g.HandleFunc("/proxy/v1beta/*", proxyPassthroughHandler(deps.PlaygroundProxy, deps.ModelCatalog))
	})

	// Anything outside /go/* and the health routes gets a typed 502 with
	// a self-explaining body. nlpgo is the only NLP engine and serves
	// only /go/*; there is no Python service to proxy to.
	r.NotFound(goOnlyModeFallback)
	r.MethodNotAllowed(goOnlyModeFallback)

	return r
}

// goOnlyModeFallback handles any request outside /go/* and the health
// routes. nlpgo is the only NLP engine and serves just /go/*; there is
// no Python service to proxy to. The 502 status is kept (it matches the
// old proxypass "upstream unavailable" code) so any existing client
// retry logic is unaffected; the body explains the caller hit a legacy
// non-/go path.
//
// Pinned by router_go_only_mode_test.go.
func goOnlyModeFallback(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.WriteHeader(http.StatusBadGateway)
	_, _ = w.Write([]byte(
		"nlpgo serves only /go/* paths (studio execution + the playground " +
			"proxy) and the health endpoints. There is no Python service " +
			"behind it, so a request to any other path means the caller used " +
			"a legacy non-/go route.\nPath attempted: " + r.URL.Path + "\n",
	))
}

// forceFlushMiddleware exports any pending spans synchronously after
// each /go/studio/* request returns. Mirrors langwatch_nlp commit
// 1f1d62f55 ("flush spans immediately after workflow execution to
// avoid ~180s ingestion delay caused by Lambda freezing the
// BatchSpanProcessor background thread"). The flush runs in a fresh
// 5-second-bounded context so a hung collector can't block the
// caller indefinitely; the flush itself is best-effort — span loss
// during a collector outage is preferable to wedged requests.
func forceFlushMiddleware(provider *otelsetup.Provider) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			defer func() {
				flushCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				defer cancel()
				_ = provider.ForceFlush(flushCtx)
			}()
			next.ServeHTTP(w, r)
		})
	}
}

var errorsRegistered bool

func registerErrorStatuses() {
	if errorsRegistered {
		return
	}
	errorsRegistered = true
	herr.RegisterStatus(domain.ErrInvalidWorkflow, http.StatusBadRequest)
	herr.RegisterStatus(domain.ErrInvalidDataset, http.StatusBadRequest)
	herr.RegisterStatus(domain.ErrUnsupportedNodeKind, http.StatusNotImplemented)
	herr.RegisterStatus(domain.ErrUnauthorized, http.StatusUnauthorized)
	herr.RegisterStatus(domain.ErrBadRequest, http.StatusBadRequest)
	herr.RegisterStatus(domain.ErrNotFound, http.StatusNotFound)
	herr.RegisterStatus(domain.ErrInternal, http.StatusInternalServerError)
	herr.RegisterStatus(domain.ErrIdleTimeout, http.StatusGatewayTimeout)
	herr.RegisterStatus(domain.ErrCodeBlockTimeout, http.StatusGatewayTimeout)
	herr.RegisterStatus(domain.ErrSSRFBlocked, http.StatusBadRequest)
	herr.RegisterStatus(domain.ErrJSONPathNoMatch, http.StatusUnprocessableEntity)
	herr.RegisterStatus(domain.ErrUpstreamHTTP, http.StatusBadGateway)
	herr.RegisterStatus(domain.ErrChildUnavailable, http.StatusServiceUnavailable)
	herr.RegisterStatus(domain.ErrGatewayUnavailable, http.StatusBadGateway)
	// Refusals the in-process dispatcher makes of a caller; the playground
	// proxy forwards them as the 4xx they are rather than as a 502.
	herr.RegisterStatus(gatewaydomain.ErrRateLimited, http.StatusTooManyRequests)
	herr.RegisterStatus(gatewaydomain.ErrBudgetExceeded, http.StatusPaymentRequired)
	herr.RegisterStatus(gatewaydomain.ErrModelNotAllowed, http.StatusBadRequest)
	herr.RegisterStatus(gatewaydomain.ErrProviderNotBound, http.StatusBadRequest)
	herr.RegisterStatus(gatewaydomain.ErrModelNotRecognized, http.StatusBadRequest)
}
