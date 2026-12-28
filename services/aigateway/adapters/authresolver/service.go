// Package authresolver resolves virtual-key bearer tokens into domain.Bundle
// via one in-memory LRU cache (L1) in front of the upstream resolver.
//
// Stale-while-error: when a cached L1 entry crosses its natural JWT expiry
// AND the upstream refresh fails for transport reasons (network error, dial
// timeout, 5xx, connection refused, malformed response, JWT verify failure),
// the entry's soft expiry is bumped by SoftBump and the cached bundle keeps
// serving, up to a hard cap (JWT exp + HardGrace). Any auth-class rejection
// (401/403/404) evicts immediately — bad credentials get no grace window.
// See specs/ai-gateway/auth-cache.feature, Rule "Cached JWT serves
// stale-while-error past natural expiry on transport failure".
//
// A key that carries its own expiration date bounds all of it: both deadlines
// are capped at that instant and an entry past it is refused with
// virtual_key_expired without asking the control plane. Grace covers a control
// plane we cannot reach, and a date it already told us needs no round trip.
// Revoked and disabled keys keep the full window when the control plane cannot
// be reached, since neither is knowable in advance.
//
// Key re-check: while an org's change feed is silent, a cached key nothing
// confirmed within KeyRecheckAfter (60s by default) is checked once more before
// it serves, so a disable or revoke lands within about a minute whenever the
// control plane answers. A check that cannot reach it serves on, as above.
//
// Last-known fallback: a change-feed eviction keeps the evicted entry aside,
// and a cold refetch that fails for transport reasons serves it again for at
// most DefaultLastKnownConfigMaxAge after its config was last confirmed (a
// 304 counts as a confirmation). See
// specs/ai-gateway/auth-cache.feature, Rule "A change-feed eviction keeps the
// last known config as an outage fallback".
package authresolver

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	lru "github.com/hashicorp/golang-lru/v2"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// KeyResolver resolves a presented credential into a Bundle via an upstream
// source.
type KeyResolver interface {
	ResolveKey(ctx context.Context, key domain.PresentedKey) (*domain.Bundle, error)
}

// ConfigFetcher retrieves configuration for a virtual key. ifNoneMatch is the
// ETag of the config the caller already holds, so an unchanged key can be
// revalidated rather than materialized again; empty asks for the config
// outright, and only a conditional call may be answered NotModified.
type ConfigFetcher interface {
	FetchConfig(ctx context.Context, vkID, ifNoneMatch string) (domain.ConfigFetchResult, error)
}

// ChangeKind discriminates the cache-invalidation triggers the gateway
// listens for. Kept as a sealed string set so callers can switch
// exhaustively without leaking control-plane internals into this package.
const (
	ChangeKindProviderBindingUpdated = "MODEL_PROVIDER_UPDATED"
	ChangeKindBudgetCreated          = "BUDGET_CREATED"
	ChangeKindBudgetUpdated          = "BUDGET_UPDATED"
	ChangeKindBudgetDeleted          = "BUDGET_DELETED"
	ChangeKindVirtualKeyCreated      = "VK_CREATED"
	ChangeKindVirtualKeyConfigUpdate = "VK_CONFIG_UPDATED"
	ChangeKindVirtualKeyRotated      = "VK_ROTATED"
	ChangeKindVirtualKeyRevoked      = "VK_REVOKED"
	ChangeKindVirtualKeyDisabled     = "VK_DISABLED"
	ChangeKindVirtualKeyEnabled      = "VK_ENABLED"
	ChangeKindRoutingPolicyUpdated   = "ROUTING_POLICY_UPDATED"
	ChangeKindRoutingPolicyDeleted   = "ROUTING_POLICY_DELETED"
	ChangeKindCacheRuleCreated       = "CACHE_RULE_CREATED"
	ChangeKindCacheRuleUpdated       = "CACHE_RULE_UPDATED"
	ChangeKindCacheRuleDeleted       = "CACHE_RULE_DELETED"
	ChangeKindA2ATargetCreated       = "A2A_TARGET_CREATED"
	ChangeKindA2ATargetUpdated       = "A2A_TARGET_UPDATED"
	ChangeKindA2ATargetDeleted       = "A2A_TARGET_DELETED"
)

// CacheChange is one cache-invalidation hint surfaced by ChangePoller.
// Mirrors the wire shape from the control plane's /changes endpoint.
type CacheChange struct {
	Kind            string
	VirtualKeyID    string
	BudgetID        string
	ModelProviderID string
	ProjectID       string
	Revision        string
}

// ChangePoller is the upstream that streams cache-invalidation events
// per organization. Returns the events buffered since `since`, the
// org's current revision (caller advances cursor), and any error.
type ChangePoller interface {
	PollChanges(ctx context.Context, organizationID, since string) ([]CacheChange, string, error)
}

// CacheMetrics counts how well the key cache is serving. Declared here
// rather than imported so the resolver stays free of a metrics
// dependency; the gateway's Prometheus recorder satisfies it.
type CacheMetrics interface {
	RecordAuthCacheLookup()
	RecordAuthCacheHit(tier string)
	RecordAuthCacheMiss(tier string)
	RecordAuthCacheRefusal(reason string)
	RecordAuthCacheStaleServe(source string)
}

// DefaultLastKnownConfigMaxAge bounds how long after its last confirmation an
// evicted entry may be served again while the control plane cannot answer.
const DefaultLastKnownConfigMaxAge = time.Hour

// lastKnownFetchTimeout caps a cold refetch that has a last-known entry to
// fall back on, so an unresponsive control plane costs a request a few
// seconds rather than the client's full timeout.
const lastKnownFetchTimeout = 5 * time.Second

// budgetRefreshRetry paces the background refresh a budget change asks for, so
// a control plane that keeps failing it is asked at most once a second per key.
const budgetRefreshRetry = time.Second

// tierL1 is the cache tier name reported on the auth-cache metrics. The
// gateway caches virtual keys in this node's own memory and nowhere else, so
// the label carries one value; it stays a label because the metric names are
// published and an operator's dashboard should not break to save a string.
const tierL1 = "l1"

// Refusal reasons and stale-serve sources reported on the auth-cache metrics.
// They match the label values the metrics adapter documents.
const (
	refusalDeniedRevoked  = "denied_vk_revoked"
	refusalDeniedDisabled = "denied_vk_disabled"
	refusalFailClosed     = "fail_closed"
	staleServeLastKnown   = "last_known"
	staleServeWhileError  = "stale_while_error"
)

// Service is the auth resolver: one in-memory LRU in front of the control
// plane.
type Service struct {
	l1 *lru.Cache[[64]byte, *entry]
	// licenseRefusals remembers, briefly, that the control plane refused a
	// license token. Virtual keys never enter it.
	licenseRefusals   *lru.Cache[[64]byte, licenseRefusal]
	licenseRefusalTTL time.Duration
	// lastKnown holds entries the change feed evicted, for the cold refetch
	// to fall back on when the control plane cannot answer it.
	lastKnown       *lru.Cache[[64]byte, *entry]
	lastKnownMaxAge time.Duration

	resolver      KeyResolver
	configFetcher ConfigFetcher
	changePoller  ChangePoller
	logger        *zap.Logger
	metrics       CacheMetrics

	refreshThreshold time.Duration
	softBump         time.Duration
	hardGrace        time.Duration
	configTTL        time.Duration

	// Active orgs whose bundles are currently in L1. Populated on every
	// publishL1, never cleared explicitly — entries that drop out of L1 via
	// LRU pressure are still safe to poll for; the next request for that
	// org refreshes via the normal resolve path. Used by the change-feed
	// loop to know which org cursors to advance. sync.Map (not a regular
	// map + RWMutex) because polling reads + publishL1 writes interleave.
	activeOrgs sync.Map // key: orgID string, value: *orgCursor

	// denied is the revocation list, kept apart from L1 so no stale-serve
	// window or eviction can expire it (revocation.go).
	denied          *lru.Cache[string, denial]
	deniedKeys      *lru.Cache[[64]byte, string]
	failClosedAfter time.Duration
	// keyRecheckAfter is Options.KeyRecheckAfter, 0 when off.
	keyRecheckAfter time.Duration
	// keyRecheckWait is Options.KeyRecheckWait.
	keyRecheckWait time.Duration
	rechecks       denialRechecks
	// denyMu orders denials against lifting them; deniedByVK lists the
	// credentials each denied key carried, so a re-enable walks only those.
	denyMu     sync.Mutex
	deniedByVK map[string]map[[64]byte]struct{}
	// reconfirms holds the fail-closed key re-check running per credential.
	reconfirmMu sync.Mutex
	reconfirms  map[[64]byte]*reconfirmCall
	// invalidations stamps change events per identity so a fetch in flight
	// across one cannot publish what it read before it (invalidation.go).
	invalidations *invalidationGuard

	stopCh chan struct{}
}

// orgCursor holds the change-event revision the loop has caught up to
// for one organization. Mutated only inside the change-feed loop.
type orgCursor struct {
	since string
	// polledAt is the monoStamp of the last poll the control plane
	// answered (zero until the first one); the fail-closed rule reads it from
	// request goroutines.
	polledAt atomic.Int64
	// pending lists the keys denied from pages since the backlog began;
	// the page that ends it promotes them (revocation.go, promotePending).
	pending map[string]struct{}
}

// changeFeedPageSize is the most events one /changes answer carries: the
// control plane's CHANGES_PAGE. A full page means more are waiting.
const changeFeedPageSize = 500

func newOrgCursor() *orgCursor {
	return &orgCursor{since: "0"}
}

// entry tracks both the natural JWT exp ("soft" expiry, bumpable on
// transport failure) and the absolute hard cap. softExpiresAt is mutable;
// hardExpiresAt is set once at insert time and never changes.
type entry struct {
	mu            sync.Mutex
	bundle        *domain.Bundle
	softExpiresAt time.Time
	hardExpiresAt time.Time
	// configFetchedAt drives the config-staleness refresh: the bundle's
	// auth (JWT exp) can outlive its config (credentials, base URLs,
	// routing chain) by many minutes, and not every config mutation emits
	// a change-feed event (e.g. direct DB writes). configRefreshing is the
	// in-flight guard so at most one background config fetch runs per entry.
	configFetchedAt  time.Time
	configRefreshing bool
	// authRefreshing is the same guard for the near-expiry auth refresh:
	// at most one background ResolveKey per entry.
	authRefreshing bool
	// configConfirmedAt is the last time the control plane actually answered
	// for this config (a fetch or a 304). Failures never stamp it; it is what
	// bounds the last-known fallback.
	configConfirmedAt time.Time
	// configETag is what the control plane stamped on the config this entry
	// carries. The staleness refresh sends it as If-None-Match so a key
	// nobody changed comes back 304 instead of a re-materialized bundle.
	// Empty means we have no token to revalidate with, and the next refresh
	// goes out unconditional.
	configETag string
	// budgetRollAckedFor is the budget boundary whose spend this entry already
	// carries, set once at construction and never after. It is deliberately not
	// configFetchedAt: that one is stamped on every refresh outcome, failures
	// included, so keying the roll on it would let a control plane that could
	// not be reached count as the re-read and hand the entry back to
	// conditional revalidation still holding the dead period's spend.
	//
	// Only a config the gateway actually received clears a roll, and that
	// arrives as a new entry through publishL1 rather than a mutation here — so
	// there is no ack on the refresh path at all. A 304 must not clear one: it
	// carries no spend, and a 304 taken while the period was still running
	// would ack a boundary the entry has not reached yet and suppress the roll
	// when it does.
	budgetRollAckedFor time.Time
	// budgetChanges counts the BUDGET_UPDATED events this entry's spend has not
	// caught up with. Non-zero makes the next request start a background
	// refresh; budgetRetryAt paces it when that refresh fails.
	budgetChanges uint64
	budgetRetryAt time.Time
	// authStartedAt is when the control-plane call that confirmed this key
	// began. A revocation seen after it voids the entry (revocation.go).
	authStartedAt time.Time
	// lifetime is a LangWatch key token's life when the entry was built,
	// from build to exp; zero for every other key. Set once, never changed.
	lifetime time.Duration
	// reconfirmAt paces the key re-check a fail-closed refusal makes.
	reconfirmAt atomic.Int64
}

// markBudgetChanged records that the spend this entry carries is behind.
func (e *entry) markBudgetChanged() {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.budgetChanges++
}

// budgetChangeCount reports how many budget changes this entry has seen.
func (e *entry) budgetChangeCount() uint64 {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.budgetChanges
}

// tryBeginBudgetRefresh claims the auth-refresh slot when a budget change is
// pending and the previous attempt is at least budgetRefreshRetry old.
func (e *entry) tryBeginBudgetRefresh(now time.Time) bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.budgetChanges == 0 || e.authRefreshing || now.Before(e.budgetRetryAt) {
		return false
	}
	e.authRefreshing = true
	e.budgetRetryAt = now.Add(budgetRefreshRetry)
	return true
}

// currentConfigETag reports the ETag of the config this entry is carrying.
func (e *entry) currentConfigETag() string {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.configETag
}

// refreshConfigETag is the If-None-Match a staleness refresh of this entry
// should send: the carried token normally, and none once the budget period has
// rolled.
//
// Dropping the token there is the whole point of the roll. The token is built
// from the key's revision and its provider set, and a period ending moves
// neither, so a conditional refresh of a bundle whose spend figures expired at
// midnight comes back 304 and leaves those figures in place. Unconditional
// costs one materialization per key per period.
func (e *entry) refreshConfigETag() string {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.budgetPeriodRolled() {
		return ""
	}
	return e.configETag
}

// configStale reports whether the entry's config needs refreshing: its budget
// period has rolled, or it is older than ttl. ttl <= 0 disables the age half
// only — a rolled period is stale whatever the ttl, because the figures it
// leaves behind are not merely old, they belong to a period that has ended.
func (e *entry) configStale(ttl time.Duration) bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	rolled := e.budgetPeriodRolled()
	if rolled && e.configFetchedAt.Before(e.bundle.Config.Budget.ValidUntil) {
		// First look past the boundary: the figures are known dead, go now.
		return true
	}
	if ttl <= 0 {
		// No staleness clock configured. A period that ended still has to keep
		// asking, because with the roll unanswered nothing else will replace
		// spend belonging to a period that is over.
		return rolled
	}
	// A refresh that failed has stamped configFetchedAt, so the retries of an
	// unanswered roll are paced by the ordinary clock rather than fired on
	// every request. They stay unconditional until one of them is answered.
	return time.Since(e.configFetchedAt) > ttl
}

// budgetPeriodRolled reports whether this entry's spend figures were read in a
// budget period that has since ended and the control plane has not answered for
// the new one yet. Caller holds e.mu.
//
// Only a config the gateway actually received clears it, which arrives as a new
// entry. A failed fetch, and a 304 answering the unconditional refresh this
// forces, both leave the roll standing so the next attempt goes out
// unconditional too — offering the token instead would be answered 304 and
// leave the entry enforcing the dead period's spend, the exact deadlock this is
// here to break.
//
// The permanently-past boundary — a MANUAL budget carrying an old stored
// instant, a clock skewed forward — is handled at construction rather than
// here: an entry built from a config read after the boundary starts already
// acked, so it never asks. See ackedBoundaryAtBuild.
func (e *entry) budgetPeriodRolled() bool {
	validUntil := e.bundle.Config.Budget.ValidUntil
	if validUntil.IsZero() {
		return false
	}
	if time.Now().Before(validUntil) {
		return false
	}
	return !e.budgetRollAckedFor.Equal(validUntil)
}

// ackedBoundaryAtBuild is the boundary a freshly built entry should count as
// already answered: one that had passed by the time this config was read, so
// the spend it carries was materialized after it. Zero otherwise, which leaves
// the next roll to be detected normally.
//
// Without this a boundary that never moves would re-arm on every entry the
// refresh creates, turning each staleness refresh into a full materialization
// forever.
func ackedBoundaryAtBuild(bundle *domain.Bundle, now time.Time) time.Time {
	validUntil := bundle.Config.Budget.ValidUntil
	if validUntil.IsZero() || now.Before(validUntil) {
		return time.Time{}
	}
	return validUntil
}

// tryBeginConfigRefresh claims the per-entry config-refresh slot.
func (e *entry) tryBeginConfigRefresh() bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.configRefreshing {
		return false
	}
	e.configRefreshing = true
	return true
}

// tryBeginAuthRefresh claims the per-entry auth-refresh slot.
func (e *entry) tryBeginAuthRefresh() bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.authRefreshing {
		return false
	}
	e.authRefreshing = true
	return true
}

// endAuthRefresh releases the auth-refresh slot.
func (e *entry) endAuthRefresh() {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.authRefreshing = false
}

// endConfigRefresh releases the slot and stamps configFetchedAt so a
// failed fetch retries only after the next full TTL, not on every request.
func (e *entry) endConfigRefresh() {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.configRefreshing = false
	e.configFetchedAt = time.Now()
}

// entryState is what the cache has decided about an entry it is holding:
// serve it as is, refresh it before serving, or treat it as gone.
type entryState int

const (
	// entryFresh is inside its JWT exp and serves without asking anyone.
	entryFresh entryState = iota
	// entryStale is past its JWT exp but inside the hard cap, so the control
	// plane decides: a rejection evicts, a transport failure serves stale.
	entryStale
	// entryDead is past the hard cap and is not servable at all.
	entryDead
	// entryKeyExpired is past the virtual key's own expiration date. The key
	// has stopped, so no grace window applies and the request is refused with
	// the key's own error rather than an upstream one.
	entryKeyExpired
	// entrySecretEnded holds a rotated key's previous secret past its grace
	// end. The key still serves its current secret, so the old one is refused
	// as an unknown key, again with no grace and no control-plane call.
	entrySecretEnded
)

// classifyEntry is the one place that decides which of the five an entry is,
// so every path through the cache reaches the same verdict about the same
// bundle. The order matters twice.
//
// The key's own expiration date is checked FIRST, ahead of every grace path:
// the control plane published that date with the token, so the gateway can
// enforce it alone, and a stale-while-error window that outlives the date
// would let a key keep calling providers after it ran out.
//
// Soft expiry is then checked BEFORE the hard cap, because a negative
// HardGrace deliberately puts the cap earlier than the JWT exp (the
// stale-while-error opt-out, LW_GATEWAY_AUTH_CACHE_HARD_GRACE_SECONDS), and a
// bundle that has not reached its own expiry is servable wherever the cap
// happens to sit. Testing the cap first would throw away perfectly valid
// credentials under that configuration.
func classifyEntry(e *entry) entryState {
	switch {
	case e.keyExpired():
		return entryKeyExpired
	case e.bundle != nil && e.bundle.SecretEnded(time.Now()):
		return entrySecretEnded
	case !e.softExpired():
		return entryFresh
	case !e.hardExpired():
		return entryStale
	default:
		return entryDead
	}
}

// keyExpired reports whether the cached bundle's virtual key has passed its
// own expiration date. A bundle carrying no date never expires, which is what
// keeps every key without one on exactly the behavior it had before.
func (e *entry) keyExpired() bool {
	return e.bundle != nil && e.bundle.KeyExpired(time.Now())
}

func (e *entry) softExpired() bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	return time.Now().After(e.softExpiresAt)
}

func (e *entry) hardExpired() bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	return time.Now().After(e.hardExpiresAt)
}

// refreshThreshold is how close to its exp the entry renews in the
// background. A LangWatch key's token lives 60 s, under the configured
// threshold, so it renews in its second half rather than on every hit.
func (e *entry) refreshThreshold(configured time.Duration) time.Duration {
	if e.lifetime > 0 && e.lifetime < configured {
		return e.lifetime / 2
	}
	return configured
}

func (e *entry) nearSoftExpiry(threshold time.Duration) bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	return time.Until(e.softExpiresAt) < threshold
}

// bumpSoft pushes softExpiresAt forward by amount, capped at hardExpiresAt.
// Returns the new soft expiry and whether any bump applied (false when
// the entry was already at or past the hard cap).
func (e *entry) bumpSoft(amount time.Duration) (time.Time, bool) {
	e.mu.Lock()
	defer e.mu.Unlock()
	target := time.Now().Add(amount)
	if target.After(e.hardExpiresAt) {
		target = e.hardExpiresAt
	}
	if !target.After(e.softExpiresAt) {
		return e.softExpiresAt, false
	}
	e.softExpiresAt = target
	return e.softExpiresAt, true
}

func (e *entry) snapshot() (bundle *domain.Bundle, soft, hard time.Time) {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.bundle, e.softExpiresAt, e.hardExpiresAt
}

// refreshErrorClass maps an upstream resolver error to an action policy.
// AuthRejection means the control plane explicitly said "this key is not
// valid"; the cached entry must be evicted. TransportFailure means the
// control plane could not give us a useful answer (network, 5xx, parse);
// the cached entry should be preserved and its soft expiry bumped.
type refreshErrorClass int

const (
	classNone refreshErrorClass = iota
	classAuthRejection
	classTransportFailure
)

func (c refreshErrorClass) String() string {
	switch c {
	case classNone:
		return "none"
	case classAuthRejection:
		return "auth_rejection"
	case classTransportFailure:
		return "transport"
	default:
		return "unknown"
	}
}

// classifyRefreshError maps an upstream resolver error to a class.
// Conservative on unknown shapes: anything that isn't an explicit
// AuthRejection is treated as transport — we'd rather serve stale on a
// surprising error than evict a good key the operator can't easily
// re-create.
func classifyRefreshError(err error) refreshErrorClass {
	if err == nil {
		return classNone
	}
	// Every refusal the control plane makes about the key itself belongs
	// here. A disabled or expired key served stale would keep working for
	// the length of the stale window, which is the one thing an operator
	// pressing Disable, and a date passing, both have to stop at once.
	if errors.Is(err, domain.ErrInvalidAPIKey) ||
		errors.Is(err, domain.ErrKeyRevoked) ||
		errors.Is(err, domain.ErrKeyDisabled) ||
		errors.Is(err, domain.ErrKeyExpired) ||
		// A LangWatch key whose models:call was taken away stops at once.
		errors.Is(err, domain.ErrPermissionDenied) ||
		errors.Is(err, domain.ErrProjectRequired) ||
		// LangWatch models turned off for the organization stop at once too.
		errors.Is(err, domain.ErrLangwatchModelsNotEnabled) ||
		isLicenseRefusal(err) {
		return classAuthRejection
	}
	return classTransportFailure
}

// Options configures the auth service.
type Options struct {
	LRUSize          int
	RefreshThreshold time.Duration
	// SoftBump is how much to extend a stale entry's soft expiry on each
	// transport-class refresh failure. Default 5m.
	SoftBump time.Duration
	// HardGrace is the absolute cap on extending a stale entry beyond its
	// natural JWT exp. 0 takes the 6h default; a negative value disables
	// stale-while-error entirely, hard-failing at JWT exp.
	HardGrace     time.Duration
	Logger        *zap.Logger
	Resolver      KeyResolver
	ConfigFetcher ConfigFetcher
	// ConfigTTL is the max age of a cached bundle's config (credentials,
	// base URLs, routing chain) before a background re-fetch. The change
	// feed already evicts on admin mutations that emit events, but not
	// every config change does (direct DB writes, mutations without a
	// change-event kind) — this TTL is the safety net that bounds config
	// staleness without a process restart. Default 60s. Negative disables.
	ConfigTTL time.Duration
	// Metrics counts cache lookups, hits and misses. Optional; nil skips
	// the counting entirely.
	Metrics CacheMetrics
	// ChangePoller is the optional control-plane /changes subscriber.
	// When non-nil, the service spawns a per-org poll loop on Start that
	// evicts L1 entries whose cached config has been invalidated by an
	// admin mutation upstream (e.g. a binding cascade-disabled, a budget
	// limit lowered). Nil disables event-driven invalidation, leaving
	// JWT-exp-driven refresh as the only signal — acceptable for tests
	// or single-process dev environments where stale-window-up-to-15min
	// is tolerable.
	ChangePoller ChangePoller
	// LicenseRefusalTTL is how long a refused license token is answered from
	// memory before the control plane is asked again. It bounds both the
	// registry load a bad token can cause and how long a fix (a license
	// linked, a binding reset) takes to be noticed. Default 30s. Negative
	// disables.
	LicenseRefusalTTL time.Duration
	// FailClosedAfter, when positive, refuses a cached key once both its last
	// control-plane confirmation and its org's last change-feed poll are
	// older than this. Zero (the default) keeps serving through an outage.
	FailClosedAfter time.Duration
	// KeyRecheckAfter bounds how long a cached key serves on its last
	// confirmation while its org's change feed is silent: past it the key is
	// checked with the control plane once more, a disabled or revoked key is
	// refused, and a check that cannot reach the control plane serves on.
	// 0 takes DefaultKeyRecheckAfter; negative turns it off.
	KeyRecheckAfter time.Duration
	// KeyRecheckWait bounds how long the request that starts a key re-check
	// waits on it; requests that join it wait no longer than that request.
	// 0 or negative takes DefaultKeyRecheckWait.
	KeyRecheckWait time.Duration
	// DenialRecheckInterval is how often a denied key may be re-checked
	// against the control plane in the background. Default 30s.
	DenialRecheckInterval time.Duration
}

// New creates the auth service.
func New(opts Options) (*Service, error) {
	if opts.LRUSize <= 0 {
		opts.LRUSize = 10_000
	}
	if opts.RefreshThreshold == 0 {
		opts.RefreshThreshold = 5 * time.Minute
	}
	if opts.SoftBump == 0 {
		opts.SoftBump = 5 * time.Minute
	}
	// A negative HardGrace is the opt-out: it puts the hard cap before the
	// JWT exp, so an entry is hard-expired by the time it could ever be
	// served stale. Zero means "unset" and takes the default, matching every
	// other field here.
	if opts.HardGrace == 0 {
		opts.HardGrace = 6 * time.Hour
	}
	if opts.ConfigTTL == 0 {
		opts.ConfigTTL = 60 * time.Second
	}
	if opts.ConfigTTL < 0 {
		opts.ConfigTTL = 0 // disabled
	}

	switch {
	case opts.KeyRecheckAfter == 0:
		opts.KeyRecheckAfter = DefaultKeyRecheckAfter
	case opts.KeyRecheckAfter < 0:
		opts.KeyRecheckAfter = 0 // off
	}
	if opts.KeyRecheckWait <= 0 {
		opts.KeyRecheckWait = DefaultKeyRecheckWait
	}

	if opts.DenialRecheckInterval <= 0 {
		opts.DenialRecheckInterval = DefaultDenialRecheckInterval
	}
	if opts.LicenseRefusalTTL == 0 {
		opts.LicenseRefusalTTL = 30 * time.Second
	}

	l1, err := lru.New[[64]byte, *entry](opts.LRUSize)
	if err != nil {
		return nil, err
	}
	licenseRefusals, err := lru.New[[64]byte, licenseRefusal](licenseRefusalLRUSize)
	if err != nil {
		return nil, err
	}
	lastKnown, err := lru.New[[64]byte, *entry](opts.LRUSize)
	if err != nil {
		return nil, err
	}
	denied, err := lru.New[string, denial](denySetSize)
	if err != nil {
		return nil, err
	}
	deniedKeys, err := lru.New[[64]byte, string](denySetSize)
	if err != nil {
		return nil, err
	}
	recheckStates, err := lru.New[[64]byte, recheckState](denySetSize)
	if err != nil {
		return nil, err
	}
	invalidations, err := newInvalidationGuard(opts.LRUSize)
	if err != nil {
		return nil, err
	}

	logger := opts.Logger
	if logger == nil {
		logger = zap.NewNop()
	}

	return &Service{
		l1:                l1,
		licenseRefusals:   licenseRefusals,
		licenseRefusalTTL: opts.LicenseRefusalTTL,
		denied:            denied,
		deniedKeys:        deniedKeys,
		failClosedAfter:   opts.FailClosedAfter,
		keyRecheckAfter:   opts.KeyRecheckAfter,
		keyRecheckWait:    opts.KeyRecheckWait,
		rechecks:          denialRechecks{interval: opts.DenialRecheckInterval, state: recheckStates},
		invalidations:     invalidations,
		lastKnown:         lastKnown,
		lastKnownMaxAge:   DefaultLastKnownConfigMaxAge,

		resolver:         opts.Resolver,
		configFetcher:    opts.ConfigFetcher,
		changePoller:     opts.ChangePoller,
		logger:           logger,
		metrics:          opts.Metrics,
		refreshThreshold: opts.RefreshThreshold,
		softBump:         opts.SoftBump,
		hardGrace:        opts.HardGrace,
		configTTL:        opts.ConfigTTL,
		stopCh:           make(chan struct{}),
		deniedByVK:       map[string]map[[64]byte]struct{}{},
		reconfirms:       map[[64]byte]*reconfirmCall{},
	}, nil
}

// Resolve returns a Bundle for the presented credential.
// Checks L1, then the upstream resolver, caching what the latter answers.
//
// On L1 hit past softExpiresAt but within hardExpiresAt, attempts a
// foreground refresh; on transport-class failure serves the stale bundle
// and bumps soft expiry. On auth-class failure evicts and rejects.
func (s *Service) Resolve(ctx context.Context, key domain.PresentedKey) (*domain.Bundle, error) {
	h := hashKey(key)
	readAt := s.fetchGeneration() // before the answer is read, so a refusal after it is seen
	answer, err := s.resolveUngated(ctx, key, h)
	if err != nil {
		if classifyRefreshError(err) == classTransportFailure {
			if denied := s.refusalIfDenied(ctx, h); denied != nil {
				return nil, denied
			}
		}
		return nil, err
	}
	bundle, err := s.admit(ctx, h, answer)
	rechecked := errors.Is(err, errKeyRecheckDue)
	if rechecked {
		// Admit again after the wait: a denial or expiry may have landed in it.
		if answer, err = s.recheckKey(ctx, presentedKey{key: key, h: h, readAt: readAt}, answer); err == nil {
			if bundle, err = s.admit(ctx, h, answer); errors.Is(err, errKeyRecheckDue) {
				err = nil // the re-check had its say
			}
		}
	}
	if errors.Is(err, domain.ErrAuthUpstream) && !rechecked { // a spent wait is not restarted
		if call := s.joinReconfirm(key, h); call != nil {
			select {
			case <-call.done:
				if call.err == nil {
					answer = call.answer
					if bundle, err = s.admit(ctx, h, answer); errors.Is(err, errKeyRecheckDue) {
						err = nil // the answer is the re-check
					}
				} else if classifyRefreshError(call.err) != classTransportFailure {
					return nil, call.err
				}
			case <-ctx.Done():
			}
		}
	}
	if errors.Is(err, errPendingDenial) {
		return s.reaskVoided(ctx, key, h)
	}
	if errors.Is(err, domain.ErrAuthUpstream) {
		s.countRefusal(answer.bundle.VirtualKeyID, refusalFailClosed)
	}
	if err != nil {
		return nil, err
	}
	if answer.stale != "" {
		s.recordStaleServe(answer.stale)
	}
	return bundle, nil
}

// resolveUngated is the cache and control-plane walk; Resolve gates its answer.
func (s *Service) resolveUngated(ctx context.Context, key domain.PresentedKey, h [64]byte) (served, error) {
	if key.Token == "" {
		return served{}, herr.New(ctx, domain.ErrInvalidAPIKey, nil)
	}

	if key.IsLicenseToken() {
		if err := s.admitLicenseToken(ctx, key, h); err != nil {
			return served{}, err
		}
	} else if err := s.refusalIfDenied(ctx, h); err != nil {
		// A license token's own refusal comes from the control plane and the
		// license refusal cache, not this list.
		s.scheduleRecheck(key, h)
		return served{}, err
	}
	s.recordLookup()

	lk := lookup{key: key, hash: h}
	if e, ok := s.l1.Get(h); ok {
		return s.resolveCached(ctx, lk, e)
	}
	s.recordMiss()
	return s.resolveFresh(ctx, key, h)
}

// lookup is one presented credential with its cache hash, computed once per
// resolve and handed down the paths that need both.
type lookup struct {
	key  domain.PresentedKey
	hash [64]byte
}

// resolveCached serves an L1 entry according to its age: fresh entries serve
// at once, stale ones after a foreground refresh, and the rest are evicted.
func (s *Service) resolveCached(ctx context.Context, lk lookup, e *entry) (served, error) {
	switch classifyEntry(e) {
	case entryFresh:
		// Serve, maybe trigger background refresh on near-expiry.
		s.recordHit()
		if e.nearSoftExpiry(e.refreshThreshold(s.refreshThreshold)) {
			if e.tryBeginAuthRefresh() {
				go s.refreshBackground(lk.key, lk.hash, e) //nolint:gosec // G118: intentional fire-and-forget refresh detached from request
			}
		} else if e.tryBeginBudgetRefresh(time.Now()) {
			// Spend moved: the cached bundle keeps serving while the new figures load.
			go s.refreshBackground(lk.key, lk.hash, e) //nolint:gosec // G118: intentional fire-and-forget refresh detached from request
		} else if e.configStale(s.configTTL) && e.tryBeginConfigRefresh() {
			go s.refreshConfigBackground(lk.hash, e) //nolint:gosec // G118: intentional fire-and-forget refresh detached from request
		}
		_, soft, hard := e.snapshot()
		return served{bundle: e.bundle, authStart: e.authStart(), until: later(soft, hard)}, nil

	case entryStale:
		// Soft-expired but within hard grace. A foreground refresh is
		// needed before the entry can serve, so it counts as a miss
		// even when stale-while-error ends up serving the old bundle.
		s.recordMiss()
		return s.refreshOrServeStale(ctx, lk, e)

	case entryKeyExpired:
		// The key ran out. Fail closed with the key's own error and skip
		// the control plane: a reachable control plane answers exactly
		// this, and an unreachable one must not turn a finished key into
		// a retryable upstream failure that grace keeps serving through.
		s.recordMiss()
		s.evictOnLookup(lk.hash, e, "virtual_key_expired")
		return served{}, herr.New(ctx, domain.ErrKeyExpired, herr.M{
			"message": domain.KeyExpiredMessage,
		})

	case entrySecretEnded:
		s.recordMiss()
		s.evictOnLookup(lk.hash, e, "previous_secret_ended")
		return served{}, herr.New(ctx, domain.ErrInvalidAPIKey, nil)

	default:
		// Past hard cap: evict, then resolve fresh.
		s.recordMiss()
		s.evictOnLookup(lk.hash, e, "hard_cap_exceeded_on_lookup")
		return s.resolveFresh(ctx, lk.key, lk.hash)
	}
}

// evictOnLookup drops an entry whose lifetime ran out (past the hard cap, or
// the key's own expiration date). That is the cache's ordinary lifecycle, so
// it logs at info: what the caller is answered with next, a fresh bundle or a
// rejection, is reported by the request itself.
func (s *Service) evictOnLookup(h [64]byte, e *entry, reason string) {
	s.l1.Remove(h)
	s.logger.Info("auth_cache_hard_evict",
		zap.String("vk_id", e.bundle.VirtualKeyID),
		zap.String("reason", reason),
	)
}

// CacheLen reports how many virtual keys L1 is currently holding, so the
// gateway can publish it as a gauge.
func (s *Service) CacheLen() int { return s.l1.Len() }

func (s *Service) recordLookup() {
	if s.metrics != nil {
		s.metrics.RecordAuthCacheLookup()
	}
}

// recordHit and recordMiss stamp the one tier this cache has. The published
// metrics keep the label, so an operator dashboard built on them survives a
// second tier arriving; only the call sites are spared repeating it.
func (s *Service) recordHit() {
	if s.metrics != nil {
		s.metrics.RecordAuthCacheHit(tierL1)
	}
}

func (s *Service) recordMiss() {
	if s.metrics != nil {
		s.metrics.RecordAuthCacheMiss(tierL1)
	}
}

func (s *Service) recordStaleServe(source string) {
	if s.metrics != nil {
		s.metrics.RecordAuthCacheStaleServe(source)
	}
}

// resolveFresh calls the upstream resolver and caches the result.
// Used for cold misses; not on stale-entry refresh paths (those use
// refreshOrServeStale for the served-stale fallback).
func (s *Service) resolveFresh(ctx context.Context, key domain.PresentedKey, h [64]byte) (served, error) {
	since := s.fetchGeneration()
	start := time.Now()
	fallback := s.lastKnownFor(h)
	fetchCtx := ctx
	if fallback != nil {
		var cancel context.CancelFunc
		fetchCtx, cancel = context.WithTimeout(ctx, lastKnownFetchTimeout)
		defer cancel()
	}
	bundle, err := s.resolver.ResolveKey(fetchCtx, key)
	if err != nil {
		if fallback != nil && classifyRefreshError(err) == classTransportFailure {
			if answer := s.serveLastKnown(h, lastKnownServe{old: fallback, cause: err, since: since}); answer != nil {
				return *answer, nil
			}
		}
		s.lastKnown.Remove(h)
		s.rememberLicenseRefusal(key, h, err)
		return served{}, err
	}
	etag, cfgErr := s.populateConfig(fetchCtx, bundle)
	if cfgErr == nil {
		s.publishFetched(h, s.newEntry(bundle, etag, start), since)
		return served{bundle: bundle, authStart: start}, nil
	}
	return s.resolveFreshWithoutConfig(ctx, freshWithoutConfig{h: h, fallback: fallback, bundle: bundle, start: start, cfgErr: cfgErr, since: since})
}

// freshWithoutConfig is a resolve-key answer whose config fetch failed.
type freshWithoutConfig struct {
	h        [64]byte
	fallback *entry
	bundle   *domain.Bundle
	start    time.Time
	cfgErr   error
	since    uint64
}

// resolveFreshWithoutConfig is the tail of resolveFresh when resolve-key
// answered but the config fetch failed: reject, fall back, or fail.
func (s *Service) resolveFreshWithoutConfig(ctx context.Context, in freshWithoutConfig) (served, error) {
	h, fallback, bundle, cfgErr := in.h, in.fallback, in.bundle, in.cfgErr
	if classifyRefreshError(cfgErr) == classAuthRejection {
		// The key was deleted between resolve-key and the config fetch.
		s.lastKnown.Remove(h)
		return served{}, cfgErr
	}
	if fallback != nil {
		if answer := s.serveLastKnown(h, lastKnownServe{old: fallback, fresh: bundle, freshStart: in.start, cause: cfgErr, since: in.since}); answer != nil {
			return *answer, nil
		}
		if bundle.KeyExpired(time.Now()) {
			return served{}, herr.New(ctx, domain.ErrKeyExpired, herr.M{"message": domain.KeyExpiredMessage})
		}
	}
	// Nothing to fall back on. Cache nothing: a bundle without its config is
	// not a resolution result.
	return served{}, errConfigUnavailable(ctx, cfgErr)
}

// lastKnownFor returns the entry the change feed evicted for h when it may
// still be served, dropping it otherwise.
func (s *Service) lastKnownFor(h [64]byte) *entry {
	e, ok := s.lastKnown.Peek(h)
	if !ok {
		return nil
	}
	if !s.lastKnownUsable(e, time.Now()) {
		s.lastKnown.Remove(h)
		return nil
	}
	return e
}

// lastKnownUsable reports whether an evicted entry may be served at now: its
// config was confirmed within lastKnownMaxAge, and neither the key's own
// expiry nor the hard cap has passed.
func (s *Service) lastKnownUsable(e *entry, now time.Time) bool {
	e.mu.Lock()
	confirmedAt, hard := e.configConfirmedAt, e.hardExpiresAt
	e.mu.Unlock()
	return e.bundle != nil && !e.bundle.KeyExpired(now) && !e.bundle.SecretEnded(now) &&
		!now.After(hard) && now.Sub(confirmedAt) <= s.lastKnownMaxAge
}

// lastKnownServe is what serveLastKnown restores: the evicted entry, the
// fresh resolve-key answer when there was one, and the failure that stopped
// the refetch.
type lastKnownServe struct {
	old   *entry
	fresh *domain.Bundle
	// freshStart is when the resolve-key call behind fresh began.
	freshStart time.Time
	cause      error
	since      uint64
}

// serveLastKnown puts an evicted entry back in L1 after a failed refetch and
// returns its bundle, or nil when the entry stopped being servable while the
// refetch ran. When resolve-key answered (fresh non-nil), the fresh token, its
// expiry and its check time are kept; only the config comes from the evicted
// entry. The
// new entry carries no ETag, so the next refresh asks for the config
// outright, and its hard cap never passes lastKnownMaxAge after the last
// confirmation.
func (s *Service) serveLastKnown(h [64]byte, in lastKnownServe) *served {
	old, fresh, cause := in.old, in.fresh, in.cause
	now := time.Now()
	if !s.lastKnownUsable(old, now) {
		s.lastKnown.Remove(h)
		return nil
	}
	authStart := old.authStart()
	old.mu.Lock()
	bundle, hard := old.bundle, old.hardExpiresAt
	confirmedAt, acked := old.configConfirmedAt, old.budgetRollAckedFor
	old.mu.Unlock()

	if fresh != nil {
		if fresh.KeyExpired(now) {
			s.lastKnown.Remove(h)
			return nil
		}
		authStart = in.freshStart
		merged := *fresh
		merged.Config = bundle.Config
		merged.Credentials = bundle.Credentials
		bundle = &merged
		_, hard = entryDeadlines(bundle, s.hardGrace)
	}
	if limit := confirmedAt.Add(s.lastKnownMaxAge); limit.Before(hard) {
		hard = limit
	}
	soft := now.Add(s.softBump)
	if soft.After(hard) {
		soft = hard
	}
	restored := &entry{
		bundle:             bundle,
		softExpiresAt:      soft,
		hardExpiresAt:      hard,
		configFetchedAt:    confirmedAt,
		configConfirmedAt:  confirmedAt,
		budgetRollAckedFor: acked,
		authStartedAt:      authStart,
	}
	if !s.publishFetched(h, restored, in.since) {
		if s.revokedSince(bundle, in.since) {
			s.lastKnown.Remove(h)
			return nil
		}
		// A change that keeps the fallback landed during the refetch: serve
		// the copy without caching it, so the next request asks again.
		s.logger.Warn("auth_cache_serve_last_known",
			zap.String("vk_id", bundle.VirtualKeyID),
			zap.Bool("cached", false),
			zap.Error(cause),
		)
		return &served{bundle: bundle, authStart: authStart, stale: staleServeLastKnown, until: hard}
	}
	s.lastKnown.Remove(h)
	s.logger.Warn("auth_cache_serve_last_known",
		zap.String("vk_id", bundle.VirtualKeyID),
		zap.Duration("config_age", now.Sub(confirmedAt)),
		zap.Time("serve_until", hard),
		zap.Error(cause),
	)
	return &served{bundle: bundle, authStart: authStart, stale: staleServeLastKnown, until: hard}
}

// refreshOrServeStale tries to resolve fresh against the control plane.
// On success replaces the L1 entry. On transport-class failure bumps the
// stale entry's soft expiry by SoftBump and serves the stale bundle. On
// auth-class failure evicts the entry and returns the rejection.
func (s *Service) refreshOrServeStale(ctx context.Context, lk lookup, stale *entry) (served, error) {
	since := s.fetchGeneration()
	start := time.Now()
	h := lk.hash
	bundle, err := s.resolver.ResolveKey(ctx, lk.key)
	cls := classifyRefreshError(err)

	staleBundle, _, hardExpiresAt := stale.snapshot()
	vkID := staleBundle.VirtualKeyID

	switch cls {
	case classNone:
		etag, cfgErr := s.populateConfig(ctx, bundle)
		if classifyRefreshError(cfgErr) == classAuthRejection {
			return served{}, s.evictOnConfigRejection(h, vkID, cfgErr)
		}
		if cfgErr != nil {
			// The control plane authenticated the key but could not hand
			// over its provider config. Serving the fresh, config-less
			// bundle would surface as no_provider_configured for an org
			// whose keys are fine — treat it as a transport failure and
			// serve the stale entry's known-good credentials instead.
			return s.serveStaleAfterFailure(ctx, staleFailure{h: h, stale: stale, staleBundle: staleBundle, hardExpiresAt: hardExpiresAt, cls: cls, cause: cfgErr, authStart: start})
		}
		s.publishFetched(h, s.newEntry(bundle, etag, start), since)
		return served{bundle: bundle, authStart: start}, nil

	case classAuthRejection:
		s.l1.Remove(h)
		s.lastKnown.Remove(h)
		s.logger.Error("auth_cache_hard_evict",
			zap.String("vk_id", vkID),
			zap.String("reason", "auth_rejection"),
			zap.Error(err),
		)
		return served{}, err

	default:
		return s.serveStaleAfterFailure(ctx, staleFailure{h: h, stale: stale, staleBundle: staleBundle, hardExpiresAt: hardExpiresAt, cls: cls, cause: err, authStart: stale.authStart()})
	}
}

// evictOnConfigRejection drops a key the config endpoint says no longer
// exists, with no grace window and no fallback, and returns the rejection.
func (s *Service) evictOnConfigRejection(h [64]byte, vkID string, err error) error {
	s.l1.Remove(h)
	s.lastKnown.Remove(h)
	s.logger.Error("auth_cache_hard_evict",
		zap.String("vk_id", vkID),
		zap.String("reason", "config_rejection"),
		zap.Error(err),
	)
	return err
}

// staleFailure is a stale entry whose foreground refresh failed with cause.
type staleFailure struct {
	h             [64]byte
	stale         *entry
	staleBundle   *domain.Bundle
	hardExpiresAt time.Time
	cls           refreshErrorClass
	cause         error
	// authStart is the key confirmation time served with the stale bundle.
	authStart time.Time
}

// serveStaleAfterFailure is the transport-failure tail of refreshOrServeStale:
// bump the stale entry's soft expiry and keep serving it, or evict and fail
// once the hard grace cap is exhausted. `cause` is what stopped the refresh —
// a ResolveKey transport error or a config fetch failure after a good auth.
func (s *Service) serveStaleAfterFailure(ctx context.Context, f staleFailure) (served, error) {
	h, stale, staleBundle, hardExpiresAt, cls, cause := f.h, f.stale, f.staleBundle, f.hardExpiresAt, f.cls, f.cause
	vkID := staleBundle.VirtualKeyID
	newSoft, bumped := stale.bumpSoft(s.softBump)
	if !bumped {
		s.l1.Remove(h)
		s.logger.Error("auth_cache_hard_evict",
			zap.String("vk_id", vkID),
			zap.String("reason", "hard_cap_exceeded"),
			zap.Error(cause),
		)
		if cls == classNone {
			return served{}, errConfigUnavailable(ctx, cause)
		}
		return served{}, cause
	}
	// classNone here means the auth succeeded and the CONFIG fetch failed;
	// log that instead of a misleading "none" error class.
	classLabel := cls.String()
	if cls == classNone {
		classLabel = "config_fetch_failed"
	}
	s.logger.Warn("auth_cache_refresh_transport_failure",
		zap.String("vk_id", vkID),
		zap.Time("new_soft_expires_at", newSoft),
		zap.Duration("hard_grace_remaining", time.Until(hardExpiresAt)),
		zap.Error(cause),
	)
	s.logger.Info("auth_cache_serve_stale",
		zap.String("vk_id", vkID),
		zap.Duration("stale_for", time.Since(staleBundle.ExpiresAt)),
		zap.Duration("hard_grace_remaining", time.Until(hardExpiresAt)),
		zap.String("refresh_error_class", classLabel),
	)
	return served{bundle: staleBundle, authStart: f.authStart, stale: staleServeWhileError, until: hardExpiresAt}, nil
}

// populateConfig eagerly fetches the bundle's config and merges it into the
// bundle. A failure leaves the bundle without credentials, so callers must
// not cache or serve the bundle as-is: dispatch would answer the terminal
// no_provider_configured ("add a provider API key in Settings") for an org
// whose keys are fine, and a cached config-less bundle keeps giving that
// answer until it expires. Returns the ETag the config was served under, for
// the entry that will carry it.
//
// Unconditional on purpose: this path is materializing config for a bundle
// that has none, so "still current" would be an answer about nothing. The
// conditional request belongs to refreshConfigBackground, which already holds
// a config a 304 can confirm.
func (s *Service) populateConfig(ctx context.Context, bundle *domain.Bundle) (string, error) {
	if bundle == nil {
		return "", nil
	}
	res, err := s.configFetcher.FetchConfig(ctx, bundle.VirtualKeyID, "")
	if err != nil {
		s.logger.Warn("config_fetch_failed", zap.String("vk_id", bundle.VirtualKeyID), zap.Error(err))
		return "", err
	}
	if res.NotModified {
		// Nothing was revalidated, so there is no config behind this answer.
		// Treated as a failed fetch rather than cached as an empty one, which
		// would strip the key of every credential it has.
		err := errors.New("config fetch answered not-modified to an unconditional request")
		s.logger.Warn("config_fetch_failed", zap.String("vk_id", bundle.VirtualKeyID), zap.Error(err))
		return "", err
	}
	bundle.Config = res.Config
	bundle.Credentials = res.Config.Credentials
	return res.ETag, nil
}

// errConfigUnavailable is the fail-closed answer when the control plane
// authenticated the key but could not hand over its provider config and no
// stale entry exists to serve instead. Transport-class on purpose: the
// client should retry, not go check its provider settings.
func errConfigUnavailable(ctx context.Context, err error) error {
	return herr.New(ctx, domain.ErrAuthUpstream, herr.M{
		"message": "control plane unavailable while loading this key's provider configuration — retry shortly",
	}, err).WithRetryable(true)
}

// Start launches the background refresh loop and (when configured) the
// per-org change-feed loops that drive cache invalidation off the
// control plane's /changes stream.
func (s *Service) Start(ctx context.Context) {
	go s.loop(ctx)
	if s.changePoller != nil {
		go s.changeFeedLoop(ctx)
	}
}

// Stop signals background goroutines to exit.
func (s *Service) Stop() {
	select {
	case <-s.stopCh:
	default:
		close(s.stopCh)
	}
}

// --- Internal ---

// carryBudgetChanges marks an unpublished replacement behind when budget
// changes reached the entry it replaces after its refresh had started, since
// the figures that refresh read may predate them. It runs before publishL1:
// marking after publishing lets a reader see the replacement caught up.
func (e *entry) carryBudgetChanges(from *entry, seenAtStart uint64) *entry {
	if from.budgetChangeCount() != seenAtStart {
		e.budgetChanges = 1
	}
	return e
}

// newEntry builds the cache entry for a bundle whose config was fetched under
// configETag, without publishing it. authStartedAt is when the confirming
// control-plane call began.
func (s *Service) newEntry(bundle *domain.Bundle, configETag string, authStartedAt time.Time) *entry {
	softExpiresAt, hardExpiresAt := entryDeadlines(bundle, s.hardGrace)
	now := time.Now()
	return &entry{
		bundle:             bundle,
		softExpiresAt:      softExpiresAt,
		hardExpiresAt:      hardExpiresAt,
		configFetchedAt:    now,
		configConfirmedAt:  now,
		configETag:         configETag,
		budgetRollAckedFor: ackedBoundaryAtBuild(bundle, now),
		authStartedAt:      authStartedAt,
		lifetime:           langWatchKeyLifetime(bundle, softExpiresAt, now),
	}
}

// langWatchKeyLifetime is the token life a LangWatch key's entry renews
// against; zero, the configured threshold, for every other key.
func langWatchKeyLifetime(bundle *domain.Bundle, exp, now time.Time) time.Duration {
	if bundle == nil || !bundle.LangWatchModelsOnly {
		return 0
	}
	return exp.Sub(now)
}

// publishL1 makes stored the live entry under h and records its org for the
// change feed.
func (s *Service) publishL1(h [64]byte, stored *entry) {
	bundle := stored.bundle
	s.lastKnown.Remove(h)
	s.l1.Add(h, stored)
	// Record the bundle's org so the change-feed loop knows which orgs
	// to subscribe to. LoadOrStore is the first-write-wins shape: if
	// the org's already known, the existing cursor is preserved so we
	// don't reset to "0" and re-stream the entire history on every new
	// bundle for an existing org.
	if bundle.OrganizationID != "" {
		s.activeOrgs.LoadOrStore(bundle.OrganizationID, newOrgCursor())
	}
}

// entryDeadlines computes the two instants a cached entry lives by: the JWT
// exp it refreshes at, and the hard cap the stale-while-error grace may extend
// it to.
//
// Both are capped at the virtual key's own expiration date, and at a rotated
// key's previous-secret grace end, when the bundle carries them, because the grace window exists to cover an unreachable control
// plane and this date needs no control plane to be true. Without the cap, the
// grace is added to the JWT exp and a key that ran out keeps serving for the
// length of the window. A bundle with no date is left exactly as it was.
func entryDeadlines(bundle *domain.Bundle, hardGrace time.Duration) (soft, hard time.Time) {
	soft = bundle.ExpiresAt
	hard = bundle.ExpiresAt.Add(hardGrace)
	// A LangWatch key gets no stale grace: its revocation must hold within the minute.
	if bundle.LangWatchModelsOnly {
		hard = soft
	}
	until := bundle.ServesUntil()
	if until.IsZero() {
		return soft, hard
	}
	if soft.After(until) {
		soft = until
	}
	if hard.After(until) {
		hard = until
	}
	return soft, hard
}

// changeFeedLoop drives the per-org cache invalidation: long-polls the
// control plane's /changes endpoint for each known org, then evicts
// affected L1 entries on each event kind.
//
// Errors are logged and the loop continues; the long poll already
// embeds its own short pause server-side so a transient control-plane
// blip just produces a few quick retry passes here, not a tight spin.
func (s *Service) changeFeedLoop(ctx context.Context) {
	// One long-poll loop per active org, so a revoke reaches the cache in one
	// poll's time however many orgs this node serves.
	started := map[string]bool{}
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	for {
		s.activeOrgs.Range(func(key, value any) bool {
			orgID, _ := key.(string)
			cursor, _ := value.(*orgCursor)
			if !started[orgID] {
				started[orgID] = true
				go s.orgChangeFeedLoop(ctx, orgID, cursor)
			}
			return true
		})
		select {
		case <-ctx.Done():
			return
		case <-s.stopCh:
			return
		case <-tick.C:
		}
	}
}

// orgChangeFeedLoop long-polls one org's change feed until the service stops.
// The cursor is touched only by this goroutine.
func (s *Service) orgChangeFeedLoop(ctx context.Context, orgID string, cursor *orgCursor) {
	for !s.isStopping(ctx) {
		err := s.pollOrgChanges(ctx, orgID, cursor)
		if err == nil {
			continue
		}
		s.logger.Warn("change_feed_poll_failed",
			zap.String("organization_id", orgID),
			zap.Error(err),
		)
		// Pause so a down control plane is not polled in a tight loop.
		if !s.waitUnlessStopping(ctx, 2*time.Second) {
			return
		}
	}
}

// pollOrgChanges runs one long poll for an org and applies what it returns.
// A page's denials stay pending while it is applied, and past it while it is
// full (a replay or a reconnect), until a shorter page or an empty poll ends
// the backlog: a later event may still re-enable the key.
func (s *Service) pollOrgChanges(ctx context.Context, orgID string, cursor *orgCursor) error {
	changes, nextRev, err := s.changePoller.PollChanges(ctx, orgID, cursor.since)
	if err != nil {
		return err
	}
	backlog := len(changes) >= changeFeedPageSize
	for _, ch := range changes {
		if deniesKey(ch.Kind) && ch.VirtualKeyID != "" {
			cursor.notePending(ch.VirtualKeyID)
		}
		s.applyFeedChange(orgID, ch, true)
	}
	if !backlog && len(cursor.pending) > 0 {
		s.promotePending(cursor.pending)
		cursor.pending = nil
	}
	if nextRev != "" {
		cursor.since = nextRev
	}
	cursor.polledAt.Store(monoStamp(0))
	return nil
}

// notePending records a key denied from a change-feed page.
func (c *orgCursor) notePending(vkID string) {
	if c.pending == nil {
		c.pending = map[string]struct{}{}
	}
	c.pending[vkID] = struct{}{}
}

// isStopping reports, without blocking, whether the service is shutting down.
func (s *Service) isStopping(ctx context.Context) bool {
	select {
	case <-ctx.Done():
		return true
	case <-s.stopCh:
		return true
	default:
		return false
	}
}

// waitUnlessStopping waits for d and reports false if the service stops first.
func (s *Service) waitUnlessStopping(ctx context.Context, d time.Duration) bool {
	select {
	case <-ctx.Done():
		return false
	case <-s.stopCh:
		return false
	case <-time.After(d):
		return true
	}
}

// applyChange is the cache-invalidation switchboard. Each kind walks L1
// once with a kind-specific predicate and removes matching entries; the
// next request for those VKs takes a cold miss and re-resolves with the
// fresh control-plane state. BUDGET_UPDATED marks instead of removing.
//
// The evict reason is the lowercased change kind, so an operator reading
// auth_cache_change_evict sees which mutation caused it. Hardcoding one
// label per branch collapsed distinct kinds onto one word, and a delete
// that logs "updated" is worse than no label at all.
func (s *Service) applyChange(organizationID string, ch CacheChange) {
	s.applyFeedChange(organizationID, ch, false)
}

// applyFeedChange is applyChange for an event read from a change-feed page
// when pending is set: its denial is pending (revocation.go, denyPending).
func (s *Service) applyFeedChange(organizationID string, ch CacheChange, pending bool) {
	keepLastKnown := !revokesKey(ch.Kind)
	// Deny before evicting: a refresh racing this event either finds the
	// denial when its answer is gated, or is evicted below.
	s.applyDenial(ch, pending)
	switch ch.Kind {
	case ChangeKindProviderBindingUpdated:
		s.evictForProvider(organizationID, ch, keepLastKnown)
	case ChangeKindBudgetUpdated:
		// Every debit emits this, so evicting would put a control-plane round
		// trip in front of the project's next request. The cached bundle keeps
		// serving and the next request refreshes it in the background.
		match, target := budgetChangeMatch(organizationID, ch)
		s.markBudgetChangedWhere(match, evictScope{reason: evictReason(ch.Kind), target: target, guard: []string{budgetGuard(organizationID, ch)}})
	case ChangeKindBudgetCreated, ChangeKindBudgetDeleted:
		match, target := budgetChangeMatch(organizationID, ch)
		s.evictWhere(match, evictScope{reason: evictReason(ch.Kind), target: target, keepLastKnown: keepLastKnown, guard: []string{budgetGuard(organizationID, ch)}})
	case ChangeKindVirtualKeyConfigUpdate, ChangeKindVirtualKeyRotated, ChangeKindVirtualKeyRevoked,
		ChangeKindVirtualKeyDisabled, ChangeKindVirtualKeyEnabled:
		if ch.VirtualKeyID == "" {
			return
		}
		s.evictWhere(func(b *domain.Bundle) bool {
			return b.VirtualKeyID == ch.VirtualKeyID
		}, evictScope{reason: evictReason(ch.Kind), target: ch.VirtualKeyID, keepLastKnown: keepLastKnown, guard: []string{keyScope(ch.VirtualKeyID)}})
	case ChangeKindRoutingPolicyUpdated, ChangeKindRoutingPolicyDeleted:
		// A bundle carries the resolved routing mode and chain, not the id
		// of the policy they came from, so there is nothing finer than the
		// organization to key on. Same shape as a budget change with no
		// project.
		s.evictWhere(func(b *domain.Bundle) bool {
			return b.OrganizationID == organizationID
		}, evictScope{reason: evictReason(ch.Kind), target: organizationID, keepLastKnown: keepLastKnown, guard: []string{orgScope(organizationID)}})
	case ChangeKindCacheRuleCreated, ChangeKindCacheRuleUpdated, ChangeKindCacheRuleDeleted:
		// Cache rules are org-scoped and baked into every bundle as a
		// pre-sorted array, with no rule id left on the bundle to join on.
		s.evictWhere(func(b *domain.Bundle) bool {
			return b.OrganizationID == organizationID
		}, evictScope{reason: evictReason(ch.Kind), target: organizationID, keepLastKnown: keepLastKnown, guard: []string{orgScope(organizationID)}})
	case ChangeKindA2ATargetCreated, ChangeKindA2ATargetUpdated, ChangeKindA2ATargetDeleted:
		// A2A targets ride every bundle of the organization (org-wide and
		// project ones alike). The block switch must reach callers now, so a
		// failed refetch never falls back to the bundle that still allowed it.
		s.evictWhere(func(b *domain.Bundle) bool {
			return b.OrganizationID == organizationID
		}, evictScope{reason: evictReason(ch.Kind), target: organizationID, keepLastKnown: false, guard: []string{orgScope(organizationID)}})
	case ChangeKindVirtualKeyCreated:
		// Nothing to evict: a key nobody has resolved yet is in no cache, on
		// this node or any other. Named rather than left to the default so a
		// routine event does not arrive as a warning and bury the kinds an
		// operator actually needs to see.
	default:
		// The cases above are every kind this build knows about, acted on or
		// deliberately ignored, and the control plane is free to emit others.
		// Dropping one is often correct, but dropping one silently is how
		// CACHE_RULE_* went unhandled from the day it shipped: the control
		// plane emitted it, nothing here named it, and the documented
		// behavior simply did not happen. Saying so leaves the next one an
		// hour of log reading rather than a bug report about staleness.
		s.logger.Warn("auth_cache_change_unhandled",
			zap.String("kind", ch.Kind),
			zap.String("organization_id", organizationID),
		)
	}
}

// evictForProvider evicts the bundles a provider change reaches.
func (s *Service) evictForProvider(organizationID string, ch CacheChange, keepLastKnown bool) {
	// The control plane emits ModelProvider.id. Config materialization puts
	// that same ID in Credential.ID; ProviderID is only the provider type
	// (for example "openai") and is not a cache invalidation join key.
	//
	// Matching on the id alone only reaches bundles that already carry
	// the provider. A provider that was just created, enabled, or granted
	// a wider scope is in no bundle yet, yet it can join the chain of any
	// key in its organization, so every bundle of the polled organization
	// is evicted too. Without that, a key keeps answering
	// model_provider_not_bound for the new provider until the 60 second
	// ETag revalidation catches up.
	if ch.ModelProviderID == "" {
		return
	}
	s.evictWhere(func(b *domain.Bundle) bool {
		if organizationID != "" && b.OrganizationID == organizationID {
			return true
		}
		for _, c := range b.Config.Credentials {
			if c.ID == ch.ModelProviderID {
				return true
			}
		}
		return false
	}, evictScope{reason: evictReason(ch.Kind), target: ch.ModelProviderID, keepLastKnown: keepLastKnown, guard: providerGuard(organizationID, ch.ModelProviderID)})
}

// applyDenial records or lifts the denial a key event carries.
func (s *Service) applyDenial(ch CacheChange, pending bool) {
	switch {
	case ch.VirtualKeyID == "":
	case ch.Kind == ChangeKindVirtualKeyEnabled:
		s.clearDenial(ch.VirtualKeyID, "re_enable")
	case deniesKey(ch.Kind) && pending:
		s.denyPending(ch.VirtualKeyID, ch.Kind)
	case deniesKey(ch.Kind):
		s.deny(ch.VirtualKeyID, ch.Kind)
	}
}

// budgetChangeMatch selects the bundles a budget change reaches. Only
// project-scoped creates and debits carry project_id; every other budget
// change reaches the polled organization rather than leaving a stale budget
// enforced until TTL.
func budgetChangeMatch(organizationID string, ch CacheChange) (func(*domain.Bundle) bool, string) {
	if ch.ProjectID != "" {
		return func(b *domain.Bundle) bool { return b.ProjectID == ch.ProjectID }, ch.ProjectID
	}
	return func(b *domain.Bundle) bool { return b.OrganizationID == organizationID }, organizationID
}

// budgetGuard is the identity a budget change reaches, matching budgetChangeMatch.
func budgetGuard(organizationID string, ch CacheChange) string {
	if ch.ProjectID != "" {
		return projectScope(ch.ProjectID)
	}
	return orgScope(organizationID)
}

// providerGuard is the identities a provider change reaches: the credential
// and, when known, every bundle of the polled organization.
func providerGuard(organizationID, providerID string) []string {
	if organizationID == "" {
		return []string{credentialScope(providerID)}
	}
	return []string{credentialScope(providerID), orgScope(organizationID)}
}

// markBudgetChangedWhere marks every L1 entry whose bundle matches as behind
// on spend, without removing any. Peek for the same reason as evictWhere.
func (s *Service) markBudgetChangedWhere(match func(*domain.Bundle) bool, scope evictScope) {
	s.recordInvalidation(invalidation{keys: scope.guard, budgetOnly: true}, func() { s.markMatching(match, scope.reason, scope.target) })
}

// markMatching is the L1 walk of markBudgetChangedWhere, run under the
// invalidation lock.
func (s *Service) markMatching(match func(*domain.Bundle) bool, reason, target string) {
	marked := 0
	for _, h := range s.l1.Keys() {
		e, ok := s.l1.Peek(h)
		if !ok || !match(e.bundle) {
			continue
		}
		e.markBudgetChanged()
		marked++
	}
	if marked == 0 {
		return
	}
	s.logger.Debug("auth_cache_change_refresh_pending",
		zap.String("reason", reason),
		zap.String("target", target),
		zap.Int("marked", marked),
	)
}

// revokesKey reports whether a change kind makes the key itself unusable, in
// which case the evicted entry must not survive as an outage fallback.
func revokesKey(kind string) bool {
	switch kind {
	case ChangeKindVirtualKeyRevoked, ChangeKindVirtualKeyDisabled, ChangeKindVirtualKeyRotated:
		return true
	default:
		return false
	}
}

// deniesKey reports whether a change kind refuses the key id outright. A
// rotation keeps the old secret valid through its grace period, so it only
// drops the fallback (revokesKey) and leaves the decision to the control plane.
func deniesKey(kind string) bool {
	return kind == ChangeKindVirtualKeyRevoked || kind == ChangeKindVirtualKeyDisabled
}

// evictReason turns a change kind into the label its eviction is logged
// under. One transformation in one place, so every kind reads the same way in
// auth_cache_change_evict and none of them can drift into a hand-written word
// that no longer matches the event.
func evictReason(kind string) string {
	return strings.ToLower(kind)
}

// evictWhere walks the L1 LRU once and removes every entry whose bundle
// matches the predicate. O(N) over LRUSize per call: acceptable for 10k-ish
// caches and the low frequency of admin mutations.
//
// Peek, not Get: the scan reads the whole cache, and Get takes the
// exclusive lock and promotes what it reads. That queues every in-flight
// request behind the scan once per entry, and it drags keys the
// scan merely looked at ahead of keys real traffic touched after the
// Keys() snapshot, so the next size eviction picks the wrong victim. Peek
// takes the shared lock and leaves recency to the request path, the same
// reason refreshConfigBackground uses it.
//
// keepLastKnown sets the evicted entries aside as the outage fallback; a key
// the change made unusable passes false, which also drops any fallback held.
func (s *Service) evictWhere(match func(*domain.Bundle) bool, scope evictScope) {
	s.recordInvalidation(invalidation{keys: scope.guard, revokes: !scope.keepLastKnown}, func() { s.evictMatching(match, scope) })
}

// evictMatching is the L1 walk of evictWhere, run under the invalidation lock.
func (s *Service) evictMatching(match func(*domain.Bundle) bool, scope evictScope) {
	keepLastKnown, reason, target := scope.keepLastKnown, scope.reason, scope.target
	evicted := 0
	for _, h := range s.l1.Keys() {
		e, ok := s.l1.Peek(h)
		if !ok || !match(e.bundle) {
			continue
		}
		s.l1.Remove(h)
		s.lastKnown.Remove(h)
		if keepLastKnown {
			s.lastKnown.Add(h, e)
		}
		evicted++
	}
	if !keepLastKnown {
		s.dropLastKnownWhere(match)
	}
	if evicted == 0 {
		return
	}
	s.logger.Info("auth_cache_change_evict",
		zap.String("reason", reason),
		zap.String("target", target),
		zap.Int("evicted", evicted),
	)
}

// evictScope names an eviction for the log (reason, target) and says whether
// the evicted entries stay as an outage fallback.
type evictScope struct {
	reason        string
	target        string
	keepLastKnown bool
	// guard names the identities the event reaches; none means every bundle.
	guard []string
}

// dropLastKnownWhere discards every outage fallback whose bundle matches.
func (s *Service) dropLastKnownWhere(match func(*domain.Bundle) bool) {
	for _, h := range s.lastKnown.Keys() {
		if e, ok := s.lastKnown.Peek(h); ok && match(e.bundle) {
			s.lastKnown.Remove(h)
		}
	}
}

// refreshBackground is the near-soft-expiry proactive refresh: fires
// fire-and-forget when the entry has less than RefreshThreshold left
// before softExpiresAt. Same classification as foreground:
// AuthRejection evicts; TransportFailure bumps the existing entry.
func (s *Service) refreshBackground(key domain.PresentedKey, h [64]byte, started *entry) {
	defer started.endAuthRefresh()
	since := s.fetchGeneration()
	start := time.Now()
	budgetChangesAtStart := started.budgetChangeCount()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	bundle, err := s.resolver.ResolveKey(ctx, key)
	cls := classifyRefreshError(err)

	switch cls {
	case classNone:
		etag, cfgErr := s.populateConfig(ctx, bundle)
		if classifyRefreshError(cfgErr) == classAuthRejection {
			_ = s.evictOnConfigRejection(h, bundle.VirtualKeyID, cfgErr)
			return
		}
		if cfgErr != nil {
			// Keep the existing entry serving its known-good credentials.
			// Replacing it with a config-less bundle would proactively
			// poison a perfectly healthy cache entry into answering
			// no_provider_configured until expiry.
			s.bumpEntryAfterTransportFailure(h, cfgErr)
			return
		}
		// Same guard as refreshConfigBackground: an entry evicted or replaced
		// while the refresh was in flight stays gone.
		if cur, ok := s.l1.Peek(h); !ok || cur != started {
			s.logger.Debug("auth_cache_refresh_dropped_stale", zap.String("vk_id", bundle.VirtualKeyID))
			return
		}
		s.publishFetched(h, s.newEntry(bundle, etag, start).carryBudgetChanges(started, budgetChangesAtStart), since)
		s.logger.Debug("auth_cache_refresh_success", zap.String("vk_id", bundle.VirtualKeyID))

	case classAuthRejection:
		var vkID string
		if e, ok := s.l1.Get(h); ok {
			vkID = e.bundle.VirtualKeyID
		}
		s.l1.Remove(h)
		s.lastKnown.Remove(h)
		s.logger.Error("auth_cache_hard_evict",
			zap.String("vk_id", vkID),
			zap.String("reason", "auth_rejection_async"),
			zap.Error(err),
		)

	default:
		s.bumpEntryAfterTransportFailure(h, err)
	}
}

// bumpEntryAfterTransportFailure extends the soft expiry of an existing L1
// entry after a background refresh failed for transport-class reasons (the
// resolve call itself, or the config fetch after a good auth), keeping the
// entry serving instead of letting it lapse.
func (s *Service) bumpEntryAfterTransportFailure(h [64]byte, cause error) {
	e, ok := s.l1.Get(h)
	if !ok {
		return
	}
	newSoft, bumped := e.bumpSoft(s.softBump)
	if !bumped {
		return
	}
	_, _, hardExpiresAt := e.snapshot()
	s.logger.Warn("auth_cache_refresh_transport_failure",
		zap.String("vk_id", e.bundle.VirtualKeyID),
		zap.Time("new_soft_expires_at", newSoft),
		zap.Duration("hard_grace_remaining", time.Until(hardExpiresAt)),
		zap.Error(cause),
	)
}

// refreshConfigBackground re-fetches only the bundle's config (not auth)
// when it crosses ConfigTTL. On success the entry is replaced with a
// shallow bundle copy carrying the fresh config — the entry's bundle
// pointer stays immutable, so in-flight requests holding the old bundle
// are unaffected. On failure the stale config keeps serving and the next
// attempt waits a full TTL (endConfigRefresh stamps configFetchedAt).
//
// This is the safety net rather than the propagation path: the change feed
// already evicts on the mutations that emit events, and this bounds staleness
// for the ones that do not. Which is exactly why it revalidates instead of
// re-downloading. Most of the time it fires, nothing about the key has
// changed, and the conditional request turns a full config materialization
// into a 304 the control plane answers from the key's revision.
//
// The exception is a rolled budget period, where refreshConfigETag drops the
// token so the fetch cannot come back 304 — nothing the token is built from
// moves when a period ends, and the spend figures have to move.
//
// It bounds the staleness of the key's own expiration date by the same TTL. The
// date arrives on the config response as well as on the token, so an admin who
// shortens it is followed within one TTL even while the change feed is
// unavailable, and one who extends it stops a request being refused at a
// boundary the control plane has already moved. The token claim stays the
// mint-time floor underneath: a control plane the gateway cannot reach at all
// leaves the last known date in force and the key still stops at it.
func (s *Service) refreshConfigBackground(h [64]byte, e *entry) {
	defer e.endConfigRefresh()

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()

	since := s.fetchGeneration()
	stale, _, _ := e.snapshot()
	budgetChangesAtStart := e.budgetChangeCount()
	res, err := s.configFetcher.FetchConfig(ctx, stale.VirtualKeyID, e.refreshConfigETag())
	if err != nil {
		s.logger.Warn("config_ttl_refresh_failed",
			zap.String("vk_id", stale.VirtualKeyID),
			zap.Error(err),
		)
		return
	}
	if res.NotModified {
		// The config this entry carries is still the current one, so there is
		// nothing to swap in. The deferred endConfigRefresh restarts the
		// staleness clock, which is what a confirmation is worth: the entry
		// was just checked against the control plane, not merely tolerated.
		e.mu.Lock()
		e.configConfirmedAt = time.Now()
		e.mu.Unlock()
		s.logger.Debug("config_ttl_refresh_not_modified", zap.String("vk_id", stale.VirtualKeyID))
		return
	}

	fresh := *stale
	fresh.Config = res.Config
	fresh.Credentials = res.Config.Credentials
	// The key's own end date moves in both directions here, and publishL1 rebuilds
	// both deadlines from it. A response that says nothing about expiry comes
	// from a control plane older than the field, so the copied date stands: an
	// absent field read as "no date" would lift the cap off a key whose token
	// says it expires.
	if res.VirtualKeyExpiryKnown {
		fresh.VirtualKeyExpiresAt = res.VirtualKeyExpiresAt
	}

	// Guard against resurrecting an entry that another path evicted or
	// replaced while FetchConfig was in flight: a change-feed eviction
	// (VK/provider updated or revoked), an async auth rejection, or a
	// foreground auth refresh that swapped in a newer bundle. If the live L1
	// entry for h is no longer the one we started from, drop this result
	// instead of writing a stale (possibly revoked) bundle back into L1.
	// Peek avoids perturbing LRU recency from this background goroutine.
	if cur, ok := s.l1.Peek(h); !ok || cur != e {
		s.logger.Debug("config_ttl_refresh_dropped_stale",
			zap.String("vk_id", stale.VirtualKeyID),
		)
		return
	}
	// A key disabled or revoked while this pod missed the event: drop every
	// cached copy so the next request asks the control plane and gets its 403.
	if res.KeyInactive {
		s.l1.Remove(h)
		s.lastKnown.Remove(h)
		s.logger.Warn("auth_cache_hard_evict",
			zap.String("vk_id", stale.VirtualKeyID),
			zap.String("reason", "config_key_inactive"),
		)
		return
	}
	s.publishFetched(h, s.newEntry(&fresh, res.ETag, e.authStart()).carryBudgetChanges(e, budgetChangesAtStart), since)
	s.logger.Debug("config_ttl_refresh_success", zap.String("vk_id", stale.VirtualKeyID))
}

func (s *Service) loop(ctx context.Context) {
	t := time.NewTicker(60 * time.Second)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-s.stopCh:
			return
		case <-t.C:
			// Entries near expiry refresh on next request hit
		}
	}
}

// hashKey is the cache key of a presented credential. A virtual key hashes as
// the token alone. A license token hashes together with the install that
// presented it, so an entry cached for one install cannot be hit by another.
// The separator cannot occur in either part.
func hashKey(key domain.PresentedKey) [64]byte {
	raw := key.Token
	if key.InstanceID != "" {
		raw += "\x00" + key.InstanceID
	}
	sum := sha256.Sum256([]byte(raw))
	var dst [64]byte
	hex.Encode(dst[:], sum[:])
	return dst
}
