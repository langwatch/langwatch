package rpc

// probeRequest asks whether a worker with these capabilities is already running.
//
// Note what is NOT here: a LangWatch session key. That is the entire point. The
// worker signature is derived from capabilities alone — model, whether a GitHub
// token is present, and the egress allow-list — so the control plane can ask this
// question BEFORE it decides whether to mint anything.
//
// The capability fields are sent raw rather than as a pre-computed signature so
// the canonicalisation (egress allow-list sorting/normalising) stays in ONE place
// — domain.SignatureOf, here — instead of being reimplemented in TypeScript where
// it could silently drift and cause every probe to miss.
type probeRequest struct {
	ProjectID      string `json:"projectId"       validate:"required"`
	ActorUserID    string `json:"actorUserId"     validate:"required"`
	ConversationID string `json:"conversationId"  validate:"required"`
	Model          string `json:"model,omitempty"`
	// HasGithubAuth, not the token: the probe never needs the secret, only whether
	// the worker would have had one. Sending the token here would put a credential
	// on the wire for a question that does not need it.
	HasGithubAuth bool `json:"hasGithubAuth,omitempty"`
	// GithubRepoScopeKey is the scope key of the token a spawn would carry. It
	// rides the probe (never the token) so a scope change is a probe MISS and the
	// worker re-warms rather than being reused with a differently-scoped token.
	GithubRepoScopeKey string   `json:"githubRepoScopeKey,omitempty"`
	EgressAllowlist    []string `json:"egressAllowlist,omitempty"`
	// MirrorTier is the resolved ADR-061 mirror fidelity for this turn's org. It
	// rides the probe (like the egress allow-list) so a tier change is a probe
	// MISS and the worker re-warms rather than being reused under the tier it
	// booted with — the relay's mirror decision is bound at spawn.
	MirrorTier string `json:"mirrorTier,omitempty"`
	// DisabledSkillIds are the flag-gated skill ids the turn will send. They are
	// part of the worker signature, so a probe without them answers "alive" for
	// a worker the turn's Acquire then replaces with a keyless spawn.
	DisabledSkillIds []string `json:"disabledSkillIds,omitempty"`
	// LLMVirtualKeyHash is the SHA-256 hex of the turn's gateway virtual key, never
	// the key. A project whose revoked key was replaced reads as a probe MISS, so
	// the worker still holding the dead key is recycled.
	LLMVirtualKeyHash string `json:"llmVirtualKeyHash,omitempty"`
	// LangwatchKeyRole is the role of the key the turn would run on ("person",
	// "read_only", "team"), never the key: a worker booted with another role's key
	// reads as a probe MISS, so the turn mints its own and replaces it.
	LangwatchKeyRole string `json:"langwatchKeyRole,omitempty"`
	// StartedByAPIKeyID is the API key that started the turn, empty for the app: a
	// worker booted for another starter reads as a probe MISS.
	StartedByAPIKeyID string `json:"startedByApiKeyId,omitempty"`
}

type probeResponse struct {
	// Alive: a worker is running for this conversation whose capabilities match.
	// The control plane reads this as "you do not need to mint a session key".
	Alive bool `json:"alive"`
}

// githubTokenSentinel turns the boolean the probe carries into a present/absent
// token so the GitHub capability (github.New) reconstructs to the same ACTIVE /
// inert state a real turn would — and thus the same signature key. The value is
// never used as a credential: only its presence matters, which is exactly why the
// probe can compute the signature without ever seeing the real token.
func githubTokenSentinel(hasGithubAuth bool) string {
	if hasGithubAuth {
		return "present"
	}
	return ""
}
