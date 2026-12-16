package app

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap"
	"go.uber.org/zap/zapcore"
	"go.uber.org/zap/zaptest/observer"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

func modelIDs(models []domain.Model) []string {
	ids := make([]string, 0, len(models))
	for _, m := range models {
		ids = append(ids, m.ID)
	}
	return ids
}

// @scenario "GET /v1/models returns aliases + allowed models"
// @scenario "GET /v1/models does not query endpoints when an allowlist is set"
// With an allowlist configured, the list is authoritative: aliases plus the
// allowlist, and no upstream discovery — models outside the allowlist would
// be blocked at dispatch anyway, so querying endpoints for them is noise.
// Spec: specs/ai-gateway/provider-routing.feature
func TestListModels_AliasesPlusAllowlist(t *testing.T) {
	providerCalled := false
	application := New(
		WithLogger(zap.NewNop()),
		WithProviders(&mockProvider{
			listFn: func(_ context.Context, _ []domain.Credential) ([]domain.Model, []domain.ModelDiscoveryGap, error) {
				providerCalled = true
				return []domain.Model{{ID: "should-not-appear"}}, nil, nil
			},
		}),
	)

	models, _, err := application.ListModels(context.Background(), &domain.Bundle{
		Config: domain.BundleConfig{
			ModelAliases: map[string]domain.ModelAlias{
				"chat": {ProviderID: domain.ProviderOpenAI, Model: "gpt-5-mini"},
			},
			AllowedModels: []string{"gpt-5-mini"},
		},
	})
	require.NoError(t, err)

	assert.ElementsMatch(t, []string{"chat", "gpt-5-mini"}, modelIDs(models))
	assert.False(t, providerCalled, "allowlist is authoritative; upstream endpoints must not be queried")
}

// @scenario "GET /v1/models expands wildcard allowlist entries"
// models_allowed entries are patterns, not model IDs: "claude-haiku-*"
// listed verbatim puts a literal "claude-haiku-*" in the client's model
// picker, and dispatch then forwards that string upstream as a model no
// provider has. The concrete IDs behind the pattern come from discovery,
// filtered back down to what the allowlist actually permits.
// Spec: specs/ai-gateway/provider-routing.feature
func TestListModels_ExpandsWildcardAllowlistEntries(t *testing.T) {
	application := New(
		WithLogger(zap.NewNop()),
		WithProviders(&mockProvider{
			listFn: func(_ context.Context, _ []domain.Credential) ([]domain.Model, []domain.ModelDiscoveryGap, error) {
				return []domain.Model{
					{ID: "claude-haiku-4-5-20251001", ProviderID: domain.ProviderAnthropic},
					{ID: "claude-opus-4-20250514", ProviderID: domain.ProviderAnthropic},
				}, nil, nil
			},
		}),
	)

	models, _, err := application.ListModels(context.Background(), &domain.Bundle{
		Config: domain.BundleConfig{
			AllowedModels: []string{"gpt-5-mini", "claude-haiku-*"},
		},
	})
	require.NoError(t, err)

	assert.ElementsMatch(t, []string{"gpt-5-mini", "claude-haiku-4-5-20251001"}, modelIDs(models))
	assert.NotContains(t, modelIDs(models), "claude-haiku-*",
		"a wildcard pattern is not a model a client can request")
	assert.NotContains(t, modelIDs(models), "claude-opus-4-20250514",
		"discovery answers with the endpoint's whole catalog; the allowlist still applies")
}

// @scenario "GET /v1/models discovers models from self-hosted endpoints"
// Spec: specs/ai-gateway/provider-routing.feature
func TestListModels_DiscoversFromProviderWhenNoAllowlist(t *testing.T) {
	creds := []domain.Credential{{ID: "mp-1", ProviderID: domain.ProviderAnthropic}}
	application := New(
		WithLogger(zap.NewNop()),
		WithProviders(&mockProvider{
			listFn: func(_ context.Context, got []domain.Credential) ([]domain.Model, []domain.ModelDiscoveryGap, error) {
				assert.Equal(t, creds, got, "discovery must receive the bundle's credential chain")
				return []domain.Model{
					{ID: "qwen3-14b", Name: "qwen3-14b", ProviderID: domain.ProviderAnthropic},
				}, nil, nil
			},
		}),
	)

	models, _, err := application.ListModels(context.Background(), &domain.Bundle{
		Credentials: creds,
		Config: domain.BundleConfig{
			ModelAliases: map[string]domain.ModelAlias{
				"qwen": {ProviderID: domain.ProviderAnthropic, Model: "qwen3-14b"},
			},
		},
	})
	require.NoError(t, err)

	assert.ElementsMatch(t, []string{"qwen", "qwen3-14b"}, modelIDs(models))
}

// @scenario "GET /v1/models filters models denied by policy rules"
// Spec: specs/ai-gateway/provider-routing.feature
func TestListModels_FiltersDeniedModels(t *testing.T) {
	application := New(WithLogger(zap.NewNop()), WithProviders(&mockProvider{}))

	models, _, err := application.ListModels(context.Background(), &domain.Bundle{
		Config: domain.BundleConfig{
			AllowedModels: []string{"gpt-5-mini", "gpt-4o"},
			PolicyRules: []domain.PolicyRule{
				{Pattern: "^gpt-4.*$", Type: domain.PolicyDeny, Target: domain.PolicyTargetModel},
				// Non-model rules must not affect the list.
				{Pattern: ".*", Type: domain.PolicyDeny, Target: domain.PolicyTargetTool},
			},
		},
	})
	require.NoError(t, err)

	assert.ElementsMatch(t, []string{"gpt-5-mini"}, modelIDs(models))
}

// Allowlisted models carry no provider of their own (unlike aliases and
// discovered models), so an unambiguous single-credential bundle attributes
// them to that one provider; a bundle with more than one candidate provider
// reports no provider rather than guessing wrong.
func TestListModels_AllowlistProviderAttribution(t *testing.T) {
	application := New(WithLogger(zap.NewNop()), WithProviders(&mockProvider{}))

	t.Run("single credential provider is attributed", func(t *testing.T) {
		models, _, err := application.ListModels(context.Background(), &domain.Bundle{
			Credentials: []domain.Credential{{ID: "cred-1", ProviderID: domain.ProviderOpenAI}},
			Config:      domain.BundleConfig{AllowedModels: []string{"gpt-5-mini"}},
		})
		require.NoError(t, err)
		require.Len(t, models, 1)
		assert.Equal(t, domain.ProviderOpenAI, models[0].ProviderID)
	})

	t.Run("ambiguous multi-provider chain reports no provider", func(t *testing.T) {
		models, _, err := application.ListModels(context.Background(), &domain.Bundle{
			Credentials: []domain.Credential{
				{ID: "cred-1", ProviderID: domain.ProviderOpenAI},
				{ID: "cred-2", ProviderID: domain.ProviderAnthropic},
			},
			Config: domain.BundleConfig{AllowedModels: []string{"some-model"}},
		})
		require.NoError(t, err)
		require.Len(t, models, 1)
		assert.Equal(t, domain.ProviderID(""), models[0].ProviderID)
	})
}

// Duplicate IDs across aliases and discovery collapse to one entry, and the
// result is sorted so pagination-less clients get a stable list.
func TestListModels_DedupesAndSorts(t *testing.T) {
	application := New(
		WithLogger(zap.NewNop()),
		WithProviders(&mockProvider{
			listFn: func(_ context.Context, _ []domain.Credential) ([]domain.Model, []domain.ModelDiscoveryGap, error) {
				return []domain.Model{{ID: "b-model"}, {ID: "a-model"}, {ID: "b-model"}}, nil, nil
			},
		}),
	)

	models, _, err := application.ListModels(context.Background(), &domain.Bundle{
		Config: domain.BundleConfig{
			ModelAliases: map[string]domain.ModelAlias{
				"a-model": {ProviderID: domain.ProviderOpenAI, Model: "whatever"},
			},
		},
	})
	require.NoError(t, err)

	assert.Equal(t, []string{"a-model", "b-model"}, modelIDs(models))
}

// REPRO bug 2: allow rules targeting models are ignored by the listing —
// dispatch rejects models outside the allow pattern ("is not in
// allowlist", adapters/policy/matcher.go), so listing them promises a
// model the VK cannot actually call.
func TestListModels_FiltersModelsOutsideAllowRules(t *testing.T) {
	application := New(
		WithLogger(zap.NewNop()),
		WithProviders(&mockProvider{
			listFn: func(_ context.Context, _ []domain.Credential) ([]domain.Model, []domain.ModelDiscoveryGap, error) {
				return []domain.Model{{ID: "qwen3-14b"}, {ID: "gpt-4o"}}, nil, nil
			},
		}),
	)

	models, _, err := application.ListModels(context.Background(), &domain.Bundle{
		Config: domain.BundleConfig{
			PolicyRules: []domain.PolicyRule{
				{Pattern: "^qwen.*$", Type: domain.PolicyAllow, Target: domain.PolicyTargetModel},
			},
		},
	})
	require.NoError(t, err)

	assert.ElementsMatch(t, []string{"qwen3-14b"}, modelIDs(models),
		"gpt-4o is outside the model allow pattern; dispatch would 403 it")
}

// A typo'd policy pattern is skipped rather than failing the whole list
// (dispatch-time evaluation remains the enforcement authority), but the
// skip must be observable — a silently-dropped deny rule means a model
// stays listed even though the intent was to hide it.
func TestListModels_InvalidPolicyPatternLogsWarning(t *testing.T) {
	core, logs := observer.New(zapcore.DebugLevel)
	application := New(
		WithLogger(zap.New(core)),
		WithProviders(&mockProvider{}),
	)

	models, _, err := application.ListModels(context.Background(), &domain.Bundle{
		Config: domain.BundleConfig{
			AllowedModels: []string{"gpt-5-mini"},
			PolicyRules: []domain.PolicyRule{
				{Pattern: "(unterminated", Type: domain.PolicyDeny, Target: domain.PolicyTargetModel},
			},
		},
	})
	require.NoError(t, err)
	assert.ElementsMatch(t, []string{"gpt-5-mini"}, modelIDs(models),
		"an invalid pattern must not fail the whole list")

	entries := logs.FilterMessage("model policy rule has invalid pattern, skipping for listing").All()
	require.Len(t, entries, 1, "the skipped pattern must be logged, not silently dropped")
	assert.Equal(t, zapcore.WarnLevel, entries[0].Level)
}

// @scenario "GET /v1/models says so when a provider's catalog cannot be enumerated"
// @scenario "a failed catalog probe surfaces as a gap, not a silent empty list"
// Discovery gaps travel from the provider router to the caller untouched:
// they are how the HTTP surface tells a client that a provider the key
// can dispatch to contributed nothing to the list.
// Spec: specs/ai-gateway/provider-routing.feature
func TestListModels_ForwardsDiscoveryGaps(t *testing.T) {
	wantGaps := []domain.ModelDiscoveryGap{
		{ProviderID: domain.ProviderBedrock, Reason: domain.ModelDiscoveryNotEnumerable},
		{ProviderID: domain.ProviderOpenAI, Reason: domain.ModelDiscoveryProbeFailed},
	}
	application := New(
		WithLogger(zap.NewNop()),
		WithProviders(&mockProvider{
			listFn: func(_ context.Context, _ []domain.Credential) ([]domain.Model, []domain.ModelDiscoveryGap, error) {
				return []domain.Model{{ID: "claude-haiku-4-5", ProviderID: domain.ProviderAnthropic}}, wantGaps, nil
			},
		}),
	)

	models, gaps, err := application.ListModels(context.Background(), &domain.Bundle{})
	require.NoError(t, err)
	assert.ElementsMatch(t, []string{"claude-haiku-4-5"}, modelIDs(models))
	assert.Equal(t, wantGaps, gaps, "discovery gaps must reach the caller unchanged")
}

// A literal allowlist is authoritative and discovery never runs, so there
// is no gap to report: the list is exactly what the operator configured.
func TestListModels_LiteralAllowlistReportsNoGaps(t *testing.T) {
	application := New(
		WithLogger(zap.NewNop()),
		WithProviders(&mockProvider{
			listFn: func(_ context.Context, _ []domain.Credential) ([]domain.Model, []domain.ModelDiscoveryGap, error) {
				return nil, []domain.ModelDiscoveryGap{{ProviderID: domain.ProviderBedrock, Reason: domain.ModelDiscoveryNotEnumerable}}, nil
			},
		}),
	)

	_, gaps, err := application.ListModels(context.Background(), &domain.Bundle{
		Credentials: []domain.Credential{{ID: "mp-bedrock", ProviderID: domain.ProviderBedrock}},
		Config:      domain.BundleConfig{AllowedModels: []string{"claude-haiku-4-5"}},
	})
	require.NoError(t, err)
	assert.Empty(t, gaps, "no discovery ran, so no gap applies")
}

// A handled instance is listed under the handle-qualified spelling, because
// that is the only name that reaches THAT instance when the key holds two of
// one family: the bare id reaches whichever the chain order puts first. The
// listing and the dispatcher have to agree about which provider a name means.
func TestListModels_QualifiesAHandledInstanceByItsHandle(t *testing.T) {
	application := New(
		WithLogger(zap.NewNop()),
		WithProviders(&mockProvider{
			listFn: func(_ context.Context, _ []domain.Credential) ([]domain.Model, []domain.ModelDiscoveryGap, error) {
				return []domain.Model{
					{ID: "claude-sonnet-5", ProviderID: domain.ProviderAnthropic},
					{ID: "claude-sonnet-5", ProviderID: domain.ProviderAnthropic, Handle: "eu"},
				}, nil, nil
			},
		}),
	)

	models, _, err := application.ListModels(context.Background(), &domain.Bundle{
		Credentials: []domain.Credential{
			{ID: "cred-1", ProviderID: domain.ProviderAnthropic},
			{ID: "cred-2", ProviderID: domain.ProviderAnthropic, Handle: "eu"},
		},
	})
	require.NoError(t, err)
	assert.ElementsMatch(t, []string{"claude-sonnet-5", "eu/claude-sonnet-5"}, modelIDs(models))

	// owned_by is the vendor a client groups its picker by, so both entries
	// stay attributed to the family rather than to the handle.
	for _, m := range models {
		assert.Equal(t, domain.ProviderAnthropic, m.ProviderID, "model %q must keep its family", m.ID)
	}
}

// A handle-qualified alias target reaches the instance the handle names, so
// the listing has to judge that instance. The wire leaves "eu/claude-haiku-4-5"
// whole, because only the key's config tells a handle from a model id with a
// slash in it, and judging the whole string asked models_allowed about a model
// no provider serves. The alias then vanished from the list while dispatch
// served it.
// Spec: specs/ai-gateway/instance-routing-handle.feature
func TestListModels_ReadsAnAliasTargetingARoutingHandle(t *testing.T) {
	application := New(WithLogger(zap.NewNop()), WithProviders(&mockProvider{}))

	models, _, err := application.ListModels(context.Background(), &domain.Bundle{
		Credentials: []domain.Credential{
			{ID: "cred-1", ProviderID: domain.ProviderAnthropic},
			{ID: "cred-2", ProviderID: domain.ProviderAnthropic, Handle: "eu"},
		},
		Config: domain.BundleConfig{
			ModelAliases: map[string]domain.ModelAlias{
				"fast": {Model: "eu/claude-haiku-4-5"},
			},
			AllowedModels: []string{"claude-haiku-4-5"},
		},
	})
	require.NoError(t, err)
	assert.Contains(t, modelIDs(models), "fast")

	for _, m := range models {
		if m.ID == "fast" {
			assert.Equal(t, domain.ProviderAnthropic, m.ProviderID,
				"the alias is owned by the family behind its handle")
			assert.Equal(t, "eu", m.Handle, "the alias reaches the handled instance")
		}
	}
}

// An alias pinned to a handle on a row the key cannot dispatch to reaches
// nothing. Listing it would offer a name that is refused on use, and the
// surviving row of the same family must not answer for it.
// Spec: specs/ai-gateway/instance-routing-handle.feature
func TestListModels_DropsAnAliasPinnedToAnExcludedInstance(t *testing.T) {
	application := New(WithLogger(zap.NewNop()), WithProviders(&mockProvider{}))

	models, _, err := application.ListModels(context.Background(), &domain.Bundle{
		Credentials: []domain.Credential{
			{ID: "cred-1", ProviderID: domain.ProviderAnthropic},
		},
		Config: domain.BundleConfig{
			ModelAliases: map[string]domain.ModelAlias{
				"fast": {Model: "eu/claude-haiku-4-5"},
			},
			RoutingExcludedProviders: []domain.ExcludedModelProvider{
				{ID: "cred-2", ProviderID: domain.ProviderAnthropic, Handle: "eu"},
			},
		},
	})
	require.NoError(t, err)
	assert.NotContains(t, modelIDs(models), "fast")
}

// @scenario "A key's model list offers the alias that pins its Jev version"
// The sign-up screening's checkup reads this list to tell a key that allows
// its pinned model from one that does not. Spec: specs/ai-gateway/systemone-endpoint.feature
func TestListModels_OffersTheJevAliasOnATypeSafeKey(t *testing.T) {
	application := New(WithLogger(zap.NewNop()), WithProviders(&mockProvider{}))

	models, _, err := application.ListModels(context.Background(), &domain.Bundle{
		Credentials: []domain.Credential{{ID: "cred-typesafe", ProviderID: domain.ProviderTypeSafe}},
		Config: domain.BundleConfig{
			ModelAliases: map[string]domain.ModelAlias{
				"sign-up-screening": {ProviderID: domain.ProviderTypeSafe, Model: "jev-1.14.0"},
			},
			AllowedModels: []string{"typesafe/jev-1.14.0"},
		},
	})
	require.NoError(t, err)

	assert.Contains(t, modelIDs(models), "sign-up-screening")
}

// A TypeSafe credential serves only POST /v1/systemone: it neither muddles
// which provider a bare allowlist entry belongs to nor joins chat discovery.
// Spec: specs/ai-gateway/systemone-endpoint.feature
//
// @scenario "A key holding TypeSafe beside a chat provider lists and offers only the chat provider"
func TestListModels_IgnoresTheSurfaceOnlyProvider(t *testing.T) {
	creds := []domain.Credential{
		{ID: "cred-openai", ProviderID: domain.ProviderOpenAI},
		{ID: "cred-typesafe", ProviderID: domain.ProviderTypeSafe},
	}
	t.Run("a bare allowlist entry is still attributed to the chat provider", func(t *testing.T) {
		application := New(WithLogger(zap.NewNop()), WithProviders(&mockProvider{}))
		models, _, err := application.ListModels(context.Background(), &domain.Bundle{
			Credentials: creds,
			Config:      domain.BundleConfig{AllowedModels: []string{"gpt-5-mini"}},
		})
		require.NoError(t, err)
		require.Len(t, models, 1)
		assert.Equal(t, domain.ProviderOpenAI, models[0].ProviderID)
	})
	t.Run("discovery never asks the TypeSafe credential", func(t *testing.T) {
		var asked []domain.ProviderID
		application := New(WithLogger(zap.NewNop()), WithProviders(&mockProvider{
			listFn: func(_ context.Context, cs []domain.Credential) ([]domain.Model, []domain.ModelDiscoveryGap, error) {
				for _, c := range cs {
					asked = append(asked, c.ProviderID)
				}
				return nil, nil, nil
			},
		}))
		_, _, err := application.ListModels(context.Background(), &domain.Bundle{Credentials: creds})
		require.NoError(t, err)
		assert.Equal(t, []domain.ProviderID{domain.ProviderOpenAI}, asked)
	})
}
