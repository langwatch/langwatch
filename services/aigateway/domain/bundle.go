package domain

import (
	"slices"
	"sort"
	"strings"
	"time"
)

// Bundle is the resolved virtual-key configuration used for the request lifecycle.
type Bundle struct {
	VirtualKeyID   string
	ProjectID      string
	TeamID         string
	OrganizationID string

	// Credentials is the ordered fallback chain of provider credentials.
	Credentials []Credential

	// Config holds the VK's policy configuration.
	Config BundleConfig

	// ExpiresAt is when this bundle's JWT expires (for cache refresh).
	ExpiresAt time.Time

	// ConnectServices lists the hosted services the license behind this bundle
	// is entitled to, from the resolve-key answer's connect_services claim.
	//
	// Non-nil ONLY when the presented credential was a license token, which is
	// what tells a connected install's traffic apart from an ordinary virtual
	// key's: a license entitled to nothing decodes to an empty non-nil slice,
	// a virtual key leaves the claim absent and the field nil. An entitlement
	// check therefore asks "is this non-nil" first and never refuses a key the
	// registry knows nothing about.
	ConnectServices []string

	// VirtualKeyExpiresAt is the terminal validity instant of the KEY itself,
	// from the vk_expires_at claim. Unlike ExpiresAt, which is a refresh
	// boundary a grace window may be built on, nothing extends this one: past
	// it the key is finished and the request is refused. The zero value means
	// the key has no expiration date and never runs out.
	VirtualKeyExpiresAt time.Time

	// SecretValidUntil is the end of the rotation grace when the presented
	// credential is a rotated key's previous secret, from the
	// secret_valid_until claim; zero otherwise. Only a new token sets it: a
	// config refresh describes the key, not the secret, and leaves it as is.
	SecretValidUntil time.Time

	// LangWatchModelsOnly marks a bundle resolved from a LangWatch key, from
	// the langwatch_models_only claim: it reaches LangWatch's own models only.
	LangWatchModelsOnly bool
}

// ServesUntil is the instant this bundle stops being servable from cache: the
// earlier of the key's own expiration date and the presented secret's grace
// end. The zero value means neither applies.
func (b *Bundle) ServesUntil() time.Time {
	until := b.VirtualKeyExpiresAt
	if !b.SecretValidUntil.IsZero() && (until.IsZero() || b.SecretValidUntil.Before(until)) {
		until = b.SecretValidUntil
	}
	return until
}

// KeyExpired reports whether the virtual key's own expiration date has passed
// at instant now. A bundle carrying no date never expires.
//
// The date itself counts as expired, which is why this asks "not before"
// rather than "after": the control plane refuses the key when expiresAt is at
// or below the current time, and a cache that served the exact boundary
// instant would answer a request the control plane rejects.
func (b *Bundle) KeyExpired(now time.Time) bool {
	return !b.VirtualKeyExpiresAt.IsZero() && !now.Before(b.VirtualKeyExpiresAt)
}

// SecretEnded reports whether the presented secret's rotation grace has ended
// at instant now. The key itself may still serve its current secret, so an
// ended secret is an unknown credential, not an expired key.
func (b *Bundle) SecretEnded(now time.Time) bool {
	return !b.SecretValidUntil.IsZero() && !now.Before(b.SecretValidUntil)
}

// ConnectServiceManagedModels is the entitlement a license needs before its
// traffic may reach the platform's own models. Spelled the way the license
// registry, the install's opt-in and the hosted routes all spell it.
const ConnectServiceManagedModels = "managed_models"

// LicenseCredential reports whether this bundle was resolved from a license
// token rather than from a virtual key.
func (b *Bundle) LicenseCredential() bool {
	return b.ConnectServices != nil
}

// EntitledToConnectService reports whether the license behind this bundle
// includes one hosted service. A bundle that is not a license credential is
// entitled to nothing: the caller asks LicenseCredential first.
func (b *Bundle) EntitledToConnectService(service string) bool {
	return slices.Contains(b.ConnectServices, service)
}

// BundleConfig holds the policy knobs configured per virtual key.
type BundleConfig struct {
	// Credentials is the ordered fallback chain of provider credentials.
	// Populated from the config endpoint so they travel with policy config.
	Credentials []Credential

	// PrivateEndpoints are the private endpoint bindings of the key's
	// organization (ADR-203), from the config endpoint's private_endpoints.
	// Decode also stamps them onto every credential above, which is how they
	// reach the provider router on each request. Empty keeps today's rules.
	PrivateEndpoints []PrivateEndpoint

	// ModelAliases maps friendly names to canonical provider/model pairs.
	ModelAliases map[string]ModelAlias

	// AllowedModels is the allowlist. Empty = all allowed.
	AllowedModels []string

	// Fallback configures retry behavior.
	Fallback FallbackConfig

	// RateLimits configures per-VK rate limiting.
	RateLimits RateLimits

	// Budget configures spending controls.
	Budget BudgetConfig

	// Guardrails configures per-direction guardrail evaluation.
	Guardrails GuardrailsConfig

	// PolicyRules lists regex deny/allow rules.
	PolicyRules []PolicyRule

	// CacheRules lists priority-ordered cache control rules.
	CacheRules []CacheRule

	// A2ATargets lists the agents this key may reach through /a2a/{target},
	// project-scoped entries already preferred over org-wide ones of the same name.
	A2ATargets []A2ATarget

	// TraceProjectID is the project customer traces are EXPORTED to. It is NOT
	// necessarily the VK's own project: the control plane stores a destination on
	// the key when it is created, and a key shared across a team or organization
	// is given the organization's internal_governance project, so this can name a
	// different project on a different team than Bundle.ProjectID.
	//
	// It is materialized in the SAME config payload as ProjectOTLPToken, so the
	// two always describe one project. Pair the token with THIS field and never
	// with Bundle.ProjectID: that one is carried on the auth JWT, refreshed on a
	// different clock, and a skew between the two clocks exports one project's
	// prompts and completions under another project's ingest token.
	TraceProjectID string

	// ProjectOTLPToken is the auth token for AI trace export into TraceProjectID.
	ProjectOTLPToken string

	// MirrorTier is the ADR-061 mirror fidelity resolved for this VK's
	// organization ("content" | "structural" | "skip" | ""). Non-skip only for
	// Langy virtual keys — the control-plane materialiser leaves it empty for
	// ordinary customer VKs, so their gen_ai spans are never mirrored. When
	// non-skip, the customer trace bridge emits a SECOND gen_ai span into the
	// mirror project at the tier's fidelity (see pkg/customertracebridge).
	MirrorTier string

	// TraceContent is the key's trace content setting ("content" |
	// "structural" | ""), materialized from its config by the control plane.
	// Structural leaves the message bodies off its spans; empty reads as content.
	TraceContent string

	// VKDisplayPrefix is the VK's public display prefix (e.g. "vk-lw-…").
	// Carried so rule matchers can target VKs by prefix without leaking the
	// secret. Sourced from the control-plane config payload.
	VKDisplayPrefix string

	// VKTags carries the VK's operator-assigned tags (config.metadata.tags
	// on the control plane). Consumed by cache rule matchers (vk_tags) and
	// stamped on customer spans as langwatch.labels so the Trace Explorer
	// can filter gateway traffic by tag.
	VKTags []string

	// ProvidersAllowed is the key's explicit provider allowlist, as
	// ModelProvider row ids (the same ids Credentials carry). Empty means
	// every provider in the bundle: that is what the control plane sends for
	// "All providers" keys, whose bundles already contain only eligible
	// providers. A non-empty list is enforced at dispatch too, so a stale or
	// hand-crafted credential chain cannot reach a provider the key was
	// narrowed away from. Contract §4.2 providers_allowed.
	ProvidersAllowed []string

	// RoutingMode is how the key behaves when its provider fails: no
	// failover, walk every eligible provider, or follow a routing policy.
	// Enforcement rides Fallback.MaxAttempts (pinned to 1 for
	// RoutingModeNone by the control plane AND at wire decode, so a drifted
	// control plane cannot silently re-arm fallback on a no-fallback key).
	RoutingMode string

	// RoutingExcludedProviders and AccessExcludedProviders are ModelProvider
	// rows a request could resolve to but that are absent from Credentials,
	// split by WHY, so a request-time block can name the reason instead of
	// failing opaque (contract §4.2). Routing: reachable from the key's scope
	// and inside its provider access, but dropped by the routing policy.
	// Access: reachable from scope but outside providers_allowed. A provider in
	// neither list with no credential is not reachable from the key's scope.
	RoutingExcludedProviders []ExcludedModelProvider
	AccessExcludedProviders  []ExcludedModelProvider

	// RoutingPolicyName is the display name of the key's routing policy, used
	// only to name the routing-exclusion reason. Empty when the key is not on a
	// routing policy.
	RoutingPolicyName string

	// HostedModels lists the LangWatch models a LangWatch key may call, from
	// the config payload's hosted_models.
	HostedModels []HostedModel
}

// ExcludedModelProvider is a ModelProvider row the control plane dropped from a
// key's dispatch chain, paired with its provider kind. The kind is carried, not
// just the row id, because a request resolves to a provider KIND and an
// excluded row is absent from Credentials, so its kind is not otherwise
// knowable at the gateway.
type ExcludedModelProvider struct {
	// ID is the ModelProvider row id, in the same id space as Credentials and
	// ProvidersAllowed.
	ID string
	// ProviderID is the provider kind (openai, anthropic, ...), the axis a
	// resolved request is matched on.
	ProviderID ProviderID
	// Handle is the row's routing handle, carried so a request that names the
	// handle of a dropped row is told WHY it was dropped rather than being
	// told the handle means nothing. Empty when the row has no handle.
	Handle string
}

// CredentialByHandle finds the dispatchable credential a routing handle names.
// The handle is compared lowercased, the form the control plane stores.
func (c BundleConfig) CredentialByHandle(handle string) (Credential, bool) {
	if handle == "" {
		return Credential{}, false
	}
	for _, cred := range c.Credentials {
		if cred.Handle != "" && strings.EqualFold(cred.Handle, handle) {
			return cred, true
		}
	}
	return Credential{}, false
}

// ExcludedByHandle finds a NON-dispatchable provider row a routing handle
// names. A handle the key's routing policy or provider access dropped is still
// a real name the operator chose, so recognizing it here is what lets the
// refusal say which setting removed the provider instead of reporting the
// handle as an unknown prefix.
func (c BundleConfig) ExcludedByHandle(handle string) (ExcludedModelProvider, bool) {
	if handle == "" {
		return ExcludedModelProvider{}, false
	}
	for _, group := range [][]ExcludedModelProvider{c.RoutingExcludedProviders, c.AccessExcludedProviders} {
		for _, row := range group {
			if row.Handle != "" && strings.EqualFold(row.Handle, handle) {
				return row, true
			}
		}
	}
	return ExcludedModelProvider{}, false
}

// ReadSpelling turns a model string into the provider it names and the model
// id that reaches the provider.
//
// The first segment is a qualifier only when it names something real: a
// routing handle on one of the key's provider rows, or a provider family the
// gateway knows. Everything else is a model id in full, slashes and all,
// because self-hosted servers and proxies serve models whose own ids contain
// one ("stealth/ox-alpha", "meta-llama/Llama-3-70B").
//
// A handle belonging to a row the key's routing policy or provider access
// dropped is recognized too, and returns that row's id. Credential selection
// then finds no dispatchable credential for it and reports which setting
// removed the provider, which is a far better answer than treating the
// operator's own handle as an unknown prefix.
//
// It hangs off the config because only the key's own config can tell a handle
// from a model id that happens to contain a slash. Dispatch and the model
// listing both read spellings, and a second copy of this rule would let the
// list offer a name dispatch refuses.
func (c BundleConfig) ReadSpelling(spelling string) ResolvedModel {
	qualifier, remainder, found := strings.Cut(spelling, "/")
	if !found || qualifier == "" || remainder == "" {
		return ResolvedModel{ModelID: spelling, Source: ModelSourceImplicit}
	}

	if cred, ok := c.CredentialByHandle(qualifier); ok {
		return ResolvedModel{
			ModelID:      remainder,
			ProviderID:   cred.ProviderID,
			CredentialID: cred.ID,
			Source:       ModelSourceExplicit,
		}
	}
	if excluded, ok := c.ExcludedByHandle(qualifier); ok {
		return ResolvedModel{
			ModelID:      remainder,
			ProviderID:   excluded.ProviderID,
			CredentialID: excluded.ID,
			Source:       ModelSourceExplicit,
		}
	}
	if KnownProviderFamily(qualifier) {
		return ResolvedModel{
			ModelID:    remainder,
			ProviderID: NormalizeProviderID(strings.ToLower(qualifier)),
			Source:     ModelSourceExplicit,
		}
	}

	return ResolvedModel{ModelID: spelling, Source: ModelSourceImplicit}
}

// ReadName reads the model a request names: the target of the key's alias
// when the name is one, else the spelling itself. The resolver and the routes
// that pick a lane before it read names this way, so an alias and its target
// are never told apart.
func (c BundleConfig) ReadName(name string) ResolvedModel {
	alias, ok := c.ModelAliases[name]
	if !ok {
		return c.ReadSpelling(name)
	}
	resolved := ResolvedModel{ModelID: alias.Model, ProviderID: alias.ProviderID}
	if alias.ProviderID == "" {
		resolved = c.ReadSpelling(alias.Model)
	}
	resolved.Source = ModelSourceAlias
	return resolved
}

// RoutingHandles lists the handles of the key's dispatchable credentials,
// sorted so an error message reads the same twice. Handles of excluded rows
// are deliberately absent: a refusal must not offer a row the key cannot use.
func (c BundleConfig) RoutingHandles() []string {
	seen := make(map[string]bool)
	var out []string
	add := func(handle string) {
		if handle == "" || seen[handle] {
			return
		}
		seen[handle] = true
		out = append(out, handle)
	}
	for _, cred := range c.Credentials {
		add(cred.Handle)
	}
	sort.Strings(out)
	return out
}

// BlockedRowReason reports why one specific ModelProvider row is absent from
// the dispatch chain. Distinct from BlockedProviderReason, which answers for a
// provider KIND: a routing handle names one row, and a key holding two
// Anthropic rows must not borrow the surviving row's answer for the dropped
// one.
func (c BundleConfig) BlockedRowReason(id string) ProviderBlockReason {
	if id == "" {
		return ProviderBlockNone
	}
	for _, e := range c.RoutingExcludedProviders {
		if e.ID == id {
			return ProviderBlockRouting
		}
	}
	for _, e := range c.AccessExcludedProviders {
		if e.ID == id {
			return ProviderBlockAccess
		}
	}
	return ProviderBlockNone
}

// ProviderBlockReason names why a provider a request resolved to is not in the
// dispatch chain, so a block can say which of the key's own settings removed it.
type ProviderBlockReason int

const (
	// ProviderBlockNone means nothing the control plane reported excludes this
	// provider kind; the chain simply carries no credential for it (the
	// provider is not reachable from the key's scope).
	ProviderBlockNone ProviderBlockReason = iota
	// ProviderBlockRouting means the key's routing policy dropped this provider.
	ProviderBlockRouting
	// ProviderBlockAccess means the key's provider access (allowlist) dropped it.
	ProviderBlockAccess
)

// BlockedProviderReason reports why a resolved provider kind has no dispatchable
// credential on this key. Routing takes precedence over access: a provider the
// policy dropped is named by the policy even if the allowlist would also drop a
// different row of the same kind.
func (c BundleConfig) BlockedProviderReason(kind ProviderID) ProviderBlockReason {
	for _, e := range c.RoutingExcludedProviders {
		if e.ProviderID == kind {
			return ProviderBlockRouting
		}
	}
	for _, e := range c.AccessExcludedProviders {
		if e.ProviderID == kind {
			return ProviderBlockAccess
		}
	}
	return ProviderBlockNone
}

// ConfigFetchResult is one answer from the control plane's virtual-key config
// endpoint. That endpoint is conditional (contract §4.2): a caller that sends
// back the ETag it already holds is answered 304 with no body, which means
// "what you have is still current" and not "this key has no config". The
// distinction is its own field rather than an empty Config because collapsing
// the two would let a revalidation silently strip a key of its credentials.
type ConfigFetchResult struct {
	// Config is the freshly materialized config. Empty and meaningless when
	// NotModified is set.
	Config BundleConfig

	// ETag is the version token the control plane stamped on this config, to
	// be sent as If-None-Match on the next fetch. Empty when the response
	// carried none, which makes the next fetch unconditional rather than
	// sending a token the control plane never issued.
	ETag string

	// NotModified is the control plane confirming the caller's ETag is still
	// current, so the caller keeps the config it already has.
	NotModified bool

	// VirtualKeyExpiresAt is the key's own expiration date as this response
	// reports it, and is meaningful only when VirtualKeyExpiryKnown is set.
	// Read together with that flag it is a tri-state: known with a value is the
	// date the key stops, known and zero is a key with no date that never runs
	// out, and not known is a response that said nothing about expiry.
	//
	// The endpoint's ETag covers this field, so a date an admin changes brings
	// the whole config back with it (contract §4.2) and the caller learns the
	// new date on the same revalidation that brings the new credentials.
	VirtualKeyExpiresAt time.Time

	// VirtualKeyExpiryKnown reports whether the response carried the expiry
	// field at all. A control plane older than the field omits it, and a caller
	// must then keep the date its bundle already holds. Absent must never be
	// read as "this key never expires": a refresh against an older control
	// plane would then lift the cap off a key whose own token says it expires.
	VirtualKeyExpiryKnown bool

	// KeyInactive is set when the response says the key is revoked or
	// disabled. The request path learns that from the key resolution; a
	// holder that only re-reads config by id learns it here.
	KeyInactive bool
}

// Routing modes carried on the bundle wire (contract §4.2 routing_mode).
const (
	RoutingModeNone        = "none"
	RoutingModeFallbackAll = "fallback_all"
	RoutingModePolicy      = "policy"
)

// AllowsProvider reports whether a ModelProvider row id is inside the key's
// provider allowlist. An empty allowlist allows every provider (the "All
// providers, current and future" persistence per contract §4.2).
func (c BundleConfig) AllowsProvider(id string) bool {
	if len(c.ProvidersAllowed) == 0 {
		return true
	}
	return slices.Contains(c.ProvidersAllowed, id)
}

// AllowsModel reports whether a model ID satisfies models_allowed. An
// empty allowlist allows everything. Entries are either a literal model
// ID or a trailing-"*" prefix pattern.
func (c BundleConfig) AllowsModel(model string) bool {
	if len(c.AllowedModels) == 0 {
		return true
	}
	for _, pattern := range c.AllowedModels {
		if ModelPatternMatches(pattern, model) {
			return true
		}
	}
	return false
}

// ModelPatternMatches applies one models_allowed entry to a model ID.
func ModelPatternMatches(pattern, model string) bool {
	if pattern == model {
		return true
	}
	if ModelPatternIsWildcard(pattern) {
		return strings.HasPrefix(model, strings.TrimSuffix(pattern, "*"))
	}
	return false
}

// ModelPatternIsWildcard reports whether a models_allowed entry is a
// pattern rather than a concrete model ID. Callers that surface the
// allowlist to users (GET /v1/models) must not present a wildcard as if
// it were a model a client can request.
func ModelPatternIsWildcard(pattern string) bool {
	return strings.HasSuffix(pattern, "*")
}

// ModelSpellings returns the ways one resolved model can be written: the bare
// model id, plus the provider-qualified form when the provider is known.
//
// Both models_allowed and the policy model rules judge every spelling, because
// an operator writes whichever one their client sends and neither is more
// canonical than the other. Judging only the bare id turns "openai/*" into a
// rule that allows nothing, and judging only the qualified id turns
// "gpt-5-mini" into one that allows nothing either. A rule that silently
// matches no model is worse than a wrong answer, because nothing about the
// traffic reveals it.
func ModelSpellings(providerID ProviderID, modelID string) []string {
	if modelID == "" {
		return nil
	}
	if providerID == "" {
		return []string{modelID}
	}
	return []string{modelID, string(providerID) + "/" + modelID}
}

// SplitModelSpelling splits a provider-qualified model name into the provider
// the request would be dispatched to and the model id sent upstream, the same
// way the resolver reads it. A name with no qualifier reports ok false.
//
// One function so the model listing and the dispatcher cannot disagree about
// which provider a name means, which is how a listing came to advertise names
// that dispatch refused.
//
// The qualifier has to name a family the gateway knows. Without that check
// every model id containing a slash read as a provider prefix, so an
// allowlist entry naming a real self-hosted model was attributed to a
// provider that does not exist. This function knows no key, so it cannot
// recognize a routing handle; callers holding a BundleConfig resolve handles
// through CredentialByHandle first.
//
// The qualifier is lowercased before it becomes a ProviderID. KnownProviderFamily
// accepts any casing, while NormalizeProviderID matches its aliases literally, so
// passing the raw segment through turned "OpenAI/gpt-5-mini" into the provider id
// "OpenAI", which matches no credential.
func SplitModelSpelling(spelling string) (ProviderID, string, bool) {
	qualifier, model, ok := strings.Cut(spelling, "/")
	if !ok || qualifier == "" || model == "" {
		return "", spelling, false
	}
	if !KnownProviderFamily(qualifier) {
		return "", spelling, false
	}
	return NormalizeProviderID(strings.ToLower(qualifier)), model, true
}

// AllowsResolvedModel reports whether a model the resolver settled on
// satisfies models_allowed, in either spelling. This is the check every
// resolution path owes the allowlist: the model that actually reaches a
// provider is the one the allowlist is about, whether the caller named it
// directly or reached it through an alias.
func (c BundleConfig) AllowsResolvedModel(providerID ProviderID, modelID string) bool {
	if len(c.AllowedModels) == 0 {
		return true
	}
	for _, spelling := range ModelSpellings(providerID, modelID) {
		if c.AllowsModel(spelling) {
			return true
		}
	}
	return false
}

// ModelAlias maps a friendly name to a provider + model.
type ModelAlias struct {
	ProviderID ProviderID
	Model      string
}

// FallbackConfig controls retry/fallback behavior.
//
// MaxAttempts is the whole of it. Which failures are worth another provider
// is decided in one place, classifyProviderError, from the real upstream
// outcome: 5xx, 429, 404 and transport failures walk the chain, and a
// terminal 4xx does not. That is not configurable, on purpose. A per-key
// trigger list could only ever narrow it, and every narrowing turns a
// recoverable failure into a customer-visible one.
type FallbackConfig struct {
	MaxAttempts int
}

// GuardrailsConfig holds per-direction guardrail policies.
type GuardrailsConfig struct {
	Pre         []GuardrailEntry
	Post        []GuardrailEntry
	StreamChunk []GuardrailEntry
	// SlowStreamChunk are the stream_chunk guardrails whose evaluator cannot
	// answer within a chunk's time. They judge the whole streamed answer, and
	// let it through when they give no verdict (ADR-295).
	SlowStreamChunk  []GuardrailEntry
	RequestFailOpen  bool
	ResponseFailOpen bool
	// ResponseReadsRequest is set when a response guardrail reads the request
	// too. The request is sent again only then: it can be a whole conversation.
	ResponseReadsRequest bool
}

// GuardrailEntry identifies a single guardrail policy.
type GuardrailEntry struct {
	ID        string
	Evaluator string
}

// HasAny reports whether any guardrails are configured.
func (g GuardrailsConfig) HasAny() bool {
	return len(g.Pre) > 0 || len(g.Post) > 0 || len(g.StreamChunk) > 0 || len(g.SlowStreamChunk) > 0
}

// HoldsStream reports whether a streamed answer is held until it is judged.
func (g GuardrailsConfig) HoldsStream() bool {
	return len(g.Post) > 0 || len(g.SlowStreamChunk) > 0
}

// StreamFailsOpen reports whether a streamed answer goes out when its guardrails
// give no verdict. A stream_chunk guardrail always lets it through.
func (g GuardrailsConfig) StreamFailsOpen() bool {
	return g.ResponseFailOpen || len(g.Post) == 0
}

// AnswerFailsOpen reports whether an answer goes out when its guardrails give no
// verdict, for one streamed to the caller and one sent whole.
func (g GuardrailsConfig) AnswerFailsOpen(isStreamed bool) bool {
	if isStreamed {
		return g.StreamFailsOpen()
	}
	return g.ResponseFailOpen
}

// StreamedIDs returns the guardrails that judge the whole of a streamed answer.
func (g GuardrailsConfig) StreamedIDs() []string {
	ids := g.IDs("response")
	for _, entry := range g.SlowStreamChunk {
		ids = append(ids, entry.ID)
	}
	return ids
}

// NotAppliedTo names why these guardrails do not run on a request of type t,
// or "" when they run or there are none. The reason is what the caller reads
// in X-LangWatch-Guardrails-Not-Applied and on the request's span.
func (g GuardrailsConfig) NotAppliedTo(t RequestType) string {
	if !g.HasAny() {
		return ""
	}
	// A voice session carries a session declaration, not a prompt, and its
	// conversation is audio no guardrail can judge (ADR-097).
	if t == RequestTypeRealtimeSession {
		return "realtime_session"
	}
	return ""
}

// IDs returns the guardrail IDs for the given direction.
func (g GuardrailsConfig) IDs(direction string) []string {
	var entries []GuardrailEntry
	switch direction {
	case "request", "pre":
		entries = g.Pre
	case "response", "post":
		entries = g.Post
	case "stream_chunk":
		entries = g.StreamChunk
	}
	ids := make([]string, len(entries))
	for i, e := range entries {
		ids[i] = e.ID
	}
	return ids
}

// RateLimits holds per-VK rate limit configuration.
type RateLimits struct {
	RPM int // requests per minute (0 = unlimited)
	RPD int // requests per day (0 = unlimited)
}

// BudgetConfig holds spending controls.
type BudgetConfig struct {
	Scopes []BudgetScope

	// ValidUntil is the earliest instant at which one of Scopes leaves the
	// period its SpentMicroUSD was read in — the earliest `resets_at` the
	// control plane stamped on a scope that can block. Zero when no scope
	// carries a usable boundary (no budgets, or none with a limit).
	//
	// Past this instant every spend figure here describes a period that has
	// ended, so the cache holding this config must re-read it rather than
	// revalidate it. Revalidating is not enough: the config ETag is built
	// from the key's revision and its provider set, neither of which moves
	// when a period rolls, so a conditional refresh comes back 304 and the
	// figures never change. A budget that reached its limit in the old
	// period then keeps rejecting requests in the new one.
	//
	// The change feed does not close this. The BUDGET_UPDATED that evicts
	// this entry is emitted by a debit — by a request that got through — and
	// a blocked key cannot produce one. Eviction is project-wide, so a
	// sibling key with traffic clears the block for the whole project; a
	// project whose only traffic is the blocked key has no sibling, and stays
	// blocked until an admin edits something or the process restarts. Hence a
	// boundary the gateway keeps on its own schedule.
	ValidUntil time.Time
}

// BudgetScope is a single budget limit with its current spend (microdollars).
type BudgetScope struct {
	// ID is the control-plane GatewayBudget row id, carried so a block can
	// name the budget that caused it.
	ID    string `json:"id"`
	Scope string `json:"scope"`
	// ScopeID is the bucket spend accumulates under. Equal to the budget's
	// target for every scope except "group", where it is "<groupId>:<userId>"
	// so each group member gets their own allowance; provider-filtered
	// budgets additionally suffix "|provider:<modelProviderId>". The control
	// plane computes it; the gateway only reports it back.
	ScopeID string `json:"scope_id"`
	// PrincipalID names the member a "group" bucket belongs to. Empty for
	// every other scope.
	PrincipalID string `json:"principal_id"`
	// PerUser marks an attributed-user TEMPLATE: ScopeID is the ANCHOR (a
	// virtual key or project id) and the limit applies per distinct
	// external end-user id. Enforcement resolves the request's bucket
	// through the cached bucket-spend read; SpentMicroUSD is meaningless
	// on template entries.
	PerUser bool `json:"per_user,omitempty"`
	// ProviderKey is the ModelProvider row id this budget is filtered to.
	// Empty means the budget counts and constrains every dispatch; set means
	// it counts only dispatches to that provider, so a breach removes the
	// provider from the candidate chain instead of blocking the request.
	ProviderKey   string `json:"provider_key"`
	Window        string `json:"window"`
	LimitMicroUSD int64  `json:"limit_micro_usd"`
	SpentMicroUSD int64  `json:"spent_micro_usd"`
	OnBreach      string `json:"on_breach"` // "block" or "warn"
}

// PolicyRule is a regex-based deny/allow rule.
type PolicyRule struct {
	Pattern string
	Type    PolicyRuleType
	Target  PolicyRuleTarget
}

// PolicyRuleType is deny or allow.
type PolicyRuleType string

const (
	PolicyDeny  PolicyRuleType = "deny"
	PolicyAllow PolicyRuleType = "allow"
)

// PolicyRuleTarget specifies what the pattern matches against.
type PolicyRuleTarget string

const (
	PolicyTargetTool  PolicyRuleTarget = "tool"
	PolicyTargetMCP   PolicyRuleTarget = "mcp"
	PolicyTargetURL   PolicyRuleTarget = "url"
	PolicyTargetModel PolicyRuleTarget = "model"
)

// CacheRule is a priority-ordered cache control rule.
type CacheRule struct {
	ID       string
	Priority int
	Match    CacheRuleMatch
	Action   CacheAction
}

// CacheRuleMatch defines when a cache rule applies. All non-empty matchers
// must match for the rule to fire (AND semantics). An empty match struct
// matches every request — kept as a deliberate operator-friendly default.
//
// Matchers added later (e.g. request_metadata) belong here; missing matcher
// data on the bundle/request must be treated as "doesn't match" so wiring
// gaps fail safe (don't accidentally apply rules to traffic the operator
// didn't intend).
type CacheRuleMatch struct {
	Models     []string // glob patterns
	Principals []string
	VKIDs      []string
	VKPrefixes []string
	VKTags     []string
}

// CacheEvalContext bundles the per-request and per-VK signals that cache
// rule matchers can target. Lives in domain/ so app/ and app/pipeline/
// both reference one canonical type — keeps the evaluator interface and
// the pipeline interceptor in lockstep.
type CacheEvalContext struct {
	Model           string
	VKID            string
	VKDisplayPrefix string
	VKTags          []string
	PrincipalID     string
}

// CacheAction is the cache behavior to apply.
type CacheAction string

const (
	CacheActionRespect CacheAction = "respect"
	CacheActionDisable CacheAction = "disable"
	CacheActionForce   CacheAction = "force"
)
