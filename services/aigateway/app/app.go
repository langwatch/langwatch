// Package app is the application layer for the AI Gateway service.
// It orchestrates domain logic via consumer-defined interfaces (ports.go).
package app

import (
	"context"
	"regexp"
	"sort"
	"strings"

	"go.uber.org/zap"

	"github.com/langwatch/langwatch/services/aigateway/app/pipeline"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// App is the application orchestrator. All dependencies are interfaces
// defined in ports.go, making the app trivially testable.
type App struct {
	auth       AuthResolver
	providers  ProviderRouter
	budget     BudgetChecker
	guardrails GuardrailEvaluator
	ratelimit  RateLimiter
	policy     PolicyMatcher
	cache      CacheEvaluator
	models     ModelResolver
	traces     AITraceEmitter
	spend      pipeline.SpendEmitter
	realtime   RealtimeSessionRegistry
	voice      VoiceSupervisor
	hosted     HostedServices

	modelsOrgLimiter RateLimiter
	modelsOrgLimits  domain.RateLimits
	metrics          MetricsRecorder
	breaker          CircuitBreaker
	holdLimits       pipeline.HoldLimits
	logger           *zap.Logger

	pipeline pipeline.Pipeline
}

// Option configures the App.
type Option func(*App)

func WithAuth(a AuthResolver) Option             { return func(app *App) { app.auth = a } }
func WithProviders(p ProviderRouter) Option      { return func(app *App) { app.providers = p } }
func WithBudget(b BudgetChecker) Option          { return func(app *App) { app.budget = b } }
func WithGuardrails(g GuardrailEvaluator) Option { return func(app *App) { app.guardrails = g } }
func WithRateLimiter(r RateLimiter) Option       { return func(app *App) { app.ratelimit = r } }
func WithPolicy(p PolicyMatcher) Option          { return func(app *App) { app.policy = p } }
func WithCache(c CacheEvaluator) Option          { return func(app *App) { app.cache = c } }
func WithModels(m ModelResolver) Option          { return func(app *App) { app.models = m } }
func WithTraces(t AITraceEmitter) Option         { return func(app *App) { app.traces = t } }

// WithHoldLimits bounds the streamed answers held for a guardrail; zero values
// take the defaults.
func WithHoldLimits(l pipeline.HoldLimits) Option { return func(app *App) { app.holdLimits = l } }

// WithSpend wires the spend emitter that records billing lifecycle events.
func WithSpend(e pipeline.SpendEmitter) Option { return func(app *App) { app.spend = e } }

// WithRealtimeSessions wires the control plane's open-voice-session record.
// Without it the realtime mint endpoints refuse rather than mint: a session
// nobody recorded is unbillable voice.
func WithRealtimeSessions(r RealtimeSessionRegistry) Option {
	return func(app *App) { app.realtime = r }
}

// WithVoiceSupervisor wires the supervisor of brokered voice calls. Without
// it the broker routes refuse: a call no socket watches cannot be metered.
func WithVoiceSupervisor(v VoiceSupervisor) Option {
	return func(app *App) { app.voice = v }
}
func WithMetrics(m MetricsRecorder) Option       { return func(app *App) { app.metrics = m } }
func WithCircuitBreaker(b CircuitBreaker) Option { return func(app *App) { app.breaker = b } }
func WithLogger(l *zap.Logger) Option            { return func(app *App) { app.logger = l } }

// New creates an App with the given options and builds the dispatch pipeline.
func New(opts ...Option) *App {
	app := &App{}
	for _, opt := range opts {
		opt(app)
	}
	if app.logger == nil {
		app.logger, _ = zap.NewProduction()
	}
	if app.metrics == nil {
		app.metrics = discardMetrics{}
	}

	app.pipeline = pipeline.Build(
		app.buildInterceptors(),
		app.coreDispatch,
		app.coreDispatchStream,
	)

	return app
}

func (a *App) buildInterceptors() []pipeline.Interceptor {
	var chain []pipeline.Interceptor
	// Spend is OUTERMOST so every request that reaches the pipeline admits
	// a spend record, including ones the chain itself rejects further down.
	if a.spend != nil {
		chain = append(chain, pipeline.Spend(a.spend))
	}
	if a.ratelimit != nil {
		chain = append(chain, pipeline.RateLimit(a.ratelimit.Allow))
	}
	if a.policy != nil {
		// Model rules are enforced from the model resolver, on the resolved
		// id, so without a resolver there is nothing to enforce them against.
		// A bundle carrying one is refused rather than served: an unenforced
		// deny rule is the one failure mode that looks exactly like a working
		// one, and this build cannot honor what the bundle asks for.
		chain = append(chain, pipeline.Policy(a.policy.Check, a.models != nil))
	}
	if a.models != nil {
		var checkModel pipeline.CheckModelFunc
		if a.policy != nil {
			checkModel = a.policy.CheckModel
		}
		chain = append(chain,
			pipeline.ModelResolve(a.models.Resolve, checkModel),
			pipeline.PreOnly("langwatch_models_retry", refuseForwardedLangWatchRetry),
		)
	}
	if a.cache != nil {
		chain = append(chain, pipeline.Cache(a.evaluateCache))
	}
	if a.budget != nil {
		chain = append(chain, pipeline.Budget(a.budget.Precheck, a.logger))
	}
	if a.guardrails != nil {
		chain = append(chain, pipeline.Guardrail(
			pipeline.GuardrailFuncs{
				Pre:   a.guardrails.EvaluatePre,
				Post:  a.guardrails.EvaluatePost,
				Chunk: a.guardrails.EvaluateChunk,
			},
			pipeline.NewAnswerHold(a.holdLimits, a.metrics, a.logger),
			a.logger,
		))
	}
	if a.traces != nil {
		chain = append(chain, pipeline.Trace(a.traces.BeginSpan, a.traces.EndSpan))
	}
	return chain
}

// evaluateCache runs cache-rule evaluation and counts the rules that
// fire. A non-nil decision is always applied by the interceptor, so a
// decision here is a rule hit.
func (a *App) evaluateCache(ctx context.Context, rules []domain.CacheRule, eval domain.CacheEvalContext) *domain.CacheDecision {
	decision := a.cache.Evaluate(ctx, rules, eval)
	if decision != nil {
		a.metrics.RecordCacheRuleHit(decision.RuleID, string(decision.Action))
	}
	return decision
}

// Auth returns the auth resolver (for use by transport middleware).
func (a *App) Auth() AuthResolver { return a.auth }

// discardMetrics is the default recorder, so the app never has to
// nil-check the port. Tests and partial wirings get it for free.
type discardMetrics struct{}

func (discardMetrics) RecordProviderAttempt(_, _, _, _ string, _ float64) {}
func (discardMetrics) RecordFallback(_, _ string)                         {}
func (discardMetrics) SetCircuitState(_ string, _ int)                    {}
func (discardMetrics) RecordCacheOutcome(_ domain.Usage)                  {}
func (discardMetrics) RecordCacheRuleHit(_, _ string)                     {}
func (discardMetrics) RecordBudgetBlock(_ string)                         {}
func (discardMetrics) RecordRealtimeMint(_, _ string)                     {}
func (discardMetrics) RecordRealtimeSessionLimitBlock()                   {}
func (discardMetrics) RecordRealtimeRegistryError(_ string)               {}
func (discardMetrics) RecordGuardrailHold(_ string, _ float64)            {}
func (discardMetrics) RecordGuardrailHoldLimit(_ string)                  {}
func (discardMetrics) SetGuardrailHeldBytes(_ int64)                      {}
func (discardMetrics) SetRequestLabels(_ context.Context, _, _ string)    {}
func (discardMetrics) ModelLabel(_ domain.BundleConfig, model string) string {
	return model
}

func (discardMetrics) WrapStream(iter domain.StreamIterator, _, _ string) domain.StreamIterator {
	return iter
}

// ListModels returns models available to the bundle's virtual key:
// alias names, plus either the configured allowlist (authoritative when
// set, anything outside it is blocked at dispatch, so upstream endpoints
// are not queried) or models discovered from the credential chain's
// catalogs. Models matching a deny policy rule are filtered out.
//
// The second return reports discovery gaps: providers that dispatch can
// route to but that contributed nothing to the list (catalog probe
// failed, or the provider's models cannot be enumerated). Empty whenever discovery did
// not run — a literal allowlist is authoritative, so there is no gap to
// report.
func (a *App) ListModels(ctx context.Context, bundle *domain.Bundle) ([]domain.Model, []domain.ModelDiscoveryGap, error) {
	if bundle.LangWatchModelsOnly {
		return hostedModelList(bundle.Config.HostedModels), nil, nil
	}
	cfg := bundle.Config
	var models []domain.Model
	var gaps []domain.ModelDiscoveryGap
	seen := make(map[string]bool)

	// Built once: the predicate reports an unreadable pattern when it is
	// compiled, and an operator wants that said once per listing, not once
	// per pass over the models.
	allowedByPolicy := modelPolicyFilter(cfg.PolicyRules, a.logger)
	reachable := reachableProviders(bundle)

	// Every name is judged on the model a request for it would reach, never
	// on the name itself, because that is the only thing dispatch judges. An
	// alias name is not a model at all, and a name is displayed under whatever
	// spelling its source uses, so judging the displayed string asked a
	// different question of every source and answered it differently.
	//
	// listed is the name a client sends; target is what it resolves to.
	add := func(listed string, target domain.Model) {
		if listed == "" || seen[listed] {
			return
		}
		if !cfg.AllowsResolvedModel(target.ProviderID, target.ID) {
			return
		}
		if !allowedByPolicy(target) {
			return
		}
		if !reachable(target.ProviderID) {
			return
		}
		seen[listed] = true
		models = append(models, domain.Model{
			ID:         listed,
			Name:       listed,
			ProviderID: target.ProviderID,
			Handle:     target.Handle,
		})
	}

	// A routing handle is read against the key's own credential chain, which
	// travels on either side of the bundle depending on the caller.
	spellingCfg := cfg
	if len(spellingCfg.Credentials) == 0 {
		spellingCfg.Credentials = bundle.Credentials
	}

	for name, alias := range cfg.ModelAliases {
		target, routable := aliasTarget(spellingCfg, alias)
		if !routable {
			continue
		}
		add(name, target)
	}

	if len(cfg.AllowedModels) > 0 {
		// AllowedModels is a bare ID list with no provider association of
		// its own (unlike aliases and discovered models). Only attribute a
		// provider when the bundle's credential chain is unambiguous —
		// guessing among multiple candidate providers would be more
		// misleading than reporting none.
		providerID := soleCredentialProviderID(bundle.Credentials)
		handle := soleCredentialHandle(bundle.Credentials)
		hasWildcards := false
		for _, id := range cfg.AllowedModels {
			// A wildcard entry ("claude-haiku-*") is a pattern, not a
			// model a client can request: listing it verbatim puts a
			// literal "claude-haiku-*" in the model picker, which
			// dispatch then forwards upstream as a model name that no
			// provider has. Concrete IDs behind the pattern come from
			// discovery instead.
			if domain.ModelPatternIsWildcard(id) {
				hasWildcards = true
				continue
			}
			// A qualified entry names its own provider, and outranks the
			// chain-wide guess, which is only there because a bare entry
			// names no provider at all.
			qualified, model, ok := domain.SplitModelSpelling(id)
			if ok && (handle == "" || reachable(qualified)) {
				add(id, domain.Model{ID: model, ProviderID: qualified})
				continue
			}
			// On a key whose one credential has a handle, a slash its family
			// cannot reach is part of that provider's own model id, as on
			// OpenRouter, so the entry is offered under the handle dispatch reads.
			if handle != "" && strings.Contains(id, "/") {
				add(handle+"/"+id, domain.Model{ID: id, ProviderID: providerID, Handle: handle})
				continue
			}
			add(id, domain.Model{ID: id, ProviderID: providerID})
		}
		if hasWildcards {
			discoveredGaps, err := a.addDiscovered(ctx, bundle, add)
			if err != nil {
				return nil, nil, err
			}
			gaps = discoveredGaps
		}
	} else {
		discoveredGaps, err := a.addDiscovered(ctx, bundle, add)
		if err != nil {
			return nil, nil, err
		}
		gaps = discoveredGaps
	}

	// A virtual key with LangWatch models on is served them beside its own (ADR-270).
	for _, hosted := range hostedModelList(cfg.HostedModels) {
		if !seen[hosted.ID] {
			seen[hosted.ID] = true
			models = append(models, hosted)
		}
	}
	sort.Slice(models, func(i, j int) bool { return models[i].ID < models[j].ID })
	return models, gaps, nil
}

// addDiscovered asks the credential chain's catalogs for their models and
// feeds the ones the VK may actually request into add, passing the
// chain's discovery gaps through. Discovery answers with whatever the
// endpoint serves, so the allowlist is applied here too: dispatch rejects
// anything outside it, and listing a model the VK cannot call is worse
// than omitting it.
func (a *App) addDiscovered(ctx context.Context, bundle *domain.Bundle, add func(string, domain.Model)) ([]domain.ModelDiscoveryGap, error) {
	if a.providers == nil {
		return nil, nil
	}
	discovered, gaps, err := a.providers.ListModels(ctx, translatedRouteCredentials(bundle.Credentials))
	if err != nil {
		return nil, err
	}
	for _, m := range discovered {
		// A discovered model is its own target: the catalog reports the id
		// the provider serves it under. What a client sends is that id
		// qualified by the instance's routing handle when it has one, so
		// the listed name reaches the instance that reported the model.
		add(m.ListingSpelling(), m)
	}
	return gaps, nil
}

// reachableProviders reports, for one credential chain, whether a name
// pointing at a given provider can be served at all.
//
// The listing owes this the same way it owes the allowlist and the policy
// rules: dispatch refuses a name whose provider the key holds no credential
// for, so offering it advertises a model every request for it will be
// refused. An unattributed name has no provider to judge and stays.
//
// A chain with no credentials narrows nothing. Nothing dispatches for such a
// key at all, so singling out its provider-qualified names would not make the
// list truer, only empty, and a key still being wired up keeps a model list
// that shows what it is configured to reach.
// aliasTarget reads an alias target the way dispatch reads it, and reports
// whether a request for the alias could be served at all.
//
// The config wire leaves a target whole when its first segment is not a
// provider family, because only the key's own config tells a routing handle
// from a model id that contains a slash. Dispatch has that config and splits
// the target; listing has it too, so it splits here rather than judging the
// raw string. Judging "eu/gpt-5-mini" whole asked models_allowed, the policy
// rules and reachability about a model no provider serves, so the endpoint
// listed aliases dispatch refuses and dropped aliases dispatch serves.
//
// A handle names ONE row. When that row is one the key cannot dispatch to,
// the alias reaches nothing, so it is left out entirely rather than borrowed
// against another row of the same family.
func aliasTarget(cfg domain.BundleConfig, alias domain.ModelAlias) (domain.Model, bool) {
	if alias.ProviderID != "" {
		return domain.Model{ID: alias.Model, ProviderID: alias.ProviderID}, true
	}

	resolved := cfg.ReadSpelling(alias.Model)
	if resolved.CredentialID == "" {
		return domain.Model{ID: resolved.ModelID, ProviderID: resolved.ProviderID}, true
	}

	for _, cred := range cfg.Credentials {
		if cred.ID == resolved.CredentialID {
			return domain.Model{
				ID:         resolved.ModelID,
				ProviderID: resolved.ProviderID,
				Handle:     cred.Handle,
			}, true
		}
	}
	return domain.Model{}, false
}

func reachableProviders(bundle *domain.Bundle) func(domain.ProviderID) bool {
	creds := bundle.Credentials
	if len(creds) == 0 {
		return func(domain.ProviderID) bool { return true }
	}
	held := make(map[domain.ProviderID]bool, len(creds))
	for _, cred := range creds {
		// providers_allowed narrows the chain at dispatch too, so a
		// credential it excludes serves nothing and makes no name reachable.
		if !bundle.Config.AllowsProvider(cred.ID) {
			continue
		}
		held[cred.ProviderID] = true
	}
	return func(providerID domain.ProviderID) bool {
		return providerID == "" || held[providerID]
	}
}

// soleCredentialHandle returns the routing handle of the one credential a key
// holds, and "" when it holds none, several, or one without a handle.
func soleCredentialHandle(creds []domain.Credential) string {
	if len(creds) != 1 {
		return ""
	}
	return creds[0].Handle
}

// soleCredentialProviderID returns the provider a bare model name would be
// dispatched to when every credential that serves bare names shares one, and
// "" when there is none or they span more than one provider (nothing to
// unambiguously attribute to). The LangWatch-managed models slot never serves
// a bare name, so it never claims one here either.
func soleCredentialProviderID(creds []domain.Credential) domain.ProviderID {
	var providerID domain.ProviderID
	for _, cred := range creds {
		if !cred.ServesBareModels() || domain.IsSurfaceOnlyProvider(cred.ProviderID) {
			continue
		}
		if providerID == "" {
			providerID = cred.ProviderID
			continue
		}
		if cred.ProviderID != providerID {
			return ""
		}
	}
	return providerID
}

// Mirrors dispatch-time model policy: models matching
// a deny rule are dropped, and when any allow rule targets models, only
// models matching one survive (the policy matcher rejects the rest with
// "is not in allowlist"). Invalid patterns are skipped (not failed
// closed, unlike dispatch-time Matcher.Check): the list is discovery, not
// enforcement — dispatch-time evaluation remains the authority and would
// still reject a request against a listed model if its pattern is bad.
// The skip is logged so a typo'd rule doesn't silently fail to hide a
// model from the list without a trace anywhere.
// modelPolicyFilter builds the "may this model be listed" predicate. It is
// applied to the model a name resolves to, exactly once, which is the same
// thing CheckModel judges at dispatch.
func modelPolicyFilter(rules []domain.PolicyRule, logger *zap.Logger) func(domain.Model) bool {
	deny, allow := compileModelRules(rules, logger)
	if len(deny) == 0 && len(allow) == 0 {
		return func(domain.Model) bool { return true }
	}
	return func(m domain.Model) bool {
		// Every spelling of the model, the same set CheckModel judges at
		// dispatch, so a rule written "openai/gpt-4.*" hides the same
		// models it refuses.
		spellings := domain.ModelSpellings(m.ProviderID, m.ID)
		if matchesAnyPattern(deny, spellings) {
			return false
		}
		return len(allow) == 0 || matchesAnyPattern(allow, spellings)
	}
}

// compileModelRules compiles the model rules, skipping any pattern that will
// not compile. Skipped rather than failed closed, unlike dispatch: the list is
// discovery, and dispatch stays the authority that would refuse a request
// against a listed model whose rule is broken. The skip is logged so a typo
// does not silently stop hiding a model with no trace anywhere.
func compileModelRules(
	rules []domain.PolicyRule,
	logger *zap.Logger,
) (deny, allow []*regexp.Regexp) {
	for _, r := range rules {
		if r.Target != domain.PolicyTargetModel {
			continue
		}
		re, err := regexp.Compile(r.Pattern)
		if err != nil {
			if logger != nil {
				logger.Warn("model policy rule has invalid pattern, skipping for listing",
					zap.String("pattern", r.Pattern), zap.Error(err))
			}
			continue
		}
		switch r.Type {
		case domain.PolicyDeny:
			deny = append(deny, re)
		case domain.PolicyAllow:
			allow = append(allow, re)
		}
	}
	return deny, allow
}

func matchesAnyPattern(patterns []*regexp.Regexp, candidates []string) bool {
	for _, re := range patterns {
		for _, candidate := range candidates {
			if re.MatchString(candidate) {
				return true
			}
		}
	}
	return false
}
