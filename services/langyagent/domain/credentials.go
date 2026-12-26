package domain

import (
	"crypto/sha256"
	"encoding/hex"
	"net/url"
	"regexp"
	"sort"
	"strings"
)

// Credentials is the per-conversation auth bundle the control plane sends in
// each /chat request. They are NEVER persisted — they live in the worker
// subprocess's env for the lifetime of the worker, and die with it. This is a
// pure value object: the workerpool adapter injects it into the subprocess
// env, and the httpapi adapter decodes it off the wire.
type Credentials struct {
	// ProjectID and ActorUserID bind an in-memory worker to the principal that
	// activated it. They are transport metadata, never forwarded as credentials.
	ProjectID   string `json:"-"`
	ActorUserID string `json:"-"`
	// LangwatchAPIKey is deliberately NOT `validate:"required"`.
	//
	// The control plane probes us before a turn and, when we already have a live
	// worker with the right capabilities, sends NO key at all — because a reused
	// worker keeps the key it booted with (it lives in the subprocess env; see
	// worker.go) and any key sent alongside a reuse would be minted, discarded
	// unread, and left valid for hours. Requiring it here would reject exactly the
	// requests we are trying to make cheap.
	//
	// The mandatory-ness moved to where it is actually true: a SPAWN needs a key.
	// Acquire enforces that and answers ErrCredentialsRequired when a spawn is
	// needed and no key came with the request, which the control plane resolves by
	// minting once and retrying. See `Spawnable`.
	LangwatchAPIKey string `json:"langwatchApiKey,omitempty"`
	// LangwatchAPIKeyID names the key WITHOUT granting anything: it is the handle
	// we hand back to the control plane when the worker dies so it can revoke the
	// key. We can revoke, and only revoke — we can never ask for a key to be
	// minted. That keeps the trust boundary where it was: the manager holds keys
	// it was given, and the worst a compromised manager can do with this handle is
	// destroy its own access.
	LangwatchAPIKeyID string `json:"langwatchApiKeyId,omitempty"`
	LLMVirtualKey     string `json:"llmVirtualKey"               validate:"required"`
	GatewayBaseURL    string `json:"gatewayBaseUrl"              validate:"required"`
	LangwatchEndpoint string `json:"langwatchEndpoint"           validate:"required"`
	Model             string `json:"model,omitempty"`
	GithubToken       string `json:"githubToken,omitempty"`
	GithubLogin       string `json:"githubLogin,omitempty"`
	// GithubRepoScope is the minted installation token's repository/permission
	// scope key. Folded into the worker signature (see SignatureOf via the github
	// capability's SignatureKey) so a scope change recycles the worker rather than
	// reusing a token scoped to different repositories.
	GithubRepoScope string `json:"githubRepoScopeKey,omitempty"`
	// EgressAllowlist is the project's per-project Langy egress allow-list
	// (ADR-076 rung 2), resolved by the control plane's
	// LangyCredentialService.getEgressAllowlist and threaded through this
	// envelope. The *presence* of the list is the mode: nil/empty ⇒ the egress
	// adapter watches but blocks nothing; non-empty ⇒ the adapter restricts
	// outbound to floor ∪ this list. Bound at worker spawn — a change recycles
	// the worker (see SignatureOf) so a live worker never runs a stale policy.
	EgressAllowlist []string `json:"egressAllowlist,omitempty"`
	// OrganizationID is the organization the project belongs to. Carried purely
	// so the mirror lane (ADR-061) can stamp the SOURCE tenant on its copy for
	// per-customer attribution; NOT a credential and NOT folded into the worker
	// signature (it never changes for a project). Absent on the customer path.
	OrganizationID string `json:"organizationId,omitempty"`
	// MirrorTier is the ADR-061 mirror fidelity the control plane resolved for
	// this turn's organization ("content" | "structural" | "skip"). It rides the
	// envelope exactly like EgressAllowlist and is folded into the worker
	// signature (see SignatureOf), so a policy change recycles the worker and the
	// relay re-registers with the new tier rather than mirroring a live worker's
	// turns under a stale one. Empty ⇒ skip (fail-safe: an unset policy mirrors
	// nothing).
	MirrorTier string `json:"mirrorTier,omitempty"`
	// DisabledSkillIds are the skill ids the control plane has flag-gated off
	// for this project/user, resolved once over the full skill catalog by
	// langy-turn.service.ts. Folded into the worker signature (see
	// SignatureOf) so a flag flip recycles the worker rather than reusing one
	// still hiding (or still offering) the wrong set. Threaded to the
	// pi adapter, which denies the model access to these skills.
	DisabledSkillIds []string `json:"disabledSkillIds,omitempty"`
	// LangwatchKeyRole says whose authority LangwatchAPIKey carries: "person",
	// "read_only" or "team" (ADR-232 decision 8). Never a secret. Folded into the
	// worker signature, so a turn never runs on a worker booted with another role's key.
	LangwatchKeyRole string `json:"langwatchKeyRole,omitempty"`
	// StartedByAPIKeyID names the API key that started the turn, which LangwatchAPIKey
	// descends from; empty for a turn started in the app. Never a secret. Folded into the
	// worker signature, so a worker's key only ever serves turns with the same starter.
	StartedByAPIKeyID string `json:"startedByApiKeyId,omitempty"`
}

// MirrorTier is the fidelity of the ADR-061 mirror copy, resolved per
// organization by the control plane and threaded through the credentials
// envelope. A closed vocabulary; anything unrecognized normalises to skip.
type MirrorTier string

const (
	// MirrorTierContent carries the full turn INCLUDING content (prompts,
	// completions, tool payloads). The v1 default.
	MirrorTierContent MirrorTier = "content"
	// MirrorTierStructural carries the full operational shape but no content.
	MirrorTierStructural MirrorTier = "structural"
	// MirrorTierSkip mirrors nothing.
	MirrorTierSkip MirrorTier = "skip"
)

// NormalizeMirrorTier maps an envelope value to a known tier. An empty or
// unrecognized value normalises to skip, fail-safe: a version skew (a manager
// with a mirror configured but a control plane not yet sending the tier) never
// leaks a turn LangWatch was not told it could see.
func NormalizeMirrorTier(v string) MirrorTier {
	switch MirrorTier(v) {
	case MirrorTierContent:
		return MirrorTierContent
	case MirrorTierStructural:
		return MirrorTierStructural
	default:
		return MirrorTierSkip
	}
}

// Spawnable reports whether these credentials can boot a NEW worker — i.e. a
// LangWatch key actually came with them.
//
// Reuse and spawn have different needs and this is the seam between them: a
// reuse legitimately arrives with no key (the live worker already has one in its
// env), whereas a spawn without a key would produce a worker that cannot call
// LangWatch at all. Rather than let that worker boot broken, Acquire refuses with
// ErrCredentialsRequired and the control plane mints and retries. A blank key
// counts as none: it would boot a CLI that tells the user to log in.
func (c Credentials) Spawnable() bool {
	return strings.TrimSpace(c.LangwatchAPIKey) != ""
}

// CredentialSignature is a stable fingerprint of the credential capabilities a
// worker was spawned with. A worker whose capability set has changed since
// spawn (model swap, GH token added/removed) cannot be reused — reusing would
// mean:
//   - A worker that got a GH_TOKEN at spawn keeps it across later turns where
//     the control plane denied the daily PR cap (token's still in the
//     subprocess env; the model can still call `gh pr create`).
//   - A user switching the model picker mid-conversation appears to succeed but
//     execution stays on the originally-spawned model because setupWorkerHome
//     only ran once.
//
// The signature is compared on every reuse; mismatch → kill + respawn.
type CredentialSignature struct {
	ProjectID   string
	ActorUserID string
	Model       string
	// Capabilities is a canonical fingerprint (sorted + newline-joined) of the
	// worker's ACTIVE capability keys (app.Capability.SignatureKey — GitHub is the
	// only one today). A capability added or removed since spawn changes this and
	// forces a respawn: a worker keeps a capability's secret in its subprocess env,
	// so reusing it for a turn without that capability would leak access, and one
	// with it would run crippled. A string (not a slice) keeps CredentialSignature
	// comparable with ==. The keys encode presence, never the secret.
	Capabilities string
	// EgressAllowlist is a canonical fingerprint (sorted + newline-joined) of
	// the project's egress allow-list (ADR-076). Folding it in means a policy
	// change (the customer edits the list) recycles the worker on its next turn
	// — the egress adapter is rebuilt with the new list, so a live worker is
	// never left running under the old policy. A string (not the []string
	// itself) keeps CredentialSignature comparable with ==.
	EgressAllowlist string
	// MirrorTier is the resolved ADR-061 mirror fidelity ("content" |
	// "structural" | "skip"). Folded in for the same reason as EgressAllowlist:
	// a tier change (the control plane restricts an organization) recycles the
	// worker so the relay re-registers with the new tier, rather than mirroring
	// a live worker's remaining turns under the policy it booted with.
	MirrorTier string
	// DisabledSkillIds is a canonical fingerprint (sorted + newline-joined,
	// via canonicalStrings) of the flag-gated-off skill ids for this
	// project/user. Folded in for the same reason as EgressAllowlist: a flag
	// flip changes what the worker must hide, so it must recycle rather than
	// keep running under the set it booted with.
	DisabledSkillIds string
	// LLMVirtualKeyHash is the SHA-256 hex of the gateway virtual key the worker
	// booted with, never the key. The control plane replaces a project's revoked
	// key; folding the hash in recycles a worker still holding the dead one.
	LLMVirtualKeyHash string
	// LangwatchKeyRole is the role of the LangWatch key the worker booted with
	// (Credentials.LangwatchKeyRole). The key lives in the worker's env from spawn,
	// so a team or read-only turn must never reuse a worker holding a person's key.
	LangwatchKeyRole string
	// StartedByAPIKeyID is the API key that started the turn the worker booted for
	// (Credentials.StartedByAPIKeyID), empty when the app did.
	StartedByAPIKeyID string
}

// WithStartedByAPIKeyID binds the signature to what started the turn. An empty id
// is compared as is: it means the app, never "any starter".
func (s CredentialSignature) WithStartedByAPIKeyID(apiKeyID string) CredentialSignature {
	s.StartedByAPIKeyID = apiKeyID
	return s
}

// WithLangwatchKeyRole binds the signature to the role of the worker's LangWatch
// key. Unlike the virtual key hash, an empty role is compared as is: a probe that
// names no role misses rather than matching a worker of any role.
func (s CredentialSignature) WithLangwatchKeyRole(role string) CredentialSignature {
	s.LangwatchKeyRole = role
	return s
}

// WithLLMVirtualKeyHash binds the signature to one gateway virtual key. The
// spawn path passes LLMVirtualKeyHash(creds.LLMVirtualKey); the probe passes
// the hash the control plane sent, so neither side puts the key on the wire twice.
func (s CredentialSignature) WithLLMVirtualKeyHash(hash string) CredentialSignature {
	s.LLMVirtualKeyHash = hash
	return s
}

// MatchesProbe reports whether a worker booted with s answers the probe p. A probe
// with no virtual key hash comes from a control plane that predates the hash, so
// the hash is left out of the comparison rather than read as a miss on every turn.
func (s CredentialSignature) MatchesProbe(p CredentialSignature) bool {
	if p.LLMVirtualKeyHash == "" {
		p.LLMVirtualKeyHash = s.LLMVirtualKeyHash
	}
	return s == p
}

// LLMVirtualKeyHash is the SHA-256 hex digest the control plane also computes
// for the probe. Empty in, empty out.
func LLMVirtualKeyHash(key string) string {
	if key == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(key))
	return hex.EncodeToString(sum[:])
}

// SignatureOf derives the comparable signature from the parts that must match for
// a worker to be reused: the model, the egress allow-list, and the active
// capability keys (built by app.SignatureKeys from the capability set). Both the
// spawn path and the read-only probe path build the signature through here, so the
// canonicalisation lives in ONE place and the two can never compute subtly
// different signatures. capabilityKeys carries only capability PRESENCE, never a
// secret, which is why the probe can supply it from a boolean.
func SignatureOf(projectID, actorUserID, model string, egressAllowlist, capabilityKeys, disabledSkillIds []string, mirrorTier string) CredentialSignature {
	return CredentialSignature{
		ProjectID:       projectID,
		ActorUserID:     actorUserID,
		Model:           model,
		Capabilities:    canonicalStrings(capabilityKeys),
		EgressAllowlist: canonicalEgressAllowlist(egressAllowlist),
		// Canonicalised through NormalizeMirrorTier so an empty envelope and an
		// explicit "skip" produce the SAME signature — they mean the same thing
		// (no mirror), and must not spuriously recycle a worker between them.
		MirrorTier: string(NormalizeMirrorTier(mirrorTier)),
		// A flag flip changes DisabledSkillIds' canonical fingerprint, which
		// recycles the worker the same way an EgressAllowlist edit does.
		DisabledSkillIds: canonicalStrings(disabledSkillIds),
	}
}

// canonicalStrings sorts + newline-joins a key list into an order-independent,
// ==-comparable fingerprint. Empty in → empty string.
func canonicalStrings(keys []string) string {
	if len(keys) == 0 {
		return ""
	}
	sorted := append([]string(nil), keys...)
	sort.Strings(sorted)
	return strings.Join(sorted, "\n")
}

// hostPatternPattern validates a normalised egress allow-list entry: an
// optional single "*." wildcard prefix, then dot-separated [a-z0-9-] labels.
// Mirrors the control plane's egressHostPatternSchema
// (LangyCredentialService.ts) so the Go and TS validators agree on what a host
// pattern is.
var hostPatternPattern = regexp.MustCompile(`^(\*\.)?([a-z0-9-]+\.)*[a-z0-9-]+$`)

// canonicalEgressAllowlist normalises an allow-list into an order-independent,
// case-insensitive fingerprint so semantically-equal lists (reordered, mixed
// case, trailing dots) do not spuriously recycle the worker, while any real
// membership change does. Entries that are not clean host patterns are DROPPED
// (defense in depth): the control plane already Zod-validates on write, so this
// only fires on a drifted or hostile envelope — but the manager still refuses to
// fold a URL, an authority with a port/userinfo, or a path-traversal like
// "../../etc" into an allow rule. Kept in step with the Go matcher's
// normalizeHost in adapters/egress/policy.go.
func canonicalEgressAllowlist(list []string) string {
	if len(list) == 0 {
		return ""
	}
	norm := make([]string, 0, len(list))
	for _, h := range list {
		if n, ok := normalizeHostPattern(h); ok {
			norm = append(norm, n)
		}
	}
	if len(norm) == 0 {
		return ""
	}
	sort.Strings(norm)
	return strings.Join(norm, "\n")
}

// normalizeHostPattern lowercases + trims an allow-list entry and validates it
// is a bare host (optionally "*."-wildcarded), returning ("", false) for
// anything carrying a scheme, path, port, userinfo, query, or path-traversal.
// It parses the value as the host of a scheme-relative URL — so "evil.com/steal",
// "host:443", "user@host", and "../../etc" cannot round-trip to a bare host —
// then charset-checks the result against hostPatternPattern.
func normalizeHostPattern(raw string) (string, bool) {
	h := strings.TrimSuffix(strings.ToLower(strings.TrimSpace(raw)), ".")
	if h == "" {
		return "", false
	}
	base := h
	if rest, ok := strings.CutPrefix(h, "*."); ok {
		base = rest
	}
	u, err := url.Parse("//" + base)
	if err != nil || u.Hostname() != base || u.Path != "" || u.RawQuery != "" || u.Fragment != "" || u.User != nil {
		return "", false
	}
	if !hostPatternPattern.MatchString(h) {
		return "", false
	}
	return h, true
}

// conversationIDPattern restricts conversationId to a filesystem-safe charset
// before it ever reaches filepath.Join — otherwise values like "../../etc"
// escape SESSIONS_ROOT.
var conversationIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)

// IsValidConversationID is true when value is safe to use as a path segment.
func IsValidConversationID(value string) bool {
	return conversationIDPattern.MatchString(value)
}
