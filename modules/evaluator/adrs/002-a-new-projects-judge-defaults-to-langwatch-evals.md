# ADR-002: A new project's LLM judge defaults to LangWatch Evals (preview) where it is released

**Status:** Proposed

**Behavioural contract:** [A new project's LLM judge defaults to LangWatch Evals (preview)](../specs/new-judge-default-model.feature)

**Related:** ADR-174 (the Instant Evals judge call is metered; the $1 free allowance), ADR-182 and
ADR-190 (the hosted judge's saved id and the router), ADR-252 (credits pay for LangWatch models API
calls), [issue #10859](https://github.com/langwatch/langwatch/issues/10859).

## Context

A new LLM judge is filled with the project's resolved default model, and when the project resolves
none, with a fixed provider model (`DEFAULT_MODEL`). A project that has not added a provider has no
key for that model, so its first judge cannot run. LangWatch Evals (preview) runs with no provider
key, and the judge picker already offers it where it is released (`use-instant-eval-judge-models.ts`).

## Decision

1. **A new project is one with no default model and no enabled model provider.** That is the state a
   project stays in until its first provider is saved, which also seeds its defaults
   (`model-provider-onboarding-defaults.service.ts`). A project's resolved default model always wins.
   Only an enabled provider that is not switched off and serves chat models counts
   (`isChatProvider`: a decision-only provider such as TypeSafe cannot run the default model, and
   the settings form is held until the starting value is applied); a provider list that cannot be read counts as
   a provider, so a failed read never moves a project onto a billed model.
   Rejected: "no default model" alone, which would move an older project that runs judges on its
   own key, and never saved a default, onto our billed model.
2. **Only where the picker offers LangWatch Evals (preview):** the hosted judge is released for the
   project (`instantEval.access.hostedReleased`, which covers self-hosted licences) and the judge
   router flag names it Evals. Anywhere else the fallback is unchanged.
3. **Only for the evaluators the hosted judge answers** (`llm_boolean`, `llm_score`,
   `llm_category`). Every other evaluator that takes a model keeps the provider fallback, since the
   hosted judge cannot run it.
4. **Only the form's starting value changes.** The fallback fills a new judge in the evaluator
   editor, the monitor check form and the Studio evaluator; the saved id is the one the picker saves
   (`langwatch/instant-evals`). Existing evaluators, and the SDK's runtime fallback, are unchanged.
   Rejected for now: the same fallback on the public API create (`createWithResolvedDefaults`). An
   API caller never sees the model before it is saved, so it would move onto a metered model
   unseen; it keeps refusing with `ModelNotConfiguredError` until that is decided
   ([issue #10900](https://github.com/langwatch/langwatch/issues/10900)).

## Money

An in-platform judge on the hosted model is an Instant Evals call: it draws the organisation's $1
free allowance and is then refused with the existing message, or metered for an organisation that
carries the Instant Evals price line (ADR-174 decisions 12 and 19). It never draws ADR-252 credits,
which pay only API calls. Trade-off: once the Instant Evals price is live, a usage-billed new
project that keeps the starting value is metered for it; the drawer shows the model before saving,
and the project can pick another.

## Consequences

- Positive: a new project's first judge runs without a provider key.
- Negative: the form waits for two more reads (hosted access and the provider list) before it fills.
- Follow-up: the SDK's runtime fallback in `evaluations-legacy.rest.ts` stays `openai/gpt-5`.
- Follow-up: a judge created through the public API in a new project ([#10900](https://github.com/langwatch/langwatch/issues/10900)).
