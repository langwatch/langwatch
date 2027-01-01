/**
 * Flags a signed-in browser may resolve; validated against FEATURE_FLAGS
 * registry.
 */

import { releaseFlags, type Named } from "@langwatch/module";
import { z } from "zod";

export const FRONTEND_FEATURE_FLAGS = [
  // The LangWatch Models product: switcher entry, sidebar and its pages under /gateway/models.
  "release_ui_models_enabled",
  // Whether the models door answers; the Models overview shows its quickstart only when on.
  "release_langwatch_models_api",
  // The LangWatch Models card on the guided onboarding value step only; needs the flag above.
  "release_onboarding_models_card",
  "release_ui_ai_gateway_menu_enabled",
  "release_ui_beta_annotations_trained_enabled",
  "release_voice_agents_enabled",
  // The Scenario Connector agent card and editor; runs check the same flag (ADR-194). On by
  // default, kept as a kill switch.
  "release_scenario_connector_steps",
  // Governance: gates personal-keys / admin oversight / RoutingPolicy /
  // IngestionSource UI. On by default (ADR-038 Decision 7); SaaS rollout
  // and per-org kill switches are operator-store rules. Distinct from
  // `release_ui_ai_gateway_menu_enabled` (its own flag).
  // Force off in dev: `RELEASE_UI_AI_GOVERNANCE_ENABLED=0`.
  "release_ui_ai_governance_enabled",
  // Composes ON TOP of `release_ui_ai_governance_enabled` to reveal the
  // governance Costs and Billed pages and their two sidebar items. Off by
  // default; the section flag being off still hides both.
  "release_ui_governance_billed_cost_enabled",
  "release_langy_enabled",
  // Team Langy (ADR-232): on by default, kept as a kill switch; off, a first send never
  // waits on team access.
  "release_langy_team_enabled",
  // Gates the Optimize this prompt menu item alongside the UI-action channel
  // it hands off to; the server-side dispatch checks the same flag.
  "release_langy_ui_actions",
  // Langy's minimised state as an edge peek of the panel itself (spec:
  // specs/langy/langy-peek-dock.feature). Flag off = the classic corner
  // launcher orb. Swaps only the CLOSED-state affordance; opening, the
  // panel and Cmd/Ctrl+I are identical either way.
  "release_ui_langy_peek_dock_enabled",
  // The code access card's share command names who asked (`--as <email>`).
  // On once the SDK release carrying `langy --as` is on npm.
  "release_ui_langy_share_command_names_asker",
  // Bradley-Terry leaderboard chart on the experiments-v3 results page
  // (issue #5103, specs/experiments/comparison-leaderboard.feature). Off by
  // default — power-user surface, additive to the existing win-rate chart.
  "release_ui_comparison_leaderboard_enabled",
  // The Agent Testing v2 interface: one page with Scenarios and Results
  // tabs, test suites as folders, run notes, scenario versions, and the
  // wide run drawer (specs/features/agent-testing/). Off by default and
  // purely additive: the current Simulations pages and menu group are
  // untouched while it is off, and the backend it calls is unflagged.
  "release_ui_agent_testing_v2_enabled",
  // The Dashboards area, its sidebar entry and its saved-dashboards list.
  "release_dashboards",
  // With release_dashboards, the sidebar's Dashboards section in Gateway and Coding agents too.
  "release_dashboards_in_every_product",
  // With release_dashboards, the organization-wide area: the /dashboards library and its pages.
  "release_dashboards_organization_area",
  // The Insights inbox, its sidebar entry and the topbar bell.
  "release_insights",
  // On top of release_insights: a card's actions, draft, Comment / Postpone / Done row, and
  // the directions for an outside agent.
  "release_insight_actions",
  // The Braids pages and their settings entry; braids already made still apply.
  "release_braids",
  // LangWatchQL; with release_dashboards, the reports page's widget drawer.
  "release_lwql_workbench",
  // Gates the `eval:"..."` chip on the Trace Explorer search bar. Off, the
  // bar says Instant Evals are not enabled instead of starting a run
  // (specs/traces-v2/instant-eval-search.feature).
  "release_instant_evals",
  // Instant Evals results kept on their trace and recalled before judging (ADR-189).
  "release_instant_eval_results",
  // The own decision models in the Instant Evals column of Default models (ADR-182).
  "release_instant_evals_own_decision_model",
  // The judge picker names the hosted model LangWatch Evals (preview), the LangWatch Judge router
  // (ADR-190).
  "release_instant_evals_judge_router",
  // The Judge column and the scenario judge pickers offer LangWatch Judge (preview)
  // (modules/scenario/specs/judge-preview.feature).
  "release_langwatch_judge_preview",
  // The Data Privacy page's Essential or Strict organization picker, Strict's
  // price and its example (modules/data-privacy/specs/pii-redaction-level-picker.feature).
  "release_pii_redaction_model_enabled",
  // On the free list: the picker shows Strict as included, with no price and no price confirmation.
  "release_pii_redaction_model_free",
  // Long Strict spans go to the model in parts: the picker's small print names the split limit
  // (ADR-207, pii-redaction-level-picker.feature).
  "release_pii_redaction_model_split_enabled",
  // The Credits box on Plan & billing and the Strict dialogs' credits copy (ADR-250,
  // enterprise/modules/billing/specs/credits.feature).
  "release_strict_credits",
  // Either credits flag shows the Credits box: credits pay for LangWatch models calls too (ADR-252,
  // enterprise/modules/billing/specs/model-credits.feature).
  "release_model_credits",
  // The guided onboarding variant, read on the welcome flow with the user's
  // id, which the percentage rollout buckets on (guided-onboarding-variant.feature).
  "experiment_onboarding_langy_guided",
  // The online evaluation editor's page and its entry on the online evaluations page
  // (modules/monitor/specs/online-evaluation-editor-what-to-evaluate.feature).
  "release_online_evaluations_editor",
  // The guardrail drawer's code sends a thread's id only while the evaluate route reads it
  // (specs/monitors/guardrails-drawer.feature).
  "release_guardrails_block_unjudged",
  // The ops console offers Agent access only while this system flag is on (ADR-202).
  "ops_agent_access_enabled",
] as const;

/** One `ReleaseFlagToken` per browser-visible flag; screens and readers name these. */
export const FrontendFlags = releaseFlags(FRONTEND_FEATURE_FLAGS);

/** A key the browser may ask about. */
export type FrontendFeatureFlag = (typeof FRONTEND_FEATURE_FLAGS)[number];

export const frontendFeatureFlagSchema = z.enum(FRONTEND_FEATURE_FLAGS);

/** Every browser-visible flag, present exactly once. */
const frontendFeatureFlagMapSchemaDefinition = z.record(frontendFeatureFlagSchema, z.boolean());
export interface FrontendFeatureFlagMapSchema extends Named<
  typeof frontendFeatureFlagMapSchemaDefinition
> {}
export const frontendFeatureFlagMapSchema: FrontendFeatureFlagMapSchema =
  frontendFeatureFlagMapSchemaDefinition;

/**
 * Flags a signed-out browser may resolve; deliberate subset (never gates
 * auth or entitlements).
 */
export const PUBLIC_ANONYMOUS_FEATURE_FLAGS = [] as const;

export type PublicAnonymousFeatureFlag = (typeof PUBLIC_ANONYMOUS_FEATURE_FLAGS)[number];

/**
 * Every publicly resolvable flag, resolved for one anonymous browser.
 * Keyed loosely since the allowlist is empty today (a `never` record
 * can't express a non-empty one); the real bound is enforced where the map is built.
 */
const publicAnonymousFlagMapSchemaDefinition = z.object({}).strict();
export interface PublicAnonymousFlagMapSchema extends Named<
  typeof publicAnonymousFlagMapSchemaDefinition
> {}
export const publicAnonymousFlagMapSchema: PublicAnonymousFlagMapSchema =
  publicAnonymousFlagMapSchemaDefinition;

export type PublicAnonymousFlagMap = Record<string, boolean>;
