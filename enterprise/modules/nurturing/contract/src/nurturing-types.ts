import { moduleApi } from "@langwatch/module";

import type { NurturingSignal } from "./nurturing-signals.ts";
/**
 * The complete data model nurturing pushes to Customer.io. Every date is Unix
 * seconds: Customer.io's timestamp conditions match nothing else.
 */

// ---------------------------------------------------------------------------
// Per-email usage: an organization's, summed over its projects from nurturing's own rows. Sent on
// the organization (/group) and mirrored onto each member whose latest organization it is
// (/identify), since the onboarding emails are person-triggered and read person attributes.
// ---------------------------------------------------------------------------

export interface CioOrganizationUsageTraits {
  // The trace traits below are null once, when the organization's trace counting window ends:
  // Customer.io then removes them, so a rolling trait cannot stay "active" for ever.
  prompt_count?: number;
  evaluator_count?: number;
  /** Only grows: no event records an archived scenario. */
  scenario_count?: number;
  /** User simulation sets the organization's projects ran, each once; platform sets left out. */
  simulation_set_count?: number;
  /** Traces (root spans) appended over the last 30 days, each counted once. */
  trace_count?: number | null;
  /** Traces over the last 30 days that trace recorded failed (lw.trace.trace_failed). */
  error_count?: number | null;
  /** Unix seconds; absent when no trace in the window failed. */
  last_failed_trace_at?: number | null;
  /** Whether any project ran a scenario. */
  has_scenario_run?: boolean;
  /** Whether a trace arrived on any of the last 7 UTC days. */
  active_last_7_days?: boolean | null;
  /** Whether a trace arrived on a UTC day after the signup day. */
  back_since_day_0?: boolean | null;
  /**
   * Whether a trace arrived on the signup day (day 0) or the UTC day N days after it. Absent once
   * that day has left the 30-day window, so Customer.io keeps the value it last had.
   */
  active_day_0?: boolean | null;
  active_day_1?: boolean | null;
  active_day_12?: boolean | null;
  active_day_13?: boolean | null;
  /** Unix seconds of the organization's newest trace; absent when none is in the window. */
  last_trace_date?: number | null;
  /**
   * Active on 3 or more UTC days of the window spanning 7 or more days, or in 3 or more distinct
   * ISO weeks; activity is a trace, a finished scenario run, an evaluation or a prompt version.
   */
  has_habit?: boolean | null;
  /** Unix seconds: the organization's creation plus 14 days. */
  window_end_date?: number;
}

// ---------------------------------------------------------------------------
// Person traits (via /identify)
// ---------------------------------------------------------------------------

export interface CioPersonTraits extends CioOrganizationUsageTraits {
  // Onboarding
  email: string;
  name: string;
  first_name?: string;
  role: string;
  /** The org seat (lite_member/member/admin/developer), not the sign-up `role` (job title). */
  seat?: string;
  company_size: string;
  signup_usage: string;
  signup_solution: string;
  signup_feature_usage: string;
  utm_campaign: string;
  how_heard: string;
  createdAt: number;
  /**
   * Whether the person confirmed their address, from user's own row; sent only by the email
   * verified sync, update-only. Missing when unknown (an unconfirmed Microsoft-only sign-in).
   */
  email_verified?: boolean;
  integration_method: string;
  /**
   * ADR-038 org intent ("agent_governance" | "llm_ops") for
   * governance-vs-LLMOps segmentation. Optional: conditionally set via
   * pickDefined, absent for legacy/no-intent signups.
   */
  primary_intent?: string;

  // Attribution (first-touch URL params — captured client-side, forwarded
  // via signUpData). Optional because callers always use
  // `Partial<CioPersonTraits>` and set them conditionally; marking them
  // required would lie about the runtime contract.
  lead_source?: string;
  utm_source?: string;
  utm_medium?: string;
  utm_term?: string;
  utm_content?: string;
  referrer?: string;

  // Trace milestones
  has_traces: boolean;
  sdk_language?: string;
  sdk_framework?: string;
  first_trace_at?: number;
  last_trace_at?: number;

  // Coding-agent signals
  coding_first_session_at?: number;
  coding_last_session_at?: number;
  coding_active_days?: number;
  coding_agent_types?: string[];
  coding_terminal_types?: string[];
  coding_repo_count?: number;
  coding_session_days_first_3?: number;
  uses_coding_agent?: boolean;
  // Present: the person sent a session from their own personal project. Absent: not known.
  // First recorded across orgs, set once.
  own_coding_first_session_at?: number;
  own_coding_last_session_at?: number;

  // The person's own last page open
  app_last_opened_at?: number;
  // The person's own last open of a usage, cost or plan page
  usage_page_viewed_at?: number;
  // The person got an answer from Langy in a conversation they own; only ever set true
  saw_langy_first_message?: boolean;
  // A gateway key was created for or by the person; only ever set true, so a revoke keeps it
  has_virtual_key?: boolean;
  // A gateway key told to the person served its first request; only ever set true
  has_app_request?: boolean;

  // Evaluation milestones
  has_evaluations: boolean;
  evaluation_count?: number;
  first_evaluation_at?: number;
  last_evaluation_at?: number;

  // Prompt milestones (prompt creation hook)
  has_prompts: boolean;
  prompt_count: number;

  // Simulation milestones
  has_simulations: boolean;
  simulation_count?: number;
  first_simulation_at?: number;
  last_simulation_at?: number;

  // Feature adoption
  team_member_count: number;
  workflow_count: number;
  scenario_count: number;

  // Activity tracking
  last_active_at: number;

  // Billing
  plan: string;
  has_subscription: boolean;

  // Guided onboarding (guidedOnboarding hook and the first-login backfill).
  // "guided" | "classic"; absent for organizations that predate the experiment.
  onboarding_variant?: string;
  // Comma list of the picked paths in pick order, e.g. "gateway,llmops".
  onboarding_paths?: string;
  onboarding_primary_path?: string;
  guided_onboarding_provider?: string;
  // "completed" | "skipped"
  guided_onboarding_tour?: string;
  // Comma list of the paths whose setup completed.
  guided_onboarding_completed_paths?: string;
  guided_onboarding_completed_at?: number;
  // "coding" | "call": the start picked on Langy's governance opener. "call" is the choice
  // the person made, never a booked call.
  langy_start?: string;
}

// ---------------------------------------------------------------------------
// Organization traits (via /group)
// ---------------------------------------------------------------------------

export interface CioOrgTraits extends CioOrganizationUsageTraits {
  name: string;
  plan: string;
  company_size: string;
  member_count: number;
  project_count: number;
  /** Unix seconds of the organization's creation, as nurturing's own copy holds it. */
  created_at?: number;
  has_evaluation_results?: boolean;
  evaluation_count?: number;
  first_evaluation_at?: number;
  /** A governance ingestion source was created; only ever set true. */
  has_governance_source?: boolean;
  /**
   * A governance source took its first data; only ever set true. Pulled sources never record
   * went-live, so it is never set for them.
   */
  has_governance_data?: boolean;
  onboarding_variant?: string;
  onboarding_paths?: string;
  onboarding_primary_path?: string;
  guided_onboarding_completed_paths?: string;

  // Self-hosted (ADR-141, section 10): what an install bound to this organization reports.
  self_hosted?: boolean;
  self_hosted_version?: string;
  self_hosted_install_method?: string;
  self_hosted_users?: number;
  self_hosted_projects?: number;
  self_hosted_traces_28d?: number;
  self_hosted_active_users_28d?: number;
  self_hosted_first_seen_at?: number;
  self_hosted_last_report_at?: number;
  /** Comma list of the signals raised so far, in the order they were raised. */
  self_hosted_signals?: string;
}

// ---------------------------------------------------------------------------
// Event names (via /track)
// ---------------------------------------------------------------------------

export type CioEventName =
  | "signed_up"
  | "signup_accepted"
  | "scenario_created"
  | "team_member_invited"
  | "workflow_created"
  | "experiment_ran"
  | "first_prompt_created"
  | "first_trace_integrated"
  /** The person's latest organization traced on a UTC day: once per person and day. */
  | "trace_active_day"
  | "first_evaluation_created"
  | "evaluation_ran"
  | "first_simulation_ran"
  | "coding_agent_first_session"
  | "sessions_page_viewed"
  | "usage_page_viewed"
  | "scenario_runs_threshold_reached"
  | "scenario_run_grace_ended"
  /** An online evaluation reached its daily cap; told to every member of its organization. */
  | "online_evaluation_capped"
  /** PII checks near or at their monthly maximum; told to the organization's admins. */
  | "pii_checks_maximum_noticed"
  | "joined_via_invite"
  | "joined_via_sso"
  /** Sent beside the two above, for invite and SSO alike; `join_method` tells them apart. */
  | "joined_organization"
  | "onboarding_paths_selected"
  | "onboarding_path_llmops"
  | "onboarding_path_coding_agents"
  | "onboarding_path_gateway"
  | "onboarding_path_governance"
  | "guided_onboarding_path_completed"
  /** Langy's governance opener was answered: `start` is "coding" or "call", never a booking. */
  | "langy_start_chosen"
  /** Any signed-in usage, at most once per hour per person. */
  | "app_active"
  | "self_hosted_seats_crossed_threshold"
  | "self_hosted_sustained_ingestion"
  | "self_hosted_licensed_feature_without_license"
  | "self_hosted_license_expiring"
  | "self_hosted_domain_has_cloud_account"
  | "self_hosted_license_sync_stale"
  | "virtual_key_created"
  /** A key's budget crossed its warn line or its limit; `budget_reached` tells them apart. */
  | "key_budget_threshold"
  /** An organization's person keys spent without a budget this week; to its admin, weekly. */
  | "gateway_spend_without_budget"
  /** A governance ingestion source was created; to its creator, else the organization's admin. */
  | "governance_source_connected"
  /** A governance source took its first data; once per source, to its creator, else the admin. */
  | "governance_source_live";

// ---------------------------------------------------------------------------
// Batch call discriminated union
// ---------------------------------------------------------------------------

export type CioBatchCall =
  | {
      type: "identify";
      userId: string;
      traits: Partial<CioPersonTraits>;
    }
  | {
      type: "track";
      userId: string;
      event: CioEventName;
      properties?: Record<string, unknown>;
      /** Customer.io drops a second track with the same id, so a replay cannot double-send. */
      messageId?: string;
    }
  | {
      type: "group";
      userId: string;
      groupId: string;
      traits?: Partial<CioOrgTraits> & {
        /** The person's seat in this organization, per the Pipelines group spec. */
        relationshipAttributes?: { seat?: string };
      };
    };

/**
 * Nurturing learns from the owners' events (§9); an owner that pushes a fact calls this.
 */
export interface NurturingApi {
  /** Records the signal on nurturing's pipeline; its subscriber sends what main sent, once. */
  recordSignal(signal: NurturingSignal): Promise<void>;
}

export const NurturingApi = moduleApi<NurturingApi>()("nurturing");
