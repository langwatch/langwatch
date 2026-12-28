package controlplane

import (
	"encoding/json"
	"regexp"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// buildGuardrails reconstructs the per-direction domain.GuardrailsConfig
// from the flat project catalog (bundle.guardrails[]) and the VK's
// attachment tuples (bundle.guardrail_attachments[]). These cases pin the
// join the gateway dispatcher depends on — a silently dropped guardrail is
// a fail-open security regression, so the bucketing, evaluator resolution,
// and dangling-id handling all need explicit coverage.
//
// Spec: specs/ai-gateway/governance/guardrails-project-scope.feature
//
//	(@bundle — "Bundle materialiser ships project guardrails flat with
//	 VK attachments referencing them").
func TestBuildGuardrails(t *testing.T) {
	t.Run("no catalog and no attachments yields an empty config", func(t *testing.T) {
		got := buildGuardrails(nil, nil)
		assert.Empty(t, got.Pre)
		assert.Empty(t, got.Post)
		assert.Empty(t, got.StreamChunk)
	})

	t.Run("attachment direction buckets the guardrail, not the catalog direction", func(t *testing.T) {
		// Catalog declares the guardrail as PRE, but the VK attaches it on
		// post. The attachment direction is authoritative per the spec
		// ("the dispatcher reads guardrail_attachments to know which
		// guardrails to invoke per direction").
		catalog := []guardrailWire{
			{ID: "gr-pii", EvaluatorSlug: "pii-v2", EvaluatorID: "ev-1", Direction: "pre"},
		}
		attachments := []guardrailAttachmentWire{
			{Direction: "post", GuardrailIDs: []string{"gr-pii"}},
		}
		got := buildGuardrails(catalog, attachments)
		assert.Empty(t, got.Pre)
		assert.Equal(t, []domain.GuardrailEntry{{ID: "gr-pii", Evaluator: "pii-v2"}}, got.Post)
		assert.Empty(t, got.StreamChunk)
	})

	t.Run("a response guardrail that reads the request asks for it", func(t *testing.T) {
		var catalog []guardrailWire
		require.NoError(t, json.Unmarshal([]byte(`[
			{"id":"gr-both","evaluator_id":"ev-1","reads_request":true},
			{"id":"gr-reply","evaluator_id":"ev-2"}
		]`), &catalog))
		attached := func(id string) domain.GuardrailsConfig {
			return buildGuardrails(catalog, []guardrailAttachmentWire{
				{Direction: "post", GuardrailIDs: []string{id}},
			})
		}
		assert.True(t, attached("gr-both").ResponseReadsRequest)
		assert.False(t, attached("gr-reply").ResponseReadsRequest)
	})

	t.Run("evaluator_slug is preferred and evaluator_id is the fallback", func(t *testing.T) {
		catalog := []guardrailWire{
			{ID: "gr-slug", EvaluatorSlug: "tox-v3", EvaluatorID: "ev-slug"},
			{ID: "gr-noslug", EvaluatorSlug: "", EvaluatorID: "ev-fallback"},
		}
		attachments := []guardrailAttachmentWire{
			{Direction: "pre", GuardrailIDs: []string{"gr-slug", "gr-noslug"}},
		}
		got := buildGuardrails(catalog, attachments)
		assert.Equal(t, []domain.GuardrailEntry{
			{ID: "gr-slug", Evaluator: "tox-v3"},
			{ID: "gr-noslug", Evaluator: "ev-fallback"},
		}, got.Pre)
	})

	t.Run("a dangling attachment id not in the catalog is skipped", func(t *testing.T) {
		catalog := []guardrailWire{
			{ID: "gr-real", EvaluatorSlug: "real", EvaluatorID: "ev-real"},
		}
		attachments := []guardrailAttachmentWire{
			{Direction: "pre", GuardrailIDs: []string{"gr-real", "gr-ghost"}},
		}
		got := buildGuardrails(catalog, attachments)
		assert.Equal(t, []domain.GuardrailEntry{{ID: "gr-real", Evaluator: "real"}}, got.Pre)
	})

	t.Run("request and response are accepted as aliases for pre and post", func(t *testing.T) {
		catalog := []guardrailWire{
			{ID: "gr-a", EvaluatorSlug: "a", EvaluatorID: "ev-a"},
			{ID: "gr-b", EvaluatorSlug: "b", EvaluatorID: "ev-b"},
		}
		attachments := []guardrailAttachmentWire{
			{Direction: "request", GuardrailIDs: []string{"gr-a"}},
			{Direction: "response", GuardrailIDs: []string{"gr-b"}},
		}
		got := buildGuardrails(catalog, attachments)
		assert.Equal(t, []domain.GuardrailEntry{{ID: "gr-a", Evaluator: "a"}}, got.Pre)
		assert.Equal(t, []domain.GuardrailEntry{{ID: "gr-b", Evaluator: "b"}}, got.Post)
	})

	t.Run("stream_chunk attachments bucket into StreamChunk", func(t *testing.T) {
		catalog := []guardrailWire{
			{ID: "gr-stream", EvaluatorSlug: "stream", EvaluatorID: "ev-stream"},
		}
		attachments := []guardrailAttachmentWire{
			{Direction: "stream_chunk", GuardrailIDs: []string{"gr-stream"}},
		}
		got := buildGuardrails(catalog, attachments)
		assert.Equal(t, []domain.GuardrailEntry{{ID: "gr-stream", Evaluator: "stream"}}, got.StreamChunk)
	})

	t.Run("a stream_chunk guardrail too slow for a chunk judges the whole answer", func(t *testing.T) {
		catalog := []guardrailWire{
			{ID: "gr-slow", EvaluatorSlug: "slow", ChecksWholeAnswer: true, ReadsRequest: true},
			{ID: "gr-fast", EvaluatorSlug: "fast"},
		}
		attachments := []guardrailAttachmentWire{
			{Direction: "stream_chunk", GuardrailIDs: []string{"gr-slow", "gr-fast"}},
		}
		got := buildGuardrails(catalog, attachments)
		assert.Equal(t, []domain.GuardrailEntry{{ID: "gr-slow", Evaluator: "slow"}}, got.SlowStreamChunk)
		assert.Equal(t, []domain.GuardrailEntry{{ID: "gr-fast", Evaluator: "fast"}}, got.StreamChunk)
		assert.True(t, got.ResponseReadsRequest)
		assert.True(t, got.HoldsStream())
		assert.True(t, got.StreamFailsOpen())
	})

	t.Run("an unknown direction drops the entry rather than guessing", func(t *testing.T) {
		catalog := []guardrailWire{
			{ID: "gr-x", EvaluatorSlug: "x", EvaluatorID: "ev-x"},
		}
		attachments := []guardrailAttachmentWire{
			{Direction: "sideways", GuardrailIDs: []string{"gr-x"}},
		}
		got := buildGuardrails(catalog, attachments)
		assert.Empty(t, got.Pre)
		assert.Empty(t, got.Post)
		assert.Empty(t, got.StreamChunk)
	})
}

// buildPolicyRules must convert the model dimension of policy_rules, not just
// tools/mcp/urls — otherwise control-plane model allow/deny is a silent no-op
// at the gateway.
func TestBuildPolicyRules_Models(t *testing.T) {
	pr := policyRulesWire{
		Models: policyRuleSetWire{
			Deny:  []string{"^gpt-4.*"},
			Allow: []string{"^claude-.*"},
		},
	}
	rules := buildPolicyRules(pr)

	var modelRules []domain.PolicyRule
	for _, r := range rules {
		if r.Target == domain.PolicyTargetModel {
			modelRules = append(modelRules, r)
		}
	}
	assert.Contains(t, modelRules, domain.PolicyRule{Pattern: "^gpt-4.*", Type: domain.PolicyDeny, Target: domain.PolicyTargetModel})
	assert.Contains(t, modelRules, domain.PolicyRule{Pattern: "^claude-.*", Type: domain.PolicyAllow, Target: domain.PolicyTargetModel})
}

// providerSlotToCredential must carry the top-level base_url from the wire
// into cred.Extra — the bifrost adapter routes OpenAI-compatible custom
// providers (self-hosted vLLM, LiteLLM proxies) by it. Dropping it sends
// customer traffic to api.openai.com instead of their endpoint.
//
// Spec: specs/ai-gateway/custom-provider-base-url.feature
func TestProviderSlotToCredential_BaseURL(t *testing.T) {
	t.Run("custom slot forwards base_url into Extra", func(t *testing.T) {
		cred := providerSlotToCredential(providerSlotWire{
			ID:          "mp-1",
			Type:        "custom",
			Credentials: map[string]interface{}{"api_key": ""},
			BaseURL:     "http://llm-server:8000/v1",
		})
		assert.Equal(t, domain.ProviderID("custom"), cred.ProviderID)
		assert.Equal(t, "http://llm-server:8000/v1", cred.Extra["base_url"])
		assert.Empty(t, cred.APIKey)
	})

	t.Run("openai slot with base_url override forwards it", func(t *testing.T) {
		cred := providerSlotToCredential(providerSlotWire{
			ID:          "mp-2",
			Type:        "openai",
			Credentials: map[string]interface{}{"api_key": "sk-test"},
			BaseURL:     "https://proxy.example.com/v1",
		})
		assert.Equal(t, domain.ProviderOpenAI, cred.ProviderID)
		assert.Equal(t, "https://proxy.example.com/v1", cred.Extra["base_url"])
		assert.Equal(t, "sk-test", cred.APIKey)
	})

	t.Run("slot without base_url leaves Extra unset", func(t *testing.T) {
		cred := providerSlotToCredential(providerSlotWire{
			ID:          "mp-3",
			Type:        "openai",
			Credentials: map[string]interface{}{"api_key": "sk-test"},
		})
		assert.Empty(t, cred.Extra["base_url"])
	})
}

// A managed Bedrock row names its private runtime endpoint as a Bedrock
// credential field, never base_url: hosted gateways refuse a plain-http or
// private base_url, while the Bedrock field has its own amazonaws.com check.
//
// Spec: specs/ai-gateway/managed-bedrock-vpce-endpoint.feature
/** @scenario "The config bundle keeps a Bedrock row's runtime endpoint on the credential" */
func TestProviderSlotToCredential_BedrockRuntimeEndpoint(t *testing.T) {
	cred := providerSlotToCredential(providerSlotWire{
		ID:   "mp-bedrock",
		Type: "bedrock",
		Credentials: map[string]interface{}{
			"access_key":               "temporary-key",
			"secret_key":               "temporary-secret",
			"session_token":            "temporary-token",
			"region":                   "eu-west-1",
			"bedrock_runtime_endpoint": "http://vpce-0abc.vpce.amazonaws.com",
		},
	})
	assert.Equal(t, domain.ProviderBedrock, cred.ProviderID)
	assert.Equal(t, "http://vpce-0abc.vpce.amazonaws.com", cred.Extra["bedrock_runtime_endpoint"])
	assert.Equal(t, "temporary-token", cred.Extra["session_token"])
	assert.Empty(t, cred.Extra["base_url"])
}

// The control-plane writes aliases in "provider/model" form, which is a
// routing instruction rather than a model ID. Keeping the prefix on Model
// sends the provider a model name it has never heard of, and drops the
// provider the alias was pointing at.
//
// Spec: specs/ai-gateway/provider-routing.feature
func TestToDomain_ModelAliases(t *testing.T) {
	cfg := (&configWire{
		ModelAliases: map[string]string{
			"chat":     "openai/gpt-5-mini",
			"thinking": "anthropic/claude-haiku-4-5-20251001",
			"local":    "custom/qwen3-14b",
			"bare":     "gpt-5-mini",
		},
	}).toDomain()

	assert.Equal(t, domain.ModelAlias{ProviderID: domain.ProviderOpenAI, Model: "gpt-5-mini"}, cfg.ModelAliases["chat"])
	assert.Equal(t, domain.ModelAlias{ProviderID: domain.ProviderAnthropic, Model: "claude-haiku-4-5-20251001"}, cfg.ModelAliases["thinking"])
	assert.Equal(t, domain.ModelAlias{ProviderID: domain.ProviderCustom, Model: "qwen3-14b"}, cfg.ModelAliases["local"])
	assert.Equal(t, domain.ModelAlias{Model: "gpt-5-mini"}, cfg.ModelAliases["bare"],
		"an unqualified target carries no provider and resolves against the credential chain")
}

// The trace-export project id and its OTLP token are materialized together by
// the control plane and must survive decoding as a pair. Dropping project_id
// here is what forced the middleware to reach for the auth JWT's project id
// instead — a field on a different refresh clock, whose skew exported one
// project's prompts and completions under another project's ingest token.
func TestConfigWire_TraceProjectIDTravelsWithToken(t *testing.T) {
	var wire configWire
	require.NoError(t, json.Unmarshal(
		[]byte(`{"project_id":"proj-trace","project_otlp_token":"tok-trace"}`),
		&wire,
	))

	cfg := wire.toDomain()

	assert.Equal(t, "proj-trace", cfg.TraceProjectID)
	assert.Equal(t, "tok-trace", cfg.ProjectOTLPToken)
}

// A null project_id (org without an internal_governance project) must decode to
// empty rather than to some other project's id — the middleware fails closed on
// empty and exports nothing, which is the safe outcome.
func TestConfigWire_AbsentTraceProjectIDIsEmpty(t *testing.T) {
	var wire configWire
	require.NoError(t, json.Unmarshal(
		[]byte(`{"project_id":null,"project_otlp_token":"tok"}`),
		&wire,
	))
	cfg := wire.toDomain()

	assert.Empty(t, cfg.TraceProjectID)
}

// VK tags ride the bundle so the gateway can stamp them on customer spans
// (langwatch.labels) and match cache-rule vk_tags. Before this field existed
// BundleConfig.VKTags was permanently nil and both consumers were dead.
func TestConfigWire_VKTags(t *testing.T) {
	var w configWire
	require.NoError(t, json.Unmarshal([]byte(`{"vk_tags":["app=nexttrace","team=offsecops"]}`), &w))
	cfg := w.toDomain()
	assert.Equal(t, []string{"app=nexttrace", "team=offsecops"}, cfg.VKTags)
}

// failure_mode used to be decoded off the wire and then dropped when the
// domain config was built, so RequestFailOpen and ResponseFailOpen were never
// assigned and read false forever. That is invisible while nothing consults
// them, and becomes a lie the moment something does: a guardrail an operator
// set to FAIL_OPEN would block traffic on any evaluator error while the UI
// still described it as fail-open. See #6157.
func TestBuildGuardrails_FailureModeReachesTheDataPlane(t *testing.T) {
	t.Run("a fail-open guardrail opts its direction into failing open", func(t *testing.T) {
		got := buildGuardrails(
			[]guardrailWire{{ID: "gr", EvaluatorSlug: "pii", FailureMode: "fail_open"}},
			[]guardrailAttachmentWire{{Direction: "pre", GuardrailIDs: []string{"gr"}}},
		)
		assert.True(t, got.RequestFailOpen, "fail_open on the wire must reach the pipeline")
	})

	t.Run("a fail-closed guardrail keeps its direction failing closed", func(t *testing.T) {
		got := buildGuardrails(
			[]guardrailWire{{ID: "gr", EvaluatorSlug: "pii", FailureMode: "fail_closed"}},
			[]guardrailAttachmentWire{{Direction: "pre", GuardrailIDs: []string{"gr"}}},
		)
		assert.False(t, got.RequestFailOpen)
	})

	t.Run("an absent failure_mode fails closed", func(t *testing.T) {
		// FAIL_CLOSED is the Prisma default and the only opt-out is the
		// operator explicitly choosing FAIL_OPEN, so an older control plane
		// that omits the field must not be read as permission to proceed.
		got := buildGuardrails(
			[]guardrailWire{{ID: "gr", EvaluatorSlug: "pii"}},
			[]guardrailAttachmentWire{{Direction: "pre", GuardrailIDs: []string{"gr"}}},
		)
		assert.False(t, got.RequestFailOpen)
	})

	t.Run("one fail-closed guardrail makes the whole direction fail closed", func(t *testing.T) {
		// The flag is per direction because a direction is one call, and an
		// unreachable control plane returns no per-guardrail verdicts. The
		// strictest guardrail on the direction therefore decides.
		got := buildGuardrails(
			[]guardrailWire{
				{ID: "open", EvaluatorSlug: "a", FailureMode: "fail_open"},
				{ID: "closed", EvaluatorSlug: "b", FailureMode: "fail_closed"},
			},
			[]guardrailAttachmentWire{{Direction: "pre", GuardrailIDs: []string{"open", "closed"}}},
		)
		assert.False(t, got.RequestFailOpen)
	})

	t.Run("the directions are decided independently", func(t *testing.T) {
		got := buildGuardrails(
			[]guardrailWire{
				{ID: "pre-open", EvaluatorSlug: "a", FailureMode: "fail_open"},
				{ID: "post-closed", EvaluatorSlug: "b", FailureMode: "fail_closed"},
			},
			[]guardrailAttachmentWire{
				{Direction: "pre", GuardrailIDs: []string{"pre-open"}},
				{Direction: "post", GuardrailIDs: []string{"post-closed"}},
			},
		)
		assert.True(t, got.RequestFailOpen)
		assert.False(t, got.ResponseFailOpen)
	})

	t.Run("a direction with no guardrails is vacuously fail-open", func(t *testing.T) {
		// Nothing to bypass, so an error on an empty direction must not stop
		// a request that the other direction's guardrails still govern.
		got := buildGuardrails(
			[]guardrailWire{{ID: "post-closed", EvaluatorSlug: "b", FailureMode: "fail_closed"}},
			[]guardrailAttachmentWire{{Direction: "post", GuardrailIDs: []string{"post-closed"}}},
		)
		assert.True(t, got.RequestFailOpen)
		assert.False(t, got.ResponseFailOpen)
	})
}

// The materialiser (config.materialiser.ts, gemini branch) emits project_id
// and region on a Gemini credential exactly when it names the Agent
// Platform door, and the router's door detection reads exactly those two
// Extra fields (credentialIsAgentPlatform). This is the contract test for
// that pair surviving the wire decoder: dropping either field silently
// reroutes an Agent Platform key to generativelanguage.googleapis.com,
// where its own restrictions refuse it.
//
// Spec: specs/model-providers/google-agent-platform.feature
func TestProviderSlotToCredential_GeminiAgentPlatform(t *testing.T) {
	t.Run("gemini slot preserves the agent-platform pair", func(t *testing.T) {
		cred := providerSlotToCredential(providerSlotWire{
			ID:   "mp-gap",
			Type: "gemini",
			Credentials: map[string]interface{}{
				"api_key":    "AQ.agent-platform-key",
				"project_id": "acme-123",
				"region":     "us-central1",
			},
		})
		assert.Equal(t, domain.ProviderGemini, cred.ProviderID)
		assert.Equal(t, "AQ.agent-platform-key", cred.APIKey)
		assert.Equal(t, "acme-123", cred.Extra["project_id"])
		assert.Equal(t, "us-central1", cred.Extra["region"])
	})

	t.Run("bare gemini slot carries no pair", func(t *testing.T) {
		cred := providerSlotToCredential(providerSlotWire{
			ID:          "mp-gem",
			Type:        "gemini",
			Credentials: map[string]interface{}{"api_key": "AIza-studio"},
		})
		assert.Equal(t, domain.ProviderGemini, cred.ProviderID)
		assert.Equal(t, "AIza-studio", cred.APIKey)
		assert.Empty(t, cred.Extra["project_id"])
		assert.Empty(t, cred.Extra["region"])
	})

	t.Run("half a pair is dropped, not forwarded", func(t *testing.T) {
		cred := providerSlotToCredential(providerSlotWire{
			ID:   "mp-half",
			Type: "gemini",
			Credentials: map[string]interface{}{
				"api_key":    "k",
				"project_id": "acme-123",
			},
		})
		assert.Empty(t, cred.Extra["project_id"])
	})
}

// The older side of a half-done deploy still sends "on" and "timeout_ms".
// Neither was ever read, so ignoring them has to be a decode-time non-event:
// the key keeps the attempt budget its operator configured, and the request is
// served. Refusing the payload instead would take traffic down for the window
// where the two sides disagree.
//
// @scenario "A key keeps serving while a deploy is half done"
func TestConfigWire_RetiredFallbackKeysStillDecode(t *testing.T) {
	payload := []byte(`{
		"routing_mode": "fallback_all",
		"fallback": {
			"on": ["5xx", "timeout", "rate_limit_exceeded"],
			"chain": ["pc_openai", "pc_anthropic"],
			"timeout_ms": 30000,
			"max_attempts": 3
		}
	}`)

	var wire configWire
	require.NoError(t, json.Unmarshal(payload, &wire))

	cfg := wire.toDomain()
	assert.Equal(t, 3, cfg.Fallback.MaxAttempts)
	assert.Equal(t, []string{"pc_openai", "pc_anthropic"}, wire.Fallback.Chain)
}

// A control plane that has already dropped the keys is the other direction of
// the same deploy, and must decode identically.
func TestConfigWire_FallbackWithoutRetiredKeysDecodes(t *testing.T) {
	payload := []byte(`{"routing_mode":"fallback_all","fallback":{"chain":["pc_openai"],"max_attempts":2}}`)

	var wire configWire
	require.NoError(t, json.Unmarshal(payload, &wire))

	cfg := wire.toDomain()
	assert.Equal(t, 2, cfg.Fallback.MaxAttempts)
}

// The key's own expiration date on the config wire. Three answers have to stay
// apart, because two of them look the same to a decoder that only reads a
// zero value: a key that never expires, and a control plane older than the field
// that said nothing. Collapsing them lifts the expiry cap off a key whose own
// token says it expires.
//
// Spec: specs/ai-gateway/auth-cache.feature, Rule "A changed expiration date
// reaches the gateway on the config channel".
//
// @scenario "the config wire tells a null date apart from a missing one"
func TestConfigWire_KeyExpiry(t *testing.T) {
	decode := func(t *testing.T, payload string) *configWire {
		t.Helper()
		var wire configWire
		require.NoError(t, json.Unmarshal([]byte(payload), &wire))
		return &wire
	}

	t.Run("a unix timestamp is the date the key stops", func(t *testing.T) {
		at, known, err := decode(t, `{"expires_at":1734568790}`).keyExpiry()

		require.NoError(t, err)
		assert.True(t, known)
		assert.True(t, at.Equal(time.Unix(1734568790, 0)), "got %s", at)
	})

	t.Run("an explicit null is a key that never expires", func(t *testing.T) {
		at, known, err := decode(t, `{"expires_at":null}`).keyExpiry()

		require.NoError(t, err)
		assert.True(t, known, "the control plane answered about expiry; the answer is that there is none")
		assert.True(t, at.IsZero(), "no date, which is what the zero value means downstream")
	})

	t.Run("a missing field says nothing about expiry", func(t *testing.T) {
		at, known, err := decode(t, `{"models_allowed":["gpt-5-mini"]}`).keyExpiry()

		require.NoError(t, err)
		assert.False(t, known, "the caller has to keep the date it already holds")
		assert.True(t, at.IsZero())
	})

	t.Run("a field that is neither is a malformed response", func(t *testing.T) {
		_, _, err := decode(t, `{"expires_at":"2026-09-01T00:00:00Z"}`).keyExpiry()

		require.Error(t, err, "a date the gateway cannot read must fail the fetch, not move the key's end date")
	})
}

// The control-plane half of the same contract. A rename or a unit change here
// reads as "an older control plane" on the gateway side, which is tolerated by
// design and therefore silent: the cap would quietly stop following a changed
// date. Pin both the field and its unit.
func TestControlPlaneMaterialiserEmitsTheKeyExpiry(t *testing.T) {
	src := readControlPlaneSource(t,
		"modules", "gateway", "process", "src", "services",
		"gateway-config-materialisation.service.ts")

	// Whitespace-tolerant: a formatter may break the expression across lines
	// without breaking the contract it expresses.
	if !regexp.MustCompile(`expires_at:\s*toExpiresAtWire\(\s*vk\.expiresAt\s*\)`).MatchString(src) {
		t.Error("gateway-config-materialisation.service.ts no longer emits expires_at from the key's own date")
	}

	// toExpiresAtWire's own seconds conversion now lives in the shared
	// wire-rules module the materialiser calls through to.
	rulesSrc := readControlPlaneSource(t,
		"modules", "gateway", "process", "src", "rules",
		"gateway-config-wire.rules.ts")
	if !regexp.MustCompile(`Math\.floor\(\s*expiresAt\.epochMilliseconds\s*/\s*1000\s*\)`).MatchString(rulesSrc) {
		t.Error("gateway-config-wire.rules.ts no longer emits expires_at in unix SECONDS; milliseconds would push the date out of reach")
	}
}

// The bundle's budget validity horizon: the earliest instant one of its
// enforceable budgets leaves the period its spend figure was read in. The
// auth cache re-reads rather than revalidates past it, because the config
// version token does not move when a period ends.
//
// Spec: specs/ai-gateway/auth-cache.feature
//
//	(@unit — "A budget period that ends invalidates the spend the gateway
//	 is holding").
/** @scenario "a bundle knows when its spend figures stop describing the current period" */
func TestConfigWire_BudgetsValidUntil(t *testing.T) {
	day := int64(1788739200)  // the earlier boundary
	week := int64(1789171200) // the later one

	t.Run("takes the earliest boundary any enforceable budget is heading for", func(t *testing.T) {
		w := configWire{Budgets: []budgetWire{
			{ID: "b_week", Window: "week", LimitMicroUSD: 50_000_000, ResetsAt: week},
			{ID: "b_day", Window: "day", LimitMicroUSD: 5_000_000, ResetsAt: day},
		}}
		assert.Equal(t, time.Unix(day, 0), w.toDomain().Budget.ValidUntil,
			"the first period to end is the first that can leave a spend figure describing a period that is over")
	})

	t.Run("ignores a budget with no limit", func(t *testing.T) {
		w := configWire{Budgets: []budgetWire{
			{ID: "b_week", Window: "week", LimitMicroUSD: 50_000_000, ResetsAt: week},
			{ID: "b_unset", Window: "day", LimitMicroUSD: 0, ResetsAt: day},
		}}
		assert.Equal(t, time.Unix(week, 0), w.toDomain().Budget.ValidUntil,
			"a budget that can never block must not shorten the config's life")
	})

	t.Run("ignores a boundary the control plane did not send", func(t *testing.T) {
		w := configWire{Budgets: []budgetWire{
			{ID: "b_week", Window: "week", LimitMicroUSD: 50_000_000, ResetsAt: week},
			{ID: "b_total", Window: "total", LimitMicroUSD: 5_000_000, ResetsAt: 0},
		}}
		assert.Equal(t, time.Unix(week, 0), w.toDomain().Budget.ValidUntil,
			"an absent boundary is no answer, not a period that ended in 1970")
	})

	t.Run("is zero when nothing carries a boundary", func(t *testing.T) {
		w := configWire{Budgets: []budgetWire{
			{ID: "b_total", Window: "total", LimitMicroUSD: 5_000_000, ResetsAt: 0},
		}}
		assert.True(t, w.toDomain().Budget.ValidUntil.IsZero(),
			"with nothing to expire, the ordinary staleness clock is the only schedule")
	})

	t.Run("is zero when the key has no budgets at all", func(t *testing.T) {
		assert.True(t, (&configWire{}).toDomain().Budget.ValidUntil.IsZero())
	})
}

// A null or absent allow list admits any key of the project; an empty list
// admits none. Decoding the two the same way would open a restricted target.
func TestConfigWire_A2ATargetAllowList(t *testing.T) {
	cases := []struct {
		name       string
		field      string
		wantPolicy bool
		wantIDs    []string
	}{
		{"null admits any key", `,"allowed_virtual_key_ids":null`, false, nil},
		{"absent admits any key", ``, false, nil},
		{"empty list denies every key", `,"allowed_virtual_key_ids":[]`, true, []string{}},
		{"listed keys are kept", `,"allowed_virtual_key_ids":["vk_a"]`, true, []string{"vk_a"}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var wire configWire
			require.NoError(t, json.Unmarshal(
				[]byte(`{"a2a_targets":[{"name":"billing","upstream_url":"https://billing.acme.test"`+tc.field+`}]}`),
				&wire,
			))
			targets := wire.toDomain().A2ATargets
			require.Len(t, targets, 1)
			if !tc.wantPolicy {
				assert.Nil(t, targets[0].Policy)
				return
			}
			require.NotNil(t, targets[0].Policy)
			assert.Equal(t, tc.wantIDs, targets[0].Policy.AllowedVirtualKeyIDs)
		})
	}
}

// @scenario "A tiered listed price reaches the gateway with its tiers beside the first one"
func TestConfigWire_HostedModelTiersDecode(t *testing.T) {
	var wire configWire
	require.NoError(t, json.Unmarshal([]byte(`{"hosted_models":[{"id":"langwatch/judge-preview","owned_by":"langwatch",`+
		`"pricing":{"input_per_1m_tokens_usd":0.24,"output_per_1m_tokens_usd":0,"is_average":true,"tiers":[`+
		`{"below_input_tokens":8000,"input_per_1m_tokens_usd":0.24,"pricing_version":"v1"},`+
		`{"input_per_1m_tokens_usd":1.57,"charged_from":"2027-01-01"}]}}]}`), &wire))

	cfg := wire.toDomain()

	require.Len(t, cfg.HostedModels, 1)
	tiers := cfg.HostedModels[0].Pricing.Tiers
	require.Len(t, tiers, 2)
	require.NotNil(t, tiers[0].BelowInputTokens)
	assert.Equal(t, 8000, *tiers[0].BelowInputTokens)
	assert.InDelta(t, 0.24, tiers[0].InputPer1MTokensUSD, 1e-9)
	assert.Equal(t, "v1", tiers[0].PricingVersion)
	assert.Nil(t, tiers[1].BelowInputTokens)
	assert.InDelta(t, 1.57, tiers[1].InputPer1MTokensUSD, 1e-9)
	assert.Equal(t, "2027-01-01", tiers[1].ChargedFrom)
}
