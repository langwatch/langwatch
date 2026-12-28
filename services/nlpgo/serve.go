package nlpgo

import (
	"context"
	"crypto/ed25519"
	"net/http"
	"time"

	"go.uber.org/zap"

	"github.com/langwatch/langwatch/pkg/contexts"
	"github.com/langwatch/langwatch/pkg/lifecycle"
	gatewaydomain "github.com/langwatch/langwatch/services/aigateway/domain"
	"github.com/langwatch/langwatch/services/nlpgo/adapters/httpapi"
	"github.com/langwatch/langwatch/services/nlpgo/adapters/litellm"
	"github.com/langwatch/langwatch/services/nlpgo/app"
)

// Serve wires the app into HTTP transport and lifecycle management,
// blocking until shutdown.
//
// `in.Playground.Proxy` may be nil in test contexts that don't exercise the
// /go/proxy/v1/* path; the handler falls back to a typed 501 in that
// case so misconfiguration is loud rather than silent.
func Serve(ctx context.Context, in ServeInput) error {
	application, deps, cfg, playground := in.App, in.Deps, in.Cfg, in.Playground
	deps.Logger.Info("nlpgo_starting", zap.String("addr", cfg.Server.Addr))

	logInternalAuthPosture(deps.Logger, cfg.InternalSecret)

	info := contexts.MustGetServiceInfo(ctx)
	handler := httpapi.NewRouter(newRouterDeps(routerDepsInput{
		App:        application,
		Deps:       deps,
		Cfg:        cfg,
		Version:    info.Version,
		Playground: playground,
	}))

	srv := &http.Server{
		Handler:           handler,
		Addr:              cfg.Server.Addr,
		ReadHeaderTimeout: 10 * time.Second,
		// net/http rejects requests whose header section exceeds this with a
		// pre-handler 431 that never reaches our logging. Requests arrive
		// through LWA, which folds upstream metadata into headers, so give
		// them ample room instead of the 1 MiB default.
		MaxHeaderBytes: 8 << 20,
	}

	g := lifecycle.New(
		lifecycle.WithGraceful(time.Duration(cfg.Server.GracefulSeconds)*time.Second),
		lifecycle.WithHealth(deps.Health),
	)
	g.Add(buildServices(deps, srv)...)
	return g.Run(ctx)
}

// logInternalAuthPosture says out loud which of the two postures this process
// is in. The engine runs user-authored code for whichever project the request
// body names and authenticates no project itself, so an operator reading the
// log of an unguarded install should find that stated rather than have to
// infer it from the absence of a line.
//
// Separate from Serve so the posture is assertable without binding a listener.
func logInternalAuthPosture(logger *zap.Logger, secret string) {
	if secret == "" {
		logger.Warn("nlpgo_internal_auth_disabled",
			zap.String("variable", "LANGWATCH_NLP_INTERNAL_SECRET"),
			zap.String("effect", "/go routes accept any caller that can reach this address"),
		)
		return
	}
	logger.Info("nlpgo_internal_auth_enabled",
		zap.String("header", httpapi.InternalSecretHeader),
	)
}

// ServeInput is what Serve runs: the app, its dependencies and config, and
// what serves the playground proxy.
type ServeInput struct {
	App        *app.App
	Deps       *Deps
	Cfg        Config
	Playground PlaygroundWiring
}

// PlaygroundWiring is what serves /go/proxy/v1/*: the proxy into the
// in-process gateway, and the model catalog that names each model's output
// token limit (nil keeps the engine's name rule).
type PlaygroundWiring struct {
	Proxy        httpapi.PlaygroundProxy
	ModelCatalog litellm.OutputTokensLookup
}

// routerDepsInput carries everything newRouterDeps needs to map the
// service config onto the HTTP adapter. A struct rather than a positional
// list so a new knob is named at the call site instead of joining a row of
// interchangeable arguments.
type routerDepsInput struct {
	App        *app.App
	Deps       *Deps
	Cfg        Config
	Version    string
	Playground PlaygroundWiring
}

// newRouterDeps maps the service config onto the HTTP adapter's
// dependencies. Extracted from Serve so a test can assert which
// operator knob reaches which transport option without binding a
// listener or standing up the engine.
func newRouterDeps(in routerDepsInput) httpapi.RouterDeps {
	return httpapi.RouterDeps{
		App:                 in.App,
		Logger:              in.Deps.Logger,
		Health:              in.Deps.Health,
		Version:             in.Version,
		MaxRequestBodyBytes: in.Cfg.Server.MaxRequestBodyBytes,
		InternalSecret:      in.Cfg.InternalSecret,
		// LoadConfig already refused a malformed key.
		PrivateEndpointsVerifyKeys: mustPrivateEndpointsVerifyKeys(in.Cfg.PrivateEndpointsVerifyKey),
		PlaygroundProxy:            in.Playground.Proxy,
		ModelCatalog:               in.Playground.ModelCatalog,
		OTel:                       in.Deps.OTel,
		StreamHeartbeat:            resolveStreamHeartbeat(in.Cfg.Engine.StreamHeartbeatSeconds),
		StreamIdleTimeout:          resolveStreamIdleTimeout(in.Cfg.Engine.StreamIdleTimeoutSeconds),
	}
}

// resolveStreamHeartbeat converts the operator's
// NLPGO_ENGINE_STREAM_HEARTBEAT_SECONDS into the is_alive_response
// cadence the SSE handler applies.
//
// Zero or negative returns zero, which defers to the handler's own
// DefaultStreamHeartbeat — one default, in one place. Passing a
// non-positive duration on instead would reach engine.ExecuteStream,
// which starts no heartbeat goroutine at all below zero, so a typo in a
// config file would silently stop every is_alive_response frame and let
// intermediate proxies tear down healthy long-running streams.
func resolveStreamHeartbeat(seconds int) time.Duration {
	if seconds <= 0 {
		return 0
	}
	return time.Duration(seconds) * time.Second
}

// resolveStreamIdleTimeout converts the operator's
// NLPGO_ENGINE_STREAM_IDLE_TIMEOUT_SECONDS into the silence budget the SSE
// handler enforces.
//
// Zero or negative returns zero, which defers to the handler's own
// DefaultStreamIdleTimeout — one default, in one place. Passing a
// non-positive duration on instead would arm a timer that fires before the
// first engine event, so a typo in a config file would tear down every
// stream at once rather than only the stalled ones.
func resolveStreamIdleTimeout(seconds int) time.Duration {
	if seconds <= 0 {
		return 0
	}
	return time.Duration(seconds) * time.Second
}

// buildServices returns the lifecycle services Serve registers.
// Extracted from Serve so tests can assert the set directly. The HTTP
// listener binds $PORT; on Lambda that is all the init phase needs, so
// init completes in milliseconds.
func buildServices(deps *Deps, srv *http.Server) []lifecycle.Service {
	return []lifecycle.Service{
		lifecycle.Closer("otel", deps.OTel.Shutdown),
		lifecycle.Closer("profiling", deps.Profiler.Shutdown),
		lifecycle.ListenServer("http", srv),
	}
}

// mustPrivateEndpointsVerifyKeys decodes the verify keys LoadConfig has
// already validated; a value that still does not decode leaves no key, so
// every request carrying bindings is refused.
func mustPrivateEndpointsVerifyKeys(raw string) []ed25519.PublicKey {
	keys, err := gatewaydomain.ParsePrivateEndpointsVerifyKeys(raw)
	if err != nil {
		return nil
	}
	return keys
}
