/**
 * Central registry of feature flags; unknown keys resolve to caller default.
 * Add a flag and call isEnabled(<key>, ...).
 */

import type { FeatureFlagExperiment } from "./feature-flag-experiment.ts";

export type FeatureFlagScope = "SYSTEM" | "PRODUCT";

export interface FeatureFlagDefinition {
  key: string;
  scope: FeatureFlagScope;
  defaultValue: boolean;
  /**
   * The default on a self-hosted install (`IS_SAAS` unset), where it differs from `defaultValue`:
   * a feature LangWatch Cloud rolls out that a self-hosted install never sees unless switched on.
   */
  selfHostedDefaultValue?: boolean;
  description: string;
  /** Surface for the operator UI; `null` for product flags. */
  family?: string;
  /**
   * Extra env-var name to honor on top of the auto-derived UPPERCASE(key)
   * name, for a flag migrating from an older, differently-named env var.
   */
  legacyEnvVar?: string;
  /**
   * Stored key the flag had before a rename, read while no row exists under `key`. A percentage
   * rule of that row draws its audience by `key`, so the rename picks other users or projects.
   */
  legacyStoredKey?: string;
  /**
   * Set to `false` to opt the flag out of the auto-derived
   * UPPERCASE(key) env-var override, leaving the operator store as the
   * only runtime lever.
   */
  envOverridable?: false;
  /**
   * What the flag resolves to while its operator row can't be read. Unset, the row the server
   * last read answers for up to five minutes, then the registry default; `"off"` or `"on"` makes
   * a switch fail to that value and never answers from a last read row. Env overrides win first.
   */
  whenUnreadable?: "off" | "on";
  /**
   * Present when the flag is a user-selectable experiment. Its effective
   * value is then base availability combined with tenant policy and the
   * individual's opt-in, rather than availability alone.
   */
  experiment?: FeatureFlagExperiment;
}

export interface FeatureFlagFamily {
  keyPrefix: string;
  /**
   * Optional required suffix narrowing a family to a specific generated
   * shape (e.g. `es-...-killswitch`), so unrelated keys sharing the
   * prefix aren't misclassified into it.
   */
  keySuffix?: string;
  scope: FeatureFlagScope;
  defaultValue: boolean;
  description: string;
  family: string;
}

/** The release flag for Scenario Connector steps (ADR-194), read by the scenario prefetch too. */
export const SCENARIO_CONNECTOR_FLAG_KEY = "release_scenario_connector_steps" as const;

export const FEATURE_FLAGS = [
  // ----- SYSTEM -----
  {
    key: "es-observability-anomaly-detection-killswitch",
    scope: "SYSTEM",
    defaultValue: false,
    description:
      "Disables anomaly detection and tenant-rate tracking without disabling the rest of the observability pipeline.",
    family: "Observability",
  },
  // Loop-prevention kill switch (PR #4048). Was a raw process.env read
  // (`LANGWATCH_DISABLE_CAUSALITY_LOOP_GUARD === "1"`), now a registered
  // SYSTEM flag so it can be flipped from the Ops UI without redeploy.
  // Env var still works via the standard env-override path.
  {
    key: "ops_es_causality_loop_guard_disabled",
    scope: "SYSTEM",
    defaultValue: false,
    description:
      "Disables the per-event evaluator causality-loop guard in the trace-processing subscriber. Emergency only; bypasses the safeguard that stopped the 2026-05 outage.",
    family: "Event sourcing",
    legacyEnvVar: "LANGWATCH_DISABLE_CAUSALITY_LOOP_GUARD",
  },
  // Strict PII kill switch. The native secrets and essential PII floor always
  // runs; this only sheds the strict pass (the PII model, or the check in the process).
  {
    key: "ops_pii_strict_redaction_disabled",
    scope: "SYSTEM",
    defaultValue: false,
    description:
      "Skips the strict PII redaction pass: the PII model, or the check inside the LangWatch process where the model does not run. The native secrets and essential PII redaction in the ingestion pipeline are unaffected. Emergency operator override to shed that load.",
    family: "Collector",
    legacyEnvVar: "OPS_PII_STRICT_PRESIDIO_REDACTION_DISABLED",
    legacyStoredKey: "ops_pii_strict_presidio_redaction_disabled",
  },
  {
    key: "ops_pii_presidio_fallback_enabled",
    scope: "SYSTEM",
    defaultValue: false,
    description:
      "Sends the PII checks that the PII model does not do to Presidio, then Google DLP, instead of the check inside the LangWatch process. Off by default. Emergency operator rollback; it needs a langevals with Presidio (LANGEVALS_ENDPOINT).",
    family: "Collector",
  },
  // Kill switch for the evaluator settings recovery (langwatch#6397): without
  // it, a prompt stored at the top level of `config` was silently dropped and
  // replaced by langevals' strict default, which scored every trace 0.
  {
    key: "ops_evaluator_settings_recovery_disabled",
    scope: "SYSTEM",
    defaultValue: false,
    description:
      "Disables recovery of evaluator settings stored at the top level of `config` on the online evaluation path. While on, such evaluators fall back to `monitor.parameters` and, when that is empty, run against the judge's own default prompt. Emergency operator rollback for langwatch#6397.",
    family: "Event sourcing",
  },
  {
    key: "ops_evaluation_payload_offload_disabled",
    scope: "SYSTEM",
    defaultValue: false,
    description:
      "Disables the oversized evaluator-inputs offload to durable object storage (ADR-040). While on, inputs flow inline and only the unconditional 8 MiB repository cap bounds the ClickHouse row. Emergency operator override for object-storage trouble.",
    family: "Event sourcing",
  },
  {
    key: "ops_stored_retention_rewrites_held",
    scope: "SYSTEM",
    defaultValue: true,
    selfHostedDefaultValue: false,
    description:
      "Holds the rewrites of stored rows to a new retention period on the shared ClickHouse servers (spec: modules/data-retention/specs/retention-rewrite-hold.feature). On, a longer period saved, a plan activation and an Apply on the data retention page are recorded and wait on the worker's queue; new data still follows the setting at once. An organization on its own ClickHouse server is never held. While a longer period waits, stored rows that reach their old, shorter date can still be deleted if automatic deletion is on, and turning the hold off does not bring them back, so turn it off as soon as the check is done. Off, the waiting rewrites run within ten minutes and new ones run at once; a waiting Apply never runs on a shorter period than it was asked with. A switch that cannot be read counts as on. On by default on LangWatch Cloud; off for self-hosted installs.",
    family: "Data retention",
    whenUnreadable: "on",
  },
  // Per-span token estimation kill switches resolve locally on the hot path.
  {
    key: "token-estimation-killswitch",
    scope: "SYSTEM",
    defaultValue: false,
    description:
      "Globally disables OTLP span token estimation in the collector. Emergency operator override; enabling skips the model-based token-count fill for spans missing usage metrics.",
    family: "Collector",
  },
  {
    key: "token-estimation-project-killswitch",
    scope: "SYSTEM",
    defaultValue: false,
    description:
      "Per-project disable for OTLP span token estimation. Operators can opt a single tenant out before reaching for the global switch.",
    family: "Collector",
  },

  // Per-organization gate for pulled provider usage cost (ADR-088),
  // checked once per pull run, not per item. Per-ORG rather than
  // per-project because pulled usage has no project of its own
  // (Decision 4, deferred).
  {
    key: "release_pulled_usage_cost_enabled",
    scope: "PRODUCT",
    defaultValue: false,
    description:
      "Records cost pulled from a provider's own usage report on the customer's usage screens (ADR-088). Off by default; enable per organization through an operator rule. With it off the puller writes audit rows only.",
    family: "Governance",
  },

  // Deliberately its own key, not a reuse of the flag above: that one gates
  // whether pulled cost is RECORDED, this one whether a superseded charge
  // is WITHDRAWN — one switch would make stopping bad withdrawals also stop
  // every good record.
  {
    key: "release_pulled_usage_retraction_enabled",
    scope: "PRODUCT",
    defaultValue: false,
    description:
      "Withdraws the superseded version of a pulled charge when a provider reissues it under a different currency, agent or spender, so a day does not total the same bill twice (ADR-088/ADR-128). Off by default; enable per organization via the operator store or a PostHog rule. With it off the reissue is still detected and logged, but nothing is withdrawn and the day keeps double-counting. For local dev use FEATURE_FLAG_FORCE_ENABLE=release_pulled_usage_retraction_enabled.",
    family: "Governance",
  },

  // ----- PRODUCT -----
  {
    key: "release_weekly_digest_enabled",
    scope: "PRODUCT",
    defaultValue: false,
    description:
      "Sends an organization's members the weekly digest email, one per member each Monday (enterprise/modules/digest, ADR-006). Off by default; enable per organization through an operator rule { organizationId } in /ops/feature-flags, then for everyone. Read when the week is planned and again when each email is sent, so switching it off stops that organization's emails not yet sent. Turned on mid-week, the organization starts with the next Monday's email. Staff test sends ignore it. For local dev use FEATURE_FLAG_FORCE_ENABLE=release_weekly_digest_enabled.",
  },
  {
    key: "release_pii_redaction_model_enabled",
    scope: "PRODUCT",
    defaultValue: false,
    description:
      "Sends an organization's strict PII analysis to the PII redaction model instead of the check inside LangWatch. Off by default; enable per organization through an operator rule. Only takes effect where the deployment names the model (PII_REDACTION_MODEL_ENDPOINT, a Lambda ARN or an HTTP address). Any failure of the model falls back to the check inside LangWatch, exactly as an organization with the flag off. It also shows the organization the Essential or Strict picker on the Data Privacy page, with Strict's price and example; off, the page is unchanged.",
  },
  {
    key: "release_pii_redaction_model_free",
    scope: "PRODUCT",
    defaultValue: false,
    description:
      "Records an organization's PII redaction model calls at a price of zero, our own cost still kept (ADR-201). Off by default; enable per organization through an operator rule for organizations that use the model for free. It does not let an organization use the model: release_pii_redaction_model_enabled does that. The Data Privacy page shows Strict as included for these organizations, with no price.",
  },
  {
    key: "release_pii_checks_need_payer",
    scope: "PRODUCT",
    defaultValue: false,
    description:
      "Runs an organization's PII evaluators, PII guardrails and /v1/pii calls on the PII redaction model only when an admin accepted its price and its bill or credits can be charged (spec: modules/data-privacy/specs/pii-checks-need-a-payer.feature). Without a payer an evaluation is skipped, a guardrail allows the traffic and /v1/pii answers 402 pii_checks_not_paid. Off by default, and then every check runs as before: free for an organization on release_pii_redaction_model_free, priced for any other. Enable per organization, or for everyone once the organizations that use these checks unpaid have been told. While it is on, LangWatch pays only for the traces of the organizations on the free list. LangWatch Cloud only; a self-hosted install never reads it.",
  },
  {
    key: "release_pii_checks_unpaid",
    scope: "PRODUCT",
    defaultValue: false,
    description:
      "Lets an organization run PII evaluators, PII guardrails and /v1/pii calls without a payer, for LangWatch's own organizations (spec: modules/data-privacy/specs/pii-checks-need-a-payer.feature). It wins over release_pii_checks_need_payer, and an organization on release_pii_redaction_model_free runs them at no price. Off by default; enable per organization through an operator rule. LangWatch Cloud only; a self-hosted install never reads it.",
  },
  {
    key: "release_pii_financing_cap_lifted",
    scope: "PRODUCT",
    defaultValue: false,
    description:
      "Lets the Strict PII check of an organization LangWatch pays for (release_pii_redaction_model_free) run past the monthly cap of 30 USD of model cost, where it otherwise stops until the 1st, UTC (spec: modules/data-privacy/specs/pii-model-financing.feature). Read once a minute per organization, so a stopped check starts again within a minute. It stays on in later months, where operators still get the alert at 20 USD. Off by default; enable per organization through an operator rule. LangWatch Cloud only; a self-hosted install never reads it.",
  },
  {
    key: "release_pii_redaction_model_split_enabled",
    scope: "PRODUCT",
    defaultValue: false,
    description:
      "Splits an organization's strict spans over 8,000 characters, whatever their length, across several PII redaction model calls instead of leaving them to the check inside LangWatch (ADR-207). Off by default; enable per organization through an operator rule, one organization until the Cloud load test passes. Takes effect only with release_pii_redaction_model_enabled on and the model reached as a Lambda function (PII_REDACTION_MODEL_ENDPOINT an ARN); an HTTP model never splits.",
  },
  {
    key: "release_strict_credits",
    scope: "PRODUCT",
    defaultValue: false,
    description:
      "Prepaid credits for Strict PII checks (ADR-250, spec: enterprise/modules/billing/specs/credits.feature). On, the organization sees a Credits box on Plan & billing and may buy one-off credits on LangWatch Cloud; each billable Strict check is paid from credits first, then by the monthly bill for usage-billed organizations, else it goes to the basic check inside LangWatch; the monthly report bills only what credits did not pay. Off by default; enable per organization through an operator rule. Off, Strict routing is exactly as before; credits already bought still pay the accepted Strict spend in the monthly report (ADR-250 decision 17), from the one balance model calls share (ADR-252); with release_model_credits off too, there is no Credits box and buying is refused with credits_unavailable. For local dev use FEATURE_FLAG_FORCE_ENABLE=release_strict_credits.",
  },
  {
    key: "release_model_credits",
    scope: "PRODUCT",
    defaultValue: false,
    description:
      "Prepaid credits pay for API calls to LangWatch models (ADR-252, spec: enterprise/modules/billing/specs/model-credits.feature). On, a System One or Decisions call on a langwatch/* model is paid from the organization's credits first, then by the monthly bill for usage-billed organizations; anyone else is refused with credits_required (never bought) or credits_exhausted (402), and API calls never draw the $1 Instant Evals free allowance. On also shows the Credits box and sells credits on LangWatch Cloud, as release_strict_credits does, so nobody is refused for credits they cannot buy; any credit bought pays for both. Off by default until launch, self-hosted included (where the licence decides and no balance is read); enable per organization through an operator rule. Off, a model call is admitted, priced and billed exactly as before. For local dev use FEATURE_FLAG_FORCE_ENABLE=release_model_credits.",
  },
  {
    key: "release_credits_auto_topup",
    scope: "PRODUCT",
    defaultValue: false,
    description:
      "Auto top-up of prepaid credits (ADR-253, spec: enterprise/modules/billing/specs/credits-auto-top-up.feature). On, the Add credits dialog offers an unticked Auto top-up box; a purchase with it ticked saves the card and records the agreement, and when billable spend leaves the balance under the threshold the card is charged the same amount plus tax on a one-off invoice, at most the monthly limit. Off by default; enable per organization through an operator rule, on LangWatch Cloud with a credits flag on. Off, the box is not offered and no top-up is charged; agreements are kept and resume when it is on again. For local dev use FEATURE_FLAG_FORCE_ENABLE=release_credits_auto_topup.",
  },
  {
    key: "release_instant_evals",
    scope: "PRODUCT",
    defaultValue: false,
    selfHostedDefaultValue: true,
    description:
      "The operator's switch for Instant Evals and the LangWatchQL eval functions, the judged columns that classify a conversation, a trace or any text a query projects. Off by default on LangWatch Cloud; enable per project or organization via a targeting rule, which is how an enterprise organization that asked gets them. On the hosted service this releases an enterprise organization only: a self-serve one is released by switching them on itself from the search bar, whatever this says. On by default on a self-hosted install, which needs nothing from this flag: one that judges through Connect is released by a license that names Instant Evals alone, and this never releases it; a project on its own decision model is released by that model alone; only an install that judges with its own classifier key, such as a development checkout, reads it, and an operator can still switch it off there. A deployment with no classifier configured keeps LangWatch's model unavailable either way.",
  },
  {
    key: "release_instant_eval_results",
    scope: "PRODUCT",
    defaultValue: true,
    description:
      "Keeps every trace-linked Instant Evals result in eval_results and recalls it before judging (ADR-189): a quick eval(), a run or a dashboard widget asking the same question of the same trace text with the same judge reuses the stored verdict instead of paying for a new judge call. On by default, on LangWatch Cloud and self-hosted; turn it off per project or organization via a targeting rule. Off, nothing reads or writes eval_results and every judgement is made as today. The usage report counts judged results only for organizations with it on.",
  },
  {
    key: "release_online_evaluations_editor",
    scope: "PRODUCT",
    defaultValue: true,
    description:
      "Runs an online evaluation whose evaluator version is an LLM judge on LangWatch's own TypeScript judge instead of the langevals service (ADR-238, spec: modules/evaluation/specs/online-evaluation-llm-judge.feature): one judge for pass/fail, score and category results, the failing answers marked on the evaluator (failOn) deciding the verdict, the cost priced at the call. The same judge answers an LLM judge run without an online evaluation: guardrails, evaluate API and SDK calls, scenarios, experiments and re-scores (spec: modules/evaluation/specs/evaluate-api-llm-judge.feature). It also lets a trace-level online evaluation's stored match plan decide which settled traces it judges, checked in memory in the trace filter language instead of the preconditions (ADR-239, spec: modules/evaluation/specs/online-evaluation-trace-matching.feature); a query monitor whose plan is version 1 judges nothing until it is saved again, and a plan that needs the micro-batch (a condition on another monitor's result, a text search, span details beyond one span name, an llm_readable_trace variable whose budget is not a whole-number literal, or a filter past 20 nodes) judges nothing on arrival and runs in the micro-batch instead. A judge on a decision model also asks its extra questions and reason codes in the same Instant Evals request as its verdict question: the extra answers go to the details and the reason is stored in the result's Reason column only when the run fails (ADR-240, spec: modules/evaluation/specs/online-evaluation-decision-questions.feature). An online evaluation whose evaluator version is inline code runs it as the code engine: a variable the code declares that the evaluation does not supply fails the run before the code starts, the code is stopped after 30 seconds, and a returned passed, score, label or details of the wrong type fails the run instead of being coerced (ADR-242, spec: modules/evaluation/specs/online-evaluation-code-engine.feature). It also stops an online evaluation at its dailyCapUsd or at a spent organization, team or project budget that blocks (ADR-275, spec: modules/evaluation/specs/online-evaluation-budgets.feature): each online run asks the gateway's spend ledger before its judge call, a run past a limit is skipped as daily_cap_reached or budget_exceeded, the first stop of a UTC day records one online_evaluation_capped fact, and the monitor reads cappedUntil (the next 00:00 UTC at the latest); guardrails, runs by hand and test runs are never stopped, and a ledger that was never readable lets the run through. It also answers evaluations.estimateOnlineEvaluationCost, the editor's cost strip: matched traces, judge calls and cost a day for a draft query, counted over the last 7 days, or the last 24 hours when the project sends more than 100,000 traces a day, and cached for 5 minutes by the normalised WHERE (ADR-243, spec: modules/evaluation/specs/online-evaluation-cost-estimate.feature); off, the estimate answers an issue and runs no count. It also lets a member test an unsaved trace-level online evaluation on up to 10 traces of the last 7 days its query matches (evaluations.testOnlineEvaluation): the draft evaluator runs on each as an online run would, nothing is reported, no action fires, the calls never count toward a daily cap, and each priced call is written as a Cost row of type EVALUATION_TEST (ADR-244, spec: modules/evaluation/specs/online-evaluation-test-it.feature); off, the test is refused with online_evaluation_test_unavailable. It also answers evaluations.previewOnlineEvaluationTest, the same reads listing the traces a test would run on with their variables, calling no judge and writing no cost, and a test may name some of them in traceIds to judge only those still matched; off, the preview is refused the same way. It also answers evaluations.listOnlineEvaluationSummaries, the online evaluations list (runs, result and cost per day over the last 7 days for every online evaluation from one ClickHouse statement, with cappedUntil), and evaluations.getOnlineEvaluationResults, the Results tab (one evaluation over any window up to 400 days, charted by hour, day or week, with label share, score spread and a split by evaluator version); both count online and backfill runs from evaluation_runs by when each ran (ADR-245, spec: modules/evaluation/specs/online-evaluation-results.feature), and off, both refuse with online_evaluations_editor_not_enabled. It also answers evaluations.listOnlineEvaluationLatestResults, the Results tab's newest results of one evaluation under the same counting rules, each one's details redacted and cut at 200 characters; off, it refuses the same way. It also shows the online evaluation editor at /<project>/online-evaluations/new, opened from the online evaluations page: What to evaluate shows one query as Plain words, Variables and Query, parsed through monitors.describeQuery after each pause in typing, with the cost strip under it (spec: modules/monitor/specs/online-evaluation-editor-what-to-evaluate.feature), and off, the page offers only the drawer and the editor address is not found. It also records the result columns on every online evaluation run of a project: why it ran (Origin), the kind of evaluator (Engine), what the judge read (JudgedOn), the reason code on a fail (Reason), the conversation (ConversationId) and the cost in US dollars (CostUsd), queryable on the LangWatchQL evaluations view (spec: modules/evaluation/specs/evaluation-result-columns.feature); records the engine each evaluator save derives on the evaluator and its new version (ADR-234, modules/evaluator/specs/evaluator-engine.feature); and gives the project's online evaluations their query fields (query, level conversation or batch, end rule, schedule, daily cap and match plan, ADR-235). It also runs a trace-level online evaluation whose query needs ClickHouse (a custom condition, a text search, a condition on another evaluation's result, span details beyond one span name, or a variable only ClickHouse can fill) as a one-minute micro-batch per project (ADR-246, spec: modules/evaluation/specs/online-evaluation-microbatch.feature): each settled trace is queued per monitor in Redis for up to 24 hours, a global tick every 60 seconds sends one run per project with queued traces, which checks up to 1,000 traces per pass with one page pass of the stored statement as the project and judges each matched trace with the variables the statement selected, its spend counted in the daily cap; a trace not projected yet is checked again on the next ticks, up to 3. A query that reads another evaluation's result is queued when that result lands instead of when the trace settles, and its judge reads the result as upstream_result and upstream_details; saves refuse loops and chains longer than three evaluations (ADR-254, spec: modules/evaluation/specs/online-evaluation-dependent.feature). The editor also lets a member write a custom SQL condition and says when a query runs once a minute. Off, monitor reads omit the query fields and writes that send them are refused, runs record none of the result columns (they read as null) and saves record no engine (readers derive it). It also lets the topic:move-daily-to-evaluation step move each of the organization's projects with topics from the daily topic clustering to a topic clustering online evaluation and, in later passes of 5 minutes an hour, write the last 30 days of its topics as backfill results of that evaluation, which are not billed and start no automation or other evaluation (ADR-266, spec: modules/topic/specs/topic-move-to-evaluation.feature); off, or with no NLP service configured, the project keeps the daily clustering and the step holds it. On by default, on LangWatch Cloud and self-hosted; a stored rule that cannot be read answers the default, on. To go back, turn it off per project or organization via a targeting rule, or for the whole installation with RELEASE_ONLINE_EVALUATIONS_EDITOR=0. Off, every LLM judge runs on langevals as before and an online evaluation without a query, or with the one the upgrade moved, runs on its preconditions while any other query judges nothing, a decision model judge asks its verdict question alone, a code evaluator runs as leniently as before, no daily cap or budget stops an online evaluation, and a plan that needs the micro-batch judges nothing on arrival; workflow and other evaluators are unchanged either way.",
  },
  {
    key: "release_guardrails_block_unjudged",
    scope: "PRODUCT",
    defaultValue: false,
    selfHostedDefaultValue: false,
    description:
      "Makes a guardrail called over REST or an SDK pass only what its evaluator judged (ADR-282, spec: modules/evaluation/specs/guardrail-api.feature): a call whose evaluator skips, fails, misses a variable or takes longer than 30 seconds answers passed: false with a code, and a thread_id or a variable sent at the top level of the body is read. Off by default, on LangWatch Cloud and self-hosted; turn it on per project or organization via a targeting rule, or for the whole installation with RELEASE_GUARDRAILS_BLOCK_UNJUDGED=1. Off, a skipped or failed evaluator answers passed: true, except PII detection that failed, any evaluator that ran out of time and one this server cannot run, whether or not release_online_evaluations_editor is on. Guardrails on a virtual key keep answering as before the editor, and calls that are no guardrail are the same either way.",
  },
  {
    key: "release_instant_evals_own_decision_model",
    scope: "PRODUCT",
    defaultValue: true,
    description:
      "Lets an organization run Instant Evals on its own decision model and key, picked in the Instant Evals column of Default models (ADR-182). On by default; switch it off fleet-wide or per organization. A run on an own key is not metered by LangWatch and skips the free budget, but a gateway budget set to block still applies. Off, the column offers LangWatch Instant (preview) only, new picks of any other model are refused, and a project that already picked one skips its Instant Evals as not configured; it is never moved onto the billed LangWatch model.",
  },
  {
    key: "instant_evals_hosted_disabled",
    scope: "PRODUCT",
    defaultValue: false,
    description:
      "Switches LangWatch's hosted models (Instant, Evals and Judge) off for an organization, whatever its plan. Off by default; turn it on for one organization with a targeting rule { organizationId }. On, the organization is never released onto the hosted model: not by release_instant_evals, its own Instant Evals switch, or a license. It is offered no switch, Default models does not list LangWatch Instant (preview), and no run, judged query, search-bar route or LLM-judge evaluation calls a hosted model. The judge module refuses every other call too, naming the reason: guardrails, scenario judgements, the LangWatch models API and calls through a license (spec: modules/instant-eval-judge/specs/instant-eval-judge-hosted-switches.feature). It refuses while this cannot be read. A server keeps this for up to 5 seconds, and answers its last read of it for up to 5 minutes while the flag store cannot be read. Its own decision models, picked in the Instant Evals column of Default models, keep running. LangWatch PII Redaction is not covered: it is LangWatch's own model on LangWatch's own servers, with no outside provider, and has its own settings.",
  },
  {
    key: "instant_evals_hosted_classifier_only",
    scope: "PRODUCT",
    defaultValue: false,
    description:
      "Keeps an organization on LangWatch's single hosted classifier, for one that may have its text read by one provider only (spec: modules/instant-eval-judge/specs/instant-eval-judge-hosted-switches.feature). Off by default, and off changes nothing; turn it on for one organization with a targeting rule { organizationId }. On, no call of the organization is routed, whatever release_instant_evals_judge_router, release_instant_evals_search_router and the release_instant_evals_routed flags say: the hosted classifier answers Instant and Evals questions at its flat price, and what only an LLM answers (LangWatch Judge, scenario judgements, a JSON schema an LLM writes) is refused with the reason. A deployment whose route table has no hosted classifier refuses every call of the organization. The judge module refuses while this cannot be read. Own decision models are not affected. LangWatch PII Redaction is not covered: it is LangWatch's own model on LangWatch's own servers, with no outside provider, and has its own settings. instant_evals_hosted_disabled wins over this one, so both can be on. To move an organization from instant_evals_hosted_disabled to this one, turn this on, wait six minutes (a server keeps each flag for up to 5 seconds, and answers its last read of it for up to 5 minutes while the flag store cannot be read), then turn the other off.",
  },
  {
    key: "release_instant_evals_judge_router",
    scope: "PRODUCT",
    defaultValue: true,
    selfHostedDefaultValue: false,
    description:
      "Routes an organization's Instant Evals judgements through the LangWatch Judge router: a decision model answers what it is sure of and an LLM answers the rest, priced by the summed cost of every call. On by default on LangWatch Cloud; turn it off per organization via a targeting rule. Off by default on a self-hosted install, whose judgements through Connect carry no route, so it never offers routing unless an operator switches it on. On, the judge picker names LangWatch's hosted model LangWatch Evals (preview), and an LLM judge on it (saved as langwatch/instant-evals, or on langwatch/evals-preview) sends the llm_judge route where the project's Instant Evals column is LangWatch's; a judge on langwatch/instant-preview is never sent the llm_judge route by this flag (release_instant_evals_routed may route its yes or no questions), and any judge answered by an own decision model is never routed. Off, the picker names it LangWatch Instant (preview), no caller sends a route, and every judgement is the single hosted classifier call it is today. The route table and prices are deploy-time configuration; with none set, as on a self-hosted install, every slot goes to the hosted classifier at its published rate, so the answer and the cost are today's.",
  },
  {
    key: "release_instant_evals_search_router",
    scope: "PRODUCT",
    defaultValue: false,
    selfHostedDefaultValue: false,
    description:
      "Sends an organization's judged LangWatchQL queries through the LangWatch Judge router with the search route (ADR-190 decision 13): a decision model answers each question and an LLM answers the ones it is least sure of. Off by default everywhere; enable per organization with a targeting rule. A project on its own decision model, and an install judging through Connect, never send the route; a self-hosted install with its own classifier key routes once an operator switches the flag on. On, each query is held at its cost ceiling and charged at the summed cost of its calls plus the one markup, never past the ceiling. Off, a judged query is the single hosted classifier call at its published rate. Instant Eval runs are never routed by this flag; release_instant_evals_routed routes judged queries too, so a query routes when either flag is on. Separate from release_instant_evals_judge_router, which routes LLM-judge evaluations only.",
  },
  {
    key: "release_instant_evals_routed",
    scope: "PRODUCT",
    defaultValue: false,
    selfHostedDefaultValue: false,
    description:
      "Routes every use of LangWatch Instant (preview) through the LangWatch Judge router for an organization, with the search route: Instant Eval runs, judged LangWatchQL queries, LLM judges shown as LangWatch Instant (preview), and the yes or no calls of /v1/decisions (predicate) and /v1/systemone (yes_no). Off by default everywhere; enable per organization with a targeting rule { organizationId }. Only calls whose questions are all yes or no, at most 20 of them, are routed; score, category and mixed calls and a guardrail need release_instant_evals_routed_every_call; an own decision model is never routed, and an install judging through Connect and the search-bar sentence routing keep the single hosted classifier call while the route table names one. A run is created with a cost ceiling, and its shown maximum, its free-budget hold and the most it can be charged are that ceiling at the markup; a run keeps the decision it was created with, so turning the flag off never changes a run in flight. A single routed call is admitted on the free plan only when its own worst case fits in the free dollar beside the holds already taken, and it holds that worst case until it settles to its real charge; otherwise it is answered by today's single call, until the free dollar is spent, and so is a run whose maximum does not fit. Charged at the summed cost of the calls plus the one markup. Before the first organization, change the listed Instant price (0.0546 USD per million input tokens) or mark it as an average, since a routed call costs about 2.6 times that. Turn it on only after the release is fully rolled out and the search slots are in the deployed route table, since a table with none keeps every call on the hosted classifier, and after the online evaluation editor's cost estimate for a yes or no judge on LangWatch Instant is priced at the routed rate, since it still shows the classifier rate, about 2.6 times too low. A person must also confirm every routed provider is on the sub-processor list. release_instant_evals_search_router still routes judged queries alone.",
  },
  {
    key: "release_instant_evals_routed_every_call",
    scope: "PRODUCT",
    defaultValue: false,
    selfHostedDefaultValue: false,
    description:
      "Routes every call of LangWatch Instant (preview) for an organization, whatever it asks: yes or no, score, category and mixed calls, calls over 20 questions, and guardrails (ADR-190 decision 18). Works alone; release_instant_evals_routed is not needed beside it. Off by default everywhere; enable per organization with a targeting rule { organizationId }. A guardrail sends the same route as the same check run directly, with 5 s for its first try and 12 s in all. An own decision model is never routed. A call is admitted on the free plan and charged as release_instant_evals_routed says. Turn it on only after score and category answers and their guardrail latency are measured on the deployed route table. It changes nothing once the route table names no hosted classifier (jev) backend: from then on every call is routed whatever this flag says.",
  },
  {
    key: "release_langwatch_judge_preview",
    scope: "PRODUCT",
    defaultValue: false,
    selfHostedDefaultValue: false,
    description:
      "Offers LangWatch Judge (preview), LangWatch's hosted model for the scenario judge, to an organization. Off by default; turn it on for one organization with a targeting rule { organizationId }. On, the Judge column of Default models and the scenario and suite judge pickers list LangWatch Judge (preview) as pickable, and a run whose judge is langwatch/judge-preview is judged by the LangWatch Judge router: every criterion is routed as its own question, and each billed turn decision and the final verdict is billed as its own Instant Evals spend row under the model langwatch-judge-preview (the verdict row counts the criteria, a turn decision row counts 1). Off, no judge picker lists it, saving it as the Judge default is refused, and a run that holds it (from a scenario, a suite, a run or Default models) is refused before it starts with a message naming the model and the fix. No column but Judge may hold it under either setting. Off by default on a self-hosted install. Turned on there, the pickers list it, but every run that holds it is refused before it starts: the model runs on LangWatch Cloud only. The route table and prices are deploy-time configuration (INSTANT_EVAL_JUDGE_ROUTES and INSTANT_EVAL_JUDGE_PRICING); until the table names a scenarioDecision backend, every run that holds it is refused before it starts, so turn the flag on only after that.",
  },
  {
    key: "release_langwatch_judge_full_trace",
    scope: "PRODUCT",
    defaultValue: false,
    selfHostedDefaultValue: false,
    whenUnreadable: "off",
    description:
      "Shows LangWatch Judge (preview) the contents of a long scenario trace instead of the list of its spans. Off by default everywhere; turn it on for everyone with the switch, or for one organization or project with a targeting rule. It is read once when a run is prepared, so a run already going keeps the trace it sends. The note in the verdict follows the switch at that moment. On, a trace whose digest is past the scenario SDK's limit is sent with its contents, its longest values shortened to fit 200,000 bytes, and the verdict says when something was shortened. Off, or when it cannot be read, the judge gets the span list as before. It changes nothing for any other judge model, nor where release_langwatch_judge_preview is off.",
  },
  {
    key: "release_lwql_workbench",
    scope: "PRODUCT",
    defaultValue: false,
    selfHostedDefaultValue: true,
    description:
      "Gates the whole LangWatchQL surface: the Custom query workbench UI, the analytics.lwql tRPC endpoints and building widgets on a dashboard. Off by default on LangWatch Cloud, where targeting rules and the operator store roll it out. On by default on a self-hosted install; an operator switches it off per project or organization with a targeting rule. An install whose LangWatchQL backend is not provisioned refuses each query by name (lwql_not_provisioned) instead of running it.",
  },
  {
    key: "release_lwql_keyed_floor_more_views",
    scope: "PRODUCT",
    defaultValue: false,
    description:
      "Sends a LangWatchQL read of evaluations, simulations or coding_sessions bounded below on its time column to its keyed floored twin, which dedups only the keys with a version from that bound instead of the project's whole history; for coding_sessions it narrows the dedup set, not the outer scan. The memory saving is not yet measured, so keep it off until it is (analytics ADR-006, amendment 2026-12-11). On for a run only when on for every project it reads; a lookup that fails or takes over a second reads as off. Off: every read of them is sent as written, as before.",
  },
  {
    key: "release_lwql_require_time_bound",
    scope: "PRODUCT",
    defaultValue: false,
    description:
      "Refuses a LangWatchQL read of a view that dedups or joins over its whole history (traces, trace_metrics, evaluations, simulations, coding_session_events and the other latest-in-order views) when the SELECT that reads it has no lower bound on the view's time column the scan can use: HTTP 400 lwql_not_permitted with a TIME_RANGE_REQUIRED violation naming the view and the rewrite (analytics ADR-010). On for a run only when on for every project it reads; a lookup that fails or takes over a second reads as off. Off: such reads run as before and earn the UNBOUNDED_TIME_RANGE note.",
  },
  {
    key: "release_langwatch_models_api",
    scope: "PRODUCT",
    defaultValue: false,
    description:
      "LangWatch models on the gateway: a LangWatch API key holding models:call lists LangWatch's own models with prices and calls System One, Decisions and the PII endpoints. Off by default; enable per organization with a targeting rule.",
  },
  {
    key: "release_ui_models_enabled",
    scope: "PRODUCT",
    defaultValue: false,
    description:
      "The LangWatch Models product: its entry in the product switcher, its sidebar and its Overview and Usage pages under /gateway/models. Off by default, in the cloud and self-hosted alike; enable per organization with a targeting rule, or locally with FEATURE_FLAG_FORCE_ENABLE=release_ui_models_enabled. Off, its pages answer 404. Specs: modules/navigation/specs/models-product.feature, modules/gateway/specs/langwatch-models-overview.feature, modules/gateway/specs/langwatch-models-usage.feature.",
  },
  {
    key: "release_onboarding_models_card",
    scope: "PRODUCT",
    defaultValue: false,
    description:
      "Offers LangWatch Models in the guided onboarding: a fifth card on the value step only; the provider step is unchanged. Needs release_ui_models_enabled too; cloud only, self-hosted never shows it. A brand-new organization has no id to target yet, so use a user, email-domain or percentage rule. Turn it on only after this release has reached every pod: an older pod cannot read the new `models` path and would drop the organization's guided progress. A rollback needs more than turning it off: an organization that stored a `models` pick keeps it, and the older image then drops that organization's whole guided progress on its next write, so clear stored `models` picks first. While it is off for a person the server also refuses the `models` path, at every door, and leaves a stored one out of what it answers. Specs: specs/features/onboarding/guided-welcome-takeover.feature.",
  },
  {
    key: "release_ui_ai_gateway_menu_enabled",
    scope: "PRODUCT",
    defaultValue: true,
    description:
      "Surfaces the AI Gateway menu in the project sidebar. On by default; operators can hide it per project with a targeting rule.",
  },
  {
    key: "release_ui_beta_annotations_trained_enabled",
    scope: "PRODUCT",
    defaultValue: false,
    legacyEnvVar: "NEXT_PUBLIC_FEATURE_BETA_ANNOTATIONS_TRAINED",
    description:
      "Offers the trained annotations evaluator in evaluator selection. Off by default; operators can enable it per project or organization.",
  },
  {
    key: "release_scenario_go_runner_enabled",
    scope: "PRODUCT",
    defaultValue: false,
    description:
      "Runs a project's non-voice scenario runs on the Go scenario runner shipped in the worker image instead of the Node scenario child. Off by default; enable per project or organization via the operator store. Voice runs always stay on the Node child, and a worker without the binary keeps every run on Node.",
  },
  {
    key: SCENARIO_CONNECTOR_FLAG_KEY,
    scope: "PRODUCT",
    defaultValue: true,
    description:
      "Runs a Scenario Connector agent's setup, call and teardown blocks in the code runner (ADR-194). On by default on cloud and self-hosted; it stays only as a kill switch, turned off per project (or organization) with a targeting rule, or for a whole install with RELEASE_SCENARIO_CONNECTOR_STEPS=0. On, the Scenario Connector card shows in the new-agent list. Off, the card is hidden and a run of a connector agent records that connector steps are not released for the project, ends as an error and is not scored, and no block reaches the code runner.",
  },
  {
    key: "release_voice_agents_enabled",
    scope: "PRODUCT",
    defaultValue: false,
    description:
      "Voice agents: register an ElevenLabs agent, talk to it, call it from a run, and run scenarios with a simulated caller. Off by default; enable per project or organization via the operator store.",
  },
  // Per-project gate for transient S3 spool at ingestion edge; ON by default
  // (ADR-022).
  {
    key: "release_trace_blob_offload",
    scope: "PRODUCT",
    defaultValue: true,
    description:
      "Routes over-threshold OTLP spans through a transient S3 spool at the ingestion edge so oversized attribute values reach the trace intact (ADR-022). On by default; switch it off fleet-wide or per project to keep spans inline. Deployments with no reachable object storage keep ingesting either way: the edge falls back inline. Both routes keep attribute values up to 8 MiB whole.",
  },
  // Externalizes inline media to the stored-objects store at the ingestion edge; ON by default
  // for cloud and self-hosted alike (specs/trace-processing/trace-media-blob-extraction.feature).
  {
    key: "release_trace_media_extraction",
    scope: "PRODUCT",
    defaultValue: true,
    description:
      "Externalizes inline media (audio, images, files) from span content into the stored-objects store at the ingestion edge, replacing base64 payloads with stored-object references, so a recording past the 8 MiB attribute cap survives. Stored media expires with the project's trace retention. On by default; switch it off fleet-wide or per project to keep media inline. Projects with content-drop rules never store media; a store that refuses a write keeps that media inline.",
  },
  {
    key: "release_ui_ai_governance_enabled",
    scope: "PRODUCT",
    // On by default (ADR-038 Decision 7); pinned with auth-cli device-login
    // fallback (governanceGaDefaults.unit.test.ts
    // enforces it).
    defaultValue: true,
    description:
      "Gates the personal keys, admin oversight, RoutingPolicy, IngestionSource UI surfaces, the onboarding intent fork, and the org Primary use setting (ADR-038). On by default; switch off per org via the operator store (or deployment-wide via RELEASE_UI_AI_GOVERNANCE_ENABLED=0) to hide governance and refuse AI-tools device login. Distinct from release_ui_ai_gateway_menu_enabled: the gateway product ships on its own flag.",
  },
  {
    key: "release_ui_governance_billed_cost_enabled",
    scope: "PRODUCT",
    defaultValue: false,
    description:
      "Reveals Costs and the Platform preview pages (Insights, Analytics, Signals & Alerts) and their sidebar items. Composed ON TOP of release_ui_ai_governance_enabled: the section flag off still hides everything. Default off. Costs renders billed/gateway amounts and seat counts; the unfinished Billed address stays unavailable. Enable per organization via the operator store; for local dev use FEATURE_FLAG_FORCE_ENABLE=release_ui_governance_billed_cost_enabled. Specs: specs/ai-gateway/governance/governance-home-routing.feature, specs/governance/governance-cost-screen.feature.",
    family: "Governance",
  },
  // ADR-034 Phase 3 — routes analytics getTimeseries reads to the slim
  // `trace_analytics` / rollup `trace_analytics_rollup` tables (Phases 1+2)
  // when the query shape allows. OFF (default) = legacy trace_summaries reads
  // unchanged. The router (`pickAnalyticsTable`) is the SINGLE place that
  // chooses; this flag gates whether the router runs at all per project.
  {
    key: "release_event_sourced_analytics_read",
    scope: "PRODUCT",
    defaultValue: false,
    description:
      "Routes analytics getTimeseries reads to the slim trace_analytics / rollup trace_analytics_rollup tables (ADR-034 Phases 1+2) when the query shape allows. Off = legacy trace_summaries reads unchanged.",
  },
  // ADR-034 Phase 3 tripwire — when ON, runs both the routed query AND the
  // legacy `trace_summaries` query in parallel and logs a structured warning
  // on divergence beyond a small numeric tolerance. Returns the routed result
  // either way; thin wrapper, no read-path duplication beyond the comparison.
  // Disabled by default; flipped on per-project during canary.
  {
    key: "release_event_sourced_analytics_read_tripwire",
    scope: "PRODUCT",
    defaultValue: false,
    description:
      "Tripwire for ADR-034 Phase 3: when ON alongside release_event_sourced_analytics_read, runs the routed and legacy trace_summaries queries in parallel and logs divergence beyond a small tolerance. Returns the routed result either way.",
  },
  // SYSTEM on purpose despite being a product surface: the Langy rollout is
  // decided solely by the internal flag store — never an env var
  // (envOverridable: false) — so /ops/feature-flags is the one lever.
  {
    key: "release_langy_enabled",
    scope: "SYSTEM",
    defaultValue: false,
    envOverridable: false,
    family: "Langy",
    description:
      "Opens the Langy in-product assistant, with no staff or identity bypass. Off by default and managed only through the operator store; environment overrides are deliberately disabled.",
  },
  {
    key: "release_langy_api_key_turns_enabled",
    scope: "SYSTEM",
    defaultValue: false,
    envOverridable: false,
    family: "Langy",
    description:
      "Lets a project API key start and continue Langy turns over the public REST surface (spec: specs/langy/langy-api-key-turns.feature). Strictly narrower than release_langy_enabled and ANDed with it: this flag opens a new way in for an actor who already has Langy, and never grants Langy itself. Off = the REST surface 404s and only the browser can start a turn, which is the rollback position — turning it off cannot break the in-product assistant. Internal flag store only, so the /ops/feature-flags toggle is the one lever.",
  },
  {
    key: "personal_projects_overseer",
    scope: "SYSTEM",
    defaultValue: false,
    whenUnreadable: "off",
    family: "Personal projects",
    description:
      "Overseer access to members' personal projects, per organization by a targeting rule. Off by default. On, the organization's admins are overseers and may look inside; the owner alone changes what is inside. Read by the personal project rule.",
  },
  {
    key: "release_langy_team_enabled",
    scope: "SYSTEM",
    defaultValue: true,
    whenUnreadable: "off",
    family: "Langy",
    description:
      "Team Langy (ADR-232 decision 17, spec: specs/langy/team-conversation.feature): a new conversation records its scope and may be a team conversation of its project. On by default on cloud and self-hosted, so team Langy is on wherever release_langy_enabled is on; it stays only as a kill switch, turned off per project (or organization) with a targeting rule, or for a whole install with RELEASE_LANGY_TEAM_ENABLED=0. Off, every new conversation is private and records nothing new, team conversations are hidden and none is deleted, exactly as before team Langy.",
  },
  {
    key: "release_langy_ui_actions",
    scope: "SYSTEM",
    defaultValue: true,
    envOverridable: false,
    family: "Langy",
    description:
      "Lets the agent drive the open page through typed UI actions (spec: specs/langy/langy-ui-actions.feature): `langwatch ui call` dispatches a manifest-validated action over the turn's live stream, the attached page claims and executes it, and the result returns to the agent in the same call. Off = the dispatch surface 404s like it was never deployed and the panel ignores `ui` stream entries; the rollback position loses live page control and nothing else. Managed only from the internal flag store (/ops/feature-flags).",
  },
  // SYSTEM: the sign-in rail is asked before anybody is signed in, so the deployment answers.
  {
    key: "release_sign_in_with_claude",
    scope: "SYSTEM",
    defaultValue: false,
    selfHostedDefaultValue: true,
    family: "Sign-in",
    description:
      "Offers Sign in with Claude where it is mounted (ADR-268): on the sign-in and sign-up rail, in the settings Connect menu, and through its start and link routes. Off = Claude is offered nowhere and a direct start is refused with CLAUDE_SIGN_IN_UNAVAILABLE; accounts already linked keep their row. Off on LangWatch Cloud until Anthropic approves its OAuth app; on for self-hosted installs, which register their own. Turn it on for the whole deployment: every surface asks the server with no person in view, so a rule naming people or organizations never matches, and a rule matching everyone turns it on everywhere.",
  },
  {
    key: "ops_agent_access_enabled",
    scope: "SYSTEM",
    defaultValue: false,
    envOverridable: false,
    family: "Ops",
    description:
      "Opens ops agent access (ADR-202): operators enrol coding agents on /ops/agents and approve each one-hour access request with a passkey. Takes effect only where cloud ops is on. Off = every staff access route and procedure answers not found, and keys already minted are refused at the gate.",
  },
  {
    key: "release_dashboards",
    scope: "PRODUCT",
    defaultValue: false,
    description:
      "Opens the Dashboards area (/[project]/dashboards): the Agent Flight Deck and the member's own boards, as a product in the product switcher and saved-dashboards list (spec: modules/dashboard/specs/dashboards-v1.feature). With release_lwql_workbench also on, members build and edit widgets on boards. While it is on, Langy offers its dashboard-widgets skill instead of lwql-charts. Default off; while off the area answers not-found and the sidebar shows no entry. Legacy analytics is untouched either way. Force-enable in dev via FEATURE_FLAG_FORCE_ENABLE=release_dashboards.",
  },
  {
    key: "release_dashboards_in_every_product",
    scope: "PRODUCT",
    defaultValue: true,
    description:
      'Shows the Dashboards section in the Gateway and Coding agents sidebars as well as in LLM Ops (spec: modules/navigation/specs/product-sidebars.feature). Those pages are about no project, so the section, titled "Dashboards", works in the project LLM Ops would open: it lists the boards pinned there, and its "+" and menus offer what the member\'s grants in that project allow. Needs release_dashboards and analytics:view in that project; with no project for LLM Ops to open there is no section. Governance shows no Dashboards section either way. Default on; while off only LLM Ops shows the Dashboards section. Turn it off from the operator store (/ops/feature-flags), or in dev with RELEASE_DASHBOARDS_IN_EVERY_PRODUCT=0.',
  },
  {
    key: "release_dashboards_organization_area",
    scope: "PRODUCT",
    defaultValue: false,
    description:
      "Opens the organization-wide Dashboards area (ADR-002 in modules/dashboard; spec: modules/dashboard/specs/dashboards-organization-area.feature): the /dashboards library of every board the member may see, boards opened by id at /dashboards/<id>, the org-level templates and From LangWatch pages, and Dashboards in the product switcher and rail opening the library. Still needs release_dashboards; both are evaluated for the organization, and the area exists only while at least one of its projects has Dashboards on. With release_dashboards_in_every_product also on, each of those products' sidebars lists its own boards. Default off; while off /dashboards forwards to the member's project as before. Force-enable in dev via FEATURE_FLAG_FORCE_ENABLE=release_dashboards_organization_area.",
  },
  {
    key: "release_insights",
    scope: "PRODUCT",
    defaultValue: false,
    description:
      "Opens the Insights inbox (/[project]/insights): each person's own saved insights for the project, which only they read, in Inbox, Stale and Archived folders, the Team feed, whose insights every member with analytics:view on the project reads, the LLM Ops sidebar entry with its unread count, and the topbar bell. Also opens GET /api/insights/{insightId}/reactions, each member's reactions to a team insight, for any key with analytics:view (specs: modules/insight/specs/insight-inbox.feature, modules/insight/specs/insight-team-feed.feature). Default off; while off the page answers not-found, the chrome shows nothing and every insights procedure and REST read refuses with insights_not_enabled. Force-enable in dev via FEATURE_FLAG_FORCE_ENABLE=release_insights.",
  },
  {
    key: "release_insight_actions",
    scope: "PRODUCT",
    defaultValue: false,
    description:
      "On top of release_insights: an insight card acts like a feed card, with up to three actions a daily run or a team Langy turn proposed, an optional draft preview, and a Comment, Postpone and Done row; the card menu and the page header copy directions for an outside agent; GET /api/insights lists the key owner's own insights, and GET /api/insights/{insightId} reads one of them or one of the project's team insights (specs: modules/insight/specs/insight-feed-card-actions.feature, modules/insight/specs/insight-team-feed.feature). Default off; while off a daily run neither asks for nor stores actions or a draft, a new team insight stores no actions, the card looks as before, and insights.runAction, insights.comment, insights.postpone and those two REST reads refuse with insight_actions_not_enabled; the reactions read needs only release_insights. Force-enable in dev via FEATURE_FLAG_FORCE_ENABLE=release_insights,release_insight_actions.",
  },
  {
    key: "release_braids",
    scope: "PRODUCT",
    defaultValue: true,
    description:
      "Kill switch for braid management (spec: modules/authz/specs/braids-release-flag.feature). Default on (Alex, 2026-11-18): each organisation still turns Braids on in its own Braids settings, which an organisation admin on Enterprise changes. Switch it off per organisation, never by a project rule: organisation-wide procedures ask it for the organisation and project ones for the project, and the two must agree. While off both Braids pages list existing braids with Remove, an organisation admin can still turn the organisation's Braids setting off, the settings entry shows only while braids exist, and the procedures that create, change and list braid targets, set who may braid or turn Braids on, and issue, rotate and list braid signing keys refuse with braids_not_enabled; removing a braid and revoking a signing key still work, since both only narrow access. The flag alone pauses nothing: braids that already exist keep applying (trace reads show braided spans, signed calls are verified, braided reads are audited) until the organisation's own Braids setting is off, which pauses them. Switch it off for an organisation through the operator store.",
  },
  {
    key: "release_ui_comparison_leaderboard_enabled",
    scope: "PRODUCT",
    defaultValue: false,
    description:
      "Adds a Bradley-Terry ranking chart (issue #5103) to the Comparison evaluator's charts on the experiments-v3 results page, alongside the existing win-rate chart — a compact card with an expand affordance opening the full leaderboard table, win-matrix heatmap, and cost/duration tradeoff scatter (spec: specs/experiments/comparison-leaderboard.feature). Only mounts once a Comparison has 3+ variants; below that the plain win-rate chart already tells the whole story. Default off — power-user surface, additive to the existing chart. Force-enable in dev via FEATURE_FLAG_FORCE_ENABLE=release_ui_comparison_leaderboard_enabled.",
  },
  {
    key: "release_ui_langy_peek_dock_enabled",
    scope: "PRODUCT",
    defaultValue: false,
    family: "Langy",
    description:
      "Minimising Langy sinks the panel to an edge peek of itself — a sliver of the card at the bottom edge (floating) or of the dock's spine at the right edge (sidebar) that rises on pointer proximity and opens on click (spec: specs/langy/langy-peek-dock.feature). Off = the classic corner launcher orb. Only the closed-state affordance changes; the panel and its Cmd/Ctrl+I activation are the same either way. Force-enable in dev via FEATURE_FLAG_FORCE_ENABLE=release_ui_langy_peek_dock_enabled.",
  },
  {
    key: "release_ui_langy_share_command_names_asker",
    scope: "PRODUCT",
    defaultValue: false,
    family: "Langy",
    description:
      "The code access card's share command names who asked with `--as <email>`, so a terminal signed in as someone else says so and offers to switch (spec: specs/langy/langy-code-access.feature). Turn on once the TypeScript SDK release that accepts `langwatch langy --as` is on npm: an older CLI refuses the unknown option. Off = the bare command. Force-enable in dev via FEATURE_FLAG_FORCE_ENABLE=release_ui_langy_share_command_names_asker.",
  },
  {
    key: "release_ui_agent_testing_v2_enabled",
    scope: "PRODUCT",
    defaultValue: true,
    description:
      "Unlocks Agent Testing, the v2 interface for simulations (specs under specs/features/agent-testing/): one page with the scenarios and the results in tabs, test suites as folders of scenarios, run notes, scenario versions, and a wider run drawer that puts the results beside the conversation. Flag off leaves the Simulations pages and menu group exactly as they were; the flag only decides which interface renders, and the backend additions it uses are unflagged. Default on, so a self-hosted installation reads Agent Testing with no rule; a rule keeps a project or an organization on the Simulations pages. Every simulations address redirects to Agent Testing while the flag is on.",
  },
  // `join_requests` (D12, ADR-117) was here and is retired, as on main: the
  // lookup's own rules and the Access page setting are the only gates.
  {
    // D05 tier 3 (ADR-117). Named so its env override is exactly `SELF_SERVE_SSO`,
    // the per-organization lever whose rollback is the whole of tier 3's.
    key: "self_serve_sso",
    scope: "PRODUCT",
    defaultValue: true,
    description:
      "Lets an organization set enterprise single sign-on up itself on the hosted service: register the identity provider, claim a domain, and prove it with a record it publishes once a LangWatch operator has approved the claim (spec: specs/identity/sso-onboarding-tiers.feature). Default on, so every organization may set it up itself; a rule at /ops/feature-flags turns it off for one. Off = the settings entry is not offered and every self-serve command is refused by name, pointing the reader at talking to us. Self-hosted installations do not consult it. Their license is the authorization there.",
  },
  {
    key: "legacy_project_key_full_access",
    scope: "PRODUCT",
    defaultValue: false,
    family: "Legacy project keys",
    description:
      "Lets a project's legacy key, the one stored on the project itself rather than an API key, do everything in its project, with no outside-scope or census log line. Off by default: a legacy key can send traces, logs, metrics and tracked events, plus the routes the legacy_project_key_* scope flags open for its project. Anything else is allowed and logged, or, for a project on legacy_project_key_scope_enforced, refused with legacy_project_key_ingestion_only. List the projects in one rule, { projectId: [ids] }; remove an id from the list to end it for that project. A self-hosted install can set LEGACY_PROJECT_KEY_FULL_ACCESS=1 to keep full access for every legacy key (spec: modules/auth/specs/legacy-project-key-scope.feature).",
  },
  {
    key: "legacy_project_key_scope_enforced",
    scope: "PRODUCT",
    defaultValue: false,
    family: "Legacy project keys",
    description:
      "Refuses a project's legacy key outside its scopes. Off by default: a legacy key on any route beyond ingestion that no scope flag opens for its project, a route that asks no permission, the key door, the hosted MCP and the project-keyed health probes are all allowed as before, and each such request is logged as 'legacy project key outside its scopes' with enforced: false. On for a project, the same requests are refused with legacy_project_key_ingestion_only and logged with enforced: true. Seed the legacy_project_key_* scope flags from the census first, then list projects here in one rule, { projectId: [ids] }, in small batches. legacy_project_key_full_access wins over it. A self-hosted install can set LEGACY_PROJECT_KEY_SCOPE_ENFORCED=1 to refuse for every project (spec: modules/auth/specs/legacy-project-key-scope.feature).",
  },
  {
    key: "legacy_project_key_prompts_read",
    scope: "PRODUCT",
    defaultValue: false,
    envOverridable: false,
    family: "Legacy project keys",
    description:
      "Lets a project's legacy key read prompts, as the SDK prompts.get does: the prompt list, a prompt, its versions and the tag list. Off by default. List the projects in one rule, { projectId: [ids] }; remove an id to end it for that project. The routes it opens name it as the legacyKey of their withPermission. Internal flag store only; a self-hosted install uses LEGACY_PROJECT_KEY_FULL_ACCESS instead.",
  },
  {
    key: "legacy_project_key_prompts_write",
    scope: "PRODUCT",
    defaultValue: false,
    envOverridable: false,
    family: "Legacy project keys",
    description:
      "Lets a project's legacy key create, update, restore, sync and tag prompts. Deleting a prompt or a tag still needs full access. It does not grant reads; pair it with legacy_project_key_prompts_read. Off by default. List the projects in one rule, { projectId: [ids] }; remove an id to end it for that project. The routes it opens name it as the legacyKey of their withPermission. Internal flag store only; a self-hosted install uses LEGACY_PROJECT_KEY_FULL_ACCESS instead.",
  },
  {
    key: "legacy_project_key_traces_read",
    scope: "PRODUCT",
    defaultValue: false,
    envOverridable: false,
    family: "Legacy project keys",
    description:
      "Lets a project's legacy key read and search traces and threads over REST. Sharing, metadata updates and coding-agent reads still need full access. Off by default. List the projects in one rule, { projectId: [ids] }; remove an id to end it for that project. The routes it opens name it as the legacyKey of their withPermission. Internal flag store only; a self-hosted install uses LEGACY_PROJECT_KEY_FULL_ACCESS instead.",
  },
  {
    key: "legacy_project_key_annotations_read",
    scope: "PRODUCT",
    defaultValue: false,
    envOverridable: false,
    family: "Legacy project keys",
    description:
      "Lets a project's legacy key list and read annotations, a project's or a trace's, over REST. Creating, updating and deleting an annotation still need full access. Off by default. List the projects in one rule, { projectId: [ids] }; remove an id to end it for that project. The routes it opens name it as the legacyKey of their withPermission. Internal flag store only; a self-hosted install uses LEGACY_PROJECT_KEY_FULL_ACCESS instead.",
  },
  {
    key: "legacy_project_key_scenarios",
    scope: "PRODUCT",
    defaultValue: false,
    envOverridable: false,
    family: "Legacy project keys",
    description:
      "Lets a project's legacy key report scenario events, offer a scenario browser tab and read simulation runs. Scenario, suite and run plan routes still need full access. Off by default. List the projects in one rule, { projectId: [ids] }; remove an id to end it for that project. The routes it opens name it as the legacyKey of their withPermission. Internal flag store only; a self-hosted install uses LEGACY_PROJECT_KEY_FULL_ACCESS instead.",
  },
  {
    key: "legacy_project_key_evaluations",
    scope: "PRODUCT",
    defaultValue: false,
    envOverridable: false,
    family: "Legacy project keys",
    description:
      "Lets a project's legacy key run evaluators and guardrails over REST and read evaluators. Evaluator and monitor writes still need full access. Off by default. List the projects in one rule, { projectId: [ids] }; remove an id to end it for that project. The routes it opens name it as the legacyKey of their withPermission. Internal flag store only; a self-hosted install uses LEGACY_PROJECT_KEY_FULL_ACCESS instead.",
  },
  {
    key: "legacy_project_key_experiments",
    scope: "PRODUCT",
    defaultValue: false,
    envOverridable: false,
    family: "Legacy project keys",
    description:
      "Lets a project's legacy key run CI/CD experiments and read their runs, manage experiments and their workbench state, log SDK experiment, DSPy and batch evaluation results, evaluate a dataset or a workflow, run evaluators, and read datasets. Off by default. List the projects in one rule, { projectId: [ids] }; remove an id to end it for that project. The routes it opens name it as the legacyKey of their withPermission. Internal flag store only; a self-hosted install uses LEGACY_PROJECT_KEY_FULL_ACCESS instead.",
  },
  {
    key: "legacy_project_key_connected_agents",
    scope: "PRODUCT",
    defaultValue: false,
    envOverridable: false,
    family: "Legacy project keys",
    description:
      "Lets a project's legacy key connect agents (register, poll, post frames and open the connect socket) and read the project's model providers. Agent, scenario and suite routes still need full access. Off by default. List the projects in one rule, { projectId: [ids] }; remove an id to end it for that project. The routes it opens name it as the legacyKey of their withPermission. Internal flag store only; a self-hosted install uses LEGACY_PROJECT_KEY_FULL_ACCESS instead.",
  },
  // NOTE: `release_webhook_automations` (ADR-040) was retired — the webhook
  // delivery channel is offered to every project, so there is no picker card,
  // save route, or test-fire path left to gate.
  {
    key: "experiment_onboarding_langy_guided",
    scope: "PRODUCT",
    defaultValue: false,
    family: "Langy",
    description:
      'The guided onboarding: after sign-up Langy takes over the screen, asks what to set up, connects a provider, tours the product and drives the real setup from its panel (spec: specs/features/onboarding/guided-onboarding-variant.feature). Off = the classic wizard, unchanged. For the A/B test add a rule { percentageRollout: 50 } at /ops/feature-flags: the split is a stable hash of the user id, so one user sees the same variant on every read. The resolved variant is recorded on the organization at creation. To QA it in production without touching real users, add a rule { emailDomain: "yourcompany.com" } above the percentage: every fresh account at that domain lands in the guided flow. Force-enable in dev via FEATURE_FLAG_FORCE_ENABLE=experiment_onboarding_langy_guided or ?ff_experiment_onboarding_langy_guided=on in the browser.',
  },
] as const satisfies readonly FeatureFlagDefinition[];

export const FEATURE_FLAG_FAMILIES: readonly FeatureFlagFamily[] = [
  // Event-sourcing kill switches, generated as
  // `es-<aggregate>-<componentType>-<componentName>-killswitch`. Default false:
  // absence of a row means "let the component run". The family exists so a
  // generated key resolves SYSTEM without one registry entry per component.
  {
    keyPrefix: "es-",
    keySuffix: "-killswitch",
    scope: "SYSTEM",
    defaultValue: false,
    description:
      "Per-component kill switch for an event-sourcing projection, map projection, command or subscriber. Setting it to true stops that component for the tenants the rules name, cluster-wide.",
    family: "Event sourcing",
  },
];

/**
 * Union of every flag key the application can resolve at runtime. Use it
 * wherever a flag key is accepted so unregistered flags fail the build.
 */
export type RegisteredFeatureFlagKey = (typeof FEATURE_FLAGS)[number]["key"];

/**
 * The generated event-sourcing kill-switch family, as a type: registered as a
 * family, so the key union has to admit the shape the generator produces.
 */
export type EsKillSwitchKey = `es-${string}-${string}-${string}-killswitch`;
export type FeatureFlagKey = RegisteredFeatureFlagKey | EsKillSwitchKey;

const FLAGS_BY_KEY: Map<string, FeatureFlagDefinition> = new Map(
  FEATURE_FLAGS.map((f) => [f.key, f]),
);

/**
 * Resolve a flag key to its registered definition, exact matches before
 * family-prefix matches. Undefined means callers fall through to legacy
 * in-memory evaluation (back-compat for pre-registry flags).
 */
export function pickFlagDefinition(key: string): FeatureFlagDefinition | undefined {
  const explicit = FLAGS_BY_KEY.get(key);
  if (explicit) return explicit;
  for (const fam of FEATURE_FLAG_FAMILIES) {
    if (!key.startsWith(fam.keyPrefix)) continue;
    if (fam.keySuffix && !key.endsWith(fam.keySuffix)) continue;
    return {
      key,
      scope: fam.scope,
      defaultValue: fam.defaultValue,
      description: fam.description,
      family: fam.family,
    };
  }
  return undefined;
}

export function listFeatureFlags(): readonly FeatureFlagDefinition[] {
  return FEATURE_FLAGS;
}

export function listFeatureFlagFamilies(): readonly FeatureFlagFamily[] {
  return FEATURE_FLAG_FAMILIES;
}
