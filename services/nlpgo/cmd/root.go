// Package cmd exposes the nlpgo service entrypoint for the mono-binary.
package cmd

import (
	"context"
	"net/http"
	"os"
	"strings"
	"time"

	"go.uber.org/zap"

	"github.com/langwatch/langwatch/pkg/clog"
	"github.com/langwatch/langwatch/pkg/contexts"
	"github.com/langwatch/langwatch/services/aigateway/dispatcher"
	"github.com/langwatch/langwatch/services/aigateway/domain"
	"github.com/langwatch/langwatch/services/nlpgo"
	"github.com/langwatch/langwatch/services/nlpgo/adapters/dispatcheradapter"
	"github.com/langwatch/langwatch/services/nlpgo/adapters/httpapi"
	"github.com/langwatch/langwatch/services/nlpgo/adapters/litellm"
	"github.com/langwatch/langwatch/services/nlpgo/adapters/llmexecutor"
	"github.com/langwatch/langwatch/services/nlpgo/adapters/modelcatalog"
	"github.com/langwatch/langwatch/services/nlpgo/app"
	"github.com/langwatch/langwatch/services/nlpgo/app/engine"
	"github.com/langwatch/langwatch/services/nlpgo/app/engine/blocks/agentblock"
	"github.com/langwatch/langwatch/services/nlpgo/app/engine/blocks/codeblock"
	"github.com/langwatch/langwatch/services/nlpgo/app/engine/blocks/evaluatorblock"
	"github.com/langwatch/langwatch/services/nlpgo/app/engine/blocks/httpblock"
)

// Options are the per-instance overrides a host applies on top of the
// service's own configuration.
//
// Addr exists because two services sharing one process cannot both read
// SERVER_ADDR: the combined Go development process (`service combined`) hands
// each one the port it was allocated instead. Empty means "whatever the
// service's own configuration resolved", which is what every deployment uses.
type Options struct {
	Addr string
	// WithoutInternalSecret serves /go/* with no shared secret, the posture of a
	// per-project studio function, whose environment never carries one (lambdasim).
	WithoutInternalSecret bool
}

// Root is the service entrypoint called by cmd/service.
func Root(ctx context.Context, _ []string) error {
	return Run(ctx, Options{})
}

// Run boots the NLP engine with the host's overrides applied.
func Run(ctx context.Context, opts Options) error {
	cfg, err := nlpgo.LoadConfig(ctx)
	if err != nil {
		return err
	}
	if opts.Addr != "" {
		cfg.Server.Addr = opts.Addr
	}
	if opts.WithoutInternalSecret {
		cfg.InternalSecret = ""
	}

	ctx = withPublicServiceName(ctx, &cfg)
	allowedProxyHosts := resolveAllowedProxyHosts(&cfg)

	ctx, deps, err := nlpgo.NewDeps(ctx, cfg)
	if err != nil {
		return err
	}

	// One egress policy value, built once and shared by the HTTP block and
	// the remote-attachment fetcher so the two can never drift apart.
	ssrfOpts := httpblock.SSRFOptions{
		AllowedHosts:     allowedProxyHosts,
		StrictPublicOnly: cfg.Engine.EgressStrictPublicOnly,
		// BLOCK_LOCAL_HTTP_CALLS is the product-wide switch for reaching
		// private networks, and this is where it reaches the workflow
		// engine. It is read as a permission here because the block is
		// spelled as one; see SSRFOptions.AllowLocal.
		AllowLocal: !cfg.BlockLocalHTTPCalls,
		Logger:     deps.Logger,
	}
	clog.Get(ctx).Info("nlpgo_egress_policy",
		zap.Bool("block_local_http_calls", cfg.BlockLocalHTTPCalls),
		zap.Bool("strict_public_only", ssrfOpts.StrictPublicOnly),
		zap.Int("allowed_hosts", len(allowedProxyHosts)),
	)

	httpExec := newHTTPExecutor(cfg.Engine, ssrfOpts)
	codeExec, err := newCodeExecutor(&cfg, os.Getenv, deps.Logger)
	if err != nil {
		return err
	}

	// In-process AI Gateway dispatcher. The library pivot: nlpgo no
	// longer reaches the gateway over HTTP. Bifrost lives in the same
	// Go process and dispatches directly to providers using the
	// per-request credentials llmexecutor builds from the workflow's
	// litellm_params. No HMAC, no fourth server, no public hop.
	disp, err := dispatcher.New(ctx, dispatcher.Options{
		Logger:                         deps.Logger,
		BlockLocalHTTPCalls:            cfg.BlockLocalHTTPCalls,
		RequireHTTPSCustomerEndpoints:  cfg.RequireHTTPSCustomerEndpoints,
		AllowedEndpointHosts:           allowedProxyHosts,
		AllowAmbientBedrockCredentials: cfg.AllowAmbientBedrockCredentials,
		VertexDeploymentCredentials:    cfg.VertexDeploymentCredentials,
	})
	if err != nil {
		return err
	}
	defer disp.Close()
	catalog := loadModelCatalog(deps.Logger, cfg.ModelCatalogDir)
	llm := llmexecutor.New(dispatcheradapter.New(disp), llmexecutor.WithModelCatalog(catalog))
	deps.Logger.Info("nlpgo_llm_wired", zap.String("transport", "in_process_dispatcher"))

	// Playground proxy uses the SAME dispatcher (no second Bifrost
	// process). It bridges the OpenAI-shape /go/proxy/v1/* surface
	// (used by the prompt playground + model.factory.ts) into the
	// in-process gateway. Header-based auth: x-litellm-* → Credential.
	playground := nlpgo.PlaygroundWiring{
		Proxy:        httpapi.NewPlaygroundProxyFromShim(playgroundDispatcherShim{disp: disp}),
		ModelCatalog: catalog,
	}

	eng := newEngine(&cfg, engineParts{http: httpExec, ssrf: ssrfOpts, code: codeExec, llm: llm})
	executor := engineAdapter{eng: eng}

	application := app.New(
		app.WithLogger(deps.Logger),
		app.WithWorkflowExecutor(executor),
	)

	return nlpgo.Serve(ctx, nlpgo.ServeInput{App: application, Deps: deps, Cfg: cfg, Playground: playground})
}

// withPublicServiceName stamps the operator-facing service identity on ctx.
func withPublicServiceName(ctx context.Context, cfg *nlpgo.Config) context.Context {
	info := contexts.MustGetServiceInfo(ctx)
	info.Environment = cfg.Environment
	// Override the OTel-facing service.name. The mono-binary subcommand
	// is `nlpgo` (Helm chart, Lambda task, dev shell invoke `service
	// nlpgo`), but everywhere operators look at this service — charts,
	// architecture diagrams, deployment names — it's "langwatch-service-nlp".
	// Studio's trace drawer reads `service.name` for its SERVICE column,
	// so the "nlpgo" label there leaked an implementation detail of the
	// Python→Go migration (rchaves dogfood 2026-05-14). Keep the binary
	// command name as-is and rename only the public-facing identity.
	info.Service = "langwatch-service-nlp"
	ctx = contexts.SetServiceInfo(ctx, *info)
	return ctx
}

// resolveAllowedProxyHosts prefers the top-level allow-list over the engine's.
func resolveAllowedProxyHosts(cfg *nlpgo.Config) []string {
	allowedProxyHosts := splitCSV(cfg.AllowedProxyHosts)
	if len(allowedProxyHosts) == 0 {
		allowedProxyHosts = splitCSV(cfg.Engine.AllowedProxyHosts)
	}
	return allowedProxyHosts
}

// engineParts are the executors Run has already built for the engine.
type engineParts struct {
	http *httpblock.Executor
	ssrf httpblock.SSRFOptions
	code *codeblock.Executor
	llm  *llmexecutor.Executor
}

// newEngine wires the executors and the LangWatch callbacks into one engine.
func newEngine(cfg *nlpgo.Config, parts engineParts) *engine.Engine {
	// Evaluator + agent-workflow blocks call the LangWatch app's own
	// HTTP API. Both share the same LangWatchBaseURL.
	evalExec := newEvaluatorExecutor(cfg.Engine)
	agentWfRunner := newAgentWorkflowRunner(cfg.Engine)

	return engine.New(engine.Options{
		HTTP: parts.http,
		// Remote prompt attachments are fetched under the same SSRF policy
		// (and customer allow-list) as the HTTP block.
		SSRF:             parts.ssrf,
		Code:             parts.code,
		LLM:              parts.llm,
		Evaluator:        evalExec,
		AgentWorkflow:    agentWfRunner,
		LangWatchBaseURL: resolveLangWatchBaseURL(cfg.Engine.LangWatchBaseURL, os.Getenv),
	})
}

// newCodeExecutor builds the code-block executor from the operator-facing
// engine config. Extracted from Root so the wiring itself — which operator
// knob reaches which executor option — is reachable from a test without
// standing up the whole service.
//
// `getenv` is injected so tests don't need to mutate process env.
func newCodeExecutor(cfg *nlpgo.Config, getenv func(string) string, logger *zap.Logger) (*codeblock.Executor, error) {
	return codeblock.New(codeExecutorOptionsFor(cfg, getenv, logger))
}

// codeExecutorOptionsFor adds the operator's HTTP-block egress settings to the
// engine options, so code blocks reach what HTTP nodes may reach.
func codeExecutorOptionsFor(cfg *nlpgo.Config, getenv func(string) string, logger *zap.Logger) codeblock.Options {
	options := codeExecutorOptions(cfg.Engine, getenv, logger)
	options.EgressAllowedHosts = resolveAllowedProxyHosts(cfg)
	options.EgressAllowLocal = !cfg.BlockLocalHTTPCalls
	options.EgressStrictPublicOnly = cfg.Engine.EgressStrictPublicOnly
	return options
}

// codeExecutorOptions maps the operator's engine config to executor options.
func codeExecutorOptions(engineCfg nlpgo.EngineConfig, getenv func(string) string, logger *zap.Logger) codeblock.Options {
	return codeblock.Options{
		Logger: logger,
		Python: resolveSandboxPython(engineCfg.SandboxPython, getenv),
		// The instance a code node's LangWatch SDK calls. It is the same URL
		// the evaluator blocks call back on, and it is injected only next to
		// a run's own sandbox key.
		SandboxEndpoint: resolveLangWatchBaseURL(
			engineCfg.LangWatchBaseURL,
			getenv,
		),
		DefaultTimeout: resolveTimeoutSeconds(engineCfg.CodeBlockTimeoutSeconds),
	}
}

// newHTTPExecutor builds the HTTP-block executor from the operator-facing
// engine config. `agent_type=http` nodes run through this same executor, so
// NLPGO_ENGINE_HTTP_BLOCK_TIMEOUT_SECONDS bounds both.
func newHTTPExecutor(engineCfg nlpgo.EngineConfig, ssrfOpts httpblock.SSRFOptions) *httpblock.Executor {
	return httpblock.New(httpblock.Options{
		SSRF:           ssrfOpts,
		DefaultTimeout: resolveTimeoutSeconds(engineCfg.HTTPBlockTimeoutSeconds),
	})
}

// newAgentWorkflowRunner builds the `agent_type=workflow` sub-workflow runner
// from the operator-facing engine config.
func newAgentWorkflowRunner(engineCfg nlpgo.EngineConfig) *agentblock.WorkflowRunner {
	return agentblock.NewWorkflowRunner(agentblock.WorkflowRunnerOptions{
		DefaultTimeout: resolveTimeoutSeconds(engineCfg.AgentWorkflowTimeoutSeconds),
	})
}

// newEvaluatorExecutor builds the evaluator-block executor from the
// operator-facing engine config.
func newEvaluatorExecutor(engineCfg nlpgo.EngineConfig) *evaluatorblock.Executor {
	return evaluatorblock.New(evaluatorblock.Options{
		DefaultTimeout: resolveTimeoutSeconds(engineCfg.EvaluatorTimeoutSeconds),
	})
}

// resolveTimeoutSeconds converts one of the operator's `_SECONDS` engine knobs
// into the wall-clock timeout the matching executor enforces.
//
// A zero or negative value returns zero, which hands the decision back to the
// executor's own constructor and its documented fallback — one default, in one
// place. Returning a negative duration instead would build an already-expired
// context and abandon every call before it started, turning a typo in a config
// file into a total outage of the feature.
func resolveTimeoutSeconds(seconds int) time.Duration {
	if seconds <= 0 {
		return 0
	}
	return time.Duration(seconds) * time.Second
}

// resolveLangWatchBaseURL returns the base URL the evaluator and
// agent-workflow blocks use to call back into the LangWatch app. The
// explicit `NLPGO_ENGINE_LANGWATCH_BASE_URL` setting wins so dev /
// docker-compose can point evaluator callbacks at
// host.docker.internal:5560 without touching the universal endpoint;
// otherwise fall back to `LANGWATCH_ENDPOINT` — the same env var
// configureNLPGoOTel reads in deps.go and the env terraform pins on
// every Lambda. Pre-fix the evaluator path required the explicit var
// only and prod set just LANGWATCH_ENDPOINT, so every evaluator
// dispatch errored with "LangWatchBaseURL is required to call the
// evaluator API" (rchaves callout 2026-04-29).
//
// `getenv` is injected so tests don't need to mutate process env.
func resolveLangWatchBaseURL(explicit string, getenv func(string) string) string {
	if explicit != "" {
		return explicit
	}
	return strings.TrimRight(getenv("LANGWATCH_ENDPOINT"), "/")
}

// resolveSandboxPython returns the interpreter a code block subprocess runs.
//
// The config hydrator prefixes every field of EngineConfig, so the name that
// reaches `cfg.Engine.SandboxPython` is `NLPGO_ENGINE_SANDBOX_PYTHON`. Both
// runtime images set the unprefixed `SANDBOX_PYTHON` next to the PYTHONPATH
// that holds the sandbox libraries, so that setting selected nothing: the
// images ran on whatever `python3` resolved to, which happens to be the same
// 3.11 the variable names. It stays true only while the image keeps a
// `python3` alias beside the interpreter, and it silently ignores an operator
// who points the documented variable at their own interpreter.
//
// Same shape and same class of miss as resolveLangWatchBaseURL above, so the
// same answer: the prefixed setting wins, the unprefixed one is honored, and
// the default applies when neither is set.
//
// `getenv` is injected so tests don't need to mutate process env.
func resolveSandboxPython(explicit string, getenv func(string) string) string {
	if explicit != "" && explicit != nlpgo.DefaultSandboxPython {
		return explicit
	}
	if fromEnv := strings.TrimSpace(getenv("SANDBOX_PYTHON")); fromEnv != "" {
		return fromEnv
	}
	return nlpgo.DefaultSandboxPython
}

// loadModelCatalog reads the model catalog the image ships with, or the
// checkout's in a development run. Without one the engine still serves, and
// every model keeps the name rule the engine applied before the catalog; the
// error says so once at boot.
func loadModelCatalog(logger *zap.Logger, dir string) litellm.OutputTokensLookup {
	if dir == "" {
		wd, err := os.Getwd()
		found := false
		if err == nil {
			dir, found = modelcatalog.FindDir(wd)
		}
		if !found {
			logger.Error("nlpgo_model_catalog_missing", zap.String("env", "LANGWATCH_MODEL_CATALOG_DIR"))
			return nil
		}
	}
	catalog, err := modelcatalog.Load(dir)
	if err != nil {
		logger.Error("nlpgo_model_catalog_unreadable", zap.String("dir", dir), zap.Error(err))
		return nil
	}
	logger.Info("nlpgo_model_catalog_loaded", zap.String("dir", dir))
	return catalog
}

// splitCSV splits "a,b,c" into ["a","b","c"], trimming whitespace and
// dropping empty entries.
func splitCSV(s string) []string {
	if s == "" {
		return nil
	}
	var out []string
	start := 0
	for i := 0; i <= len(s); i++ {
		if i == len(s) || s[i] == ',' {
			tok := s[start:i]
			for len(tok) > 0 && (tok[0] == ' ' || tok[0] == '\t') {
				tok = tok[1:]
			}
			for len(tok) > 0 && (tok[len(tok)-1] == ' ' || tok[len(tok)-1] == '\t') {
				tok = tok[:len(tok)-1]
			}
			if tok != "" {
				out = append(out, tok)
			}
			start = i + 1
		}
	}
	return out
}

// playgroundDispatcherShim adapts *dispatcher.Dispatcher (which works in
// terms of dispatcher.Request/Response) to httpapi.DispatcherShim (which
// works in terms of the playground-handler-internal struct shapes). The
// shim is mechanical: a field-by-field copy. We keep it in cmd/ so the
// httpapi package doesn't take a dependency on the dispatcher package.
type playgroundDispatcherShim struct {
	disp *dispatcher.Dispatcher
}

func (s playgroundDispatcherShim) Dispatch(ctx context.Context, req httpapi.DispatchRequest) (*httpapi.DispatchResponse, error) {
	resp, err := s.disp.Dispatch(ctx, dispatcher.Request{
		Type:       req.Type,
		Model:      req.Model,
		Body:       req.Body,
		Credential: req.Credential,
	})
	if err != nil {
		return nil, err
	}
	hdr := http.Header{}
	for k, v := range resp.Headers {
		hdr.Set(k, v)
	}
	return &httpapi.DispatchResponse{
		StatusCode: resp.StatusCode,
		Body:       resp.Body,
		Headers:    hdr,
	}, nil
}

func (s playgroundDispatcherShim) DispatchStream(ctx context.Context, req httpapi.DispatchRequest) (httpapi.DispatchStream, error) {
	iter, err := s.disp.DispatchStream(ctx, dispatcher.Request{
		Type:       req.Type,
		Model:      req.Model,
		Body:       req.Body,
		Credential: req.Credential,
	})
	if err != nil {
		return nil, err
	}
	return iter, nil
}

// Passthrough plumbs an /v1beta/*-style raw-forward request through the
// dispatcher's typed Passthrough API. The httpapi package keeps its
// PassthroughDispatchRequest free of the dispatcher.PassthroughRequest
// shape so it doesn't take a transitive aigateway import; this shim
// does the field-by-field copy.
func (s playgroundDispatcherShim) Passthrough(ctx context.Context, req httpapi.PassthroughDispatchRequest) (*httpapi.DispatchResponse, error) {
	resp, err := s.disp.Passthrough(ctx, dispatcher.PassthroughRequest{
		Request: dispatcher.Request{
			Type:       req.Type,
			Model:      req.Model,
			Body:       req.Body,
			Credential: req.Credential,
		},
		HTTP: domain.PassthroughRequest{
			Method:   req.HTTPMethod,
			Path:     req.HTTPPath,
			RawQuery: req.HTTPRawQuery,
			Headers:  req.HTTPHeaders,
			Stream:   req.Stream,
		},
	})
	if err != nil {
		return nil, err
	}
	hdr := http.Header{}
	for k, v := range resp.Headers {
		hdr.Set(k, v)
	}
	return &httpapi.DispatchResponse{
		StatusCode: resp.StatusCode,
		Body:       resp.Body,
		Headers:    hdr,
	}, nil
}

func (s playgroundDispatcherShim) PassthroughStream(ctx context.Context, req httpapi.PassthroughDispatchRequest) (httpapi.DispatchStream, error) {
	iter, err := s.disp.PassthroughStream(ctx, dispatcher.PassthroughRequest{
		Request: dispatcher.Request{
			Type:       req.Type,
			Model:      req.Model,
			Body:       req.Body,
			Credential: req.Credential,
		},
		HTTP: domain.PassthroughRequest{
			Method:   req.HTTPMethod,
			Path:     req.HTTPPath,
			RawQuery: req.HTTPRawQuery,
			Headers:  req.HTTPHeaders,
			Stream:   req.Stream,
		},
	})
	if err != nil {
		return nil, err
	}
	return iter, nil
}
