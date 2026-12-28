// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type {
  SessionRenewedEventData,
  SessionStartedEventData,
  SsoAutoAddedEventData,
} from "@langwatch/auth-contract";
import type {
  CheckoutCompletedEventData,
  CreditsPurchasedEventData,
  SubscriptionChangedEventData,
  SubscriptionStartedEventData,
} from "@langwatch/enterprise-billing-contract";
import type { NurturingSignal } from "@langwatch/enterprise-nurturing-contract";
import type {
  EvaluationLifecycleCompletedEventData,
  EvaluationRanEventData,
} from "@langwatch/evaluation-contract";
import type { ExperimentRanEventData } from "@langwatch/experiment-contract";
import type {
  GuidedOnboardingRecordedEventData,
  OnboardingVariant,
  OnboardingVariantAssignedEventData,
} from "@langwatch/onboarding-contract";
import type {
  IntegrationMethodChosenEventData,
  InviteAcceptedEventData,
  OrganizationMemberAdmittedEventData,
  OrganizationMemberRoleChangedEventData,
  MembersInvitedEventData,
  OrganizationSignedUpEventData,
  SignUpScreeningAcceptedEventData,
} from "@langwatch/organization-contract";
import type { PromptCreatedEventData } from "@langwatch/prompt-contract";
import {
  type ScenarioCreatedEventData,
  type SimulationRunFinishedEventData,
  UNGRADED_RUN_STATUSES,
} from "@langwatch/scenario-contract";
import { Temporal } from "@langwatch/time";
import type {
  FirstTraceRecordedEventData,
  TraceReceivedEventData,
} from "@langwatch/trace-contract";
import type { UserLifecycleEventData } from "@langwatch/user-contract";
import type { WorkflowCreatedEventData } from "@langwatch/workflow-contract";

import { utcDayOf } from "./nurturing-time.rules.ts";

/** The signal a peer's event raises, keyed by the aggregate and instant the event carries. */
type OwnerEvent<Data> = Readonly<{ data: Data; aggregateId: string }>;
/** An owner's event whose data names no tenant: the delivery context's is the event's own. */
type TenantEvent<Data> = OwnerEvent<Data> & Readonly<{ tenantId: string }>;

/** The picks reach nurturing as `guided_onboarding_paths`, every other step as progress. */
export function guidedOnboardingSignal({
  data,
  aggregateId,
}: OwnerEvent<GuidedOnboardingRecordedEventData>): NurturingSignal {
  const source = {
    sourceEventId: `${aggregateId}:${data.event}:${data.occurredAt}`,
    tenantId: data.tenantId,
    occurredAt: data.occurredAt,
    userId: data.userId,
    organizationId: data.organizationId,
  };
  switch (data.event) {
    case "paths_selected":
    case "path_begun":
      return {
        kind: "guided_onboarding_paths",
        ...source,
        event: data.event,
        previousPaths: data.previousPaths,
        paths: data.state.paths,
        payload: data.payload,
      };
    case "provider_connected":
    case "provider_skipped":
    case "tour_completed":
    case "tour_skipped":
    case "tour_replayed":
    case "path_completed":
    case "start_chosen":
      return {
        kind: "guided_onboarding_progress",
        ...source,
        event: data.event,
        payload: data.payload,
        state: data.state,
      };
  }
}

/** The organization's experiment exposure, keyed by the organization so it is sent once. */
export function onboardingVariantAssignedSignal({
  data,
  aggregateId,
}: OwnerEvent<OnboardingVariantAssignedEventData>): NurturingSignal {
  const { tenantId, occurredAt, userId, organizationId, variant } = data;
  return {
    kind: "onboarding_variant_assigned",
    sourceEventId: aggregateId,
    tenantId,
    occurredAt,
    userId,
    organizationId,
    variant,
  };
}

/**
 * Main told Customer.io of a full run of a saved experiment and PostHog of every run. Keyed by the
 * project, person and instant, never the event's aggregate, which names the run, not the project.
 */
export function experimentRanSignal({
  data,
}: Readonly<{ data: ExperimentRanEventData }>): NurturingSignal {
  return {
    kind: "experiment_ran",
    sourceEventId: `${data.projectId}:${data.userId}:${data.occurredAt}`,
    tenantId: data.tenantId,
    occurredAt: data.occurredAt,
    userId: data.userId,
    projectId: data.projectId,
    experimentId: data.experimentId,
    fullRun: data.fullRun,
  };
}

/** A person's hand-run evaluation reaches PostHog alone, as main tracked it, keyed as above. */
export function evaluationRanSignal({
  data,
}: Readonly<{ data: EvaluationRanEventData }>): NurturingSignal {
  return {
    kind: "evaluation_ran",
    sourceEventId: `${data.projectId}:${data.userId}:${data.occurredAt}`,
    tenantId: data.tenantId,
    occurredAt: data.occurredAt,
    userId: data.userId,
    projectId: data.projectId,
  };
}

/**
 * Nurturing's cutover (migration plan D.1, DATA-NURTURING-GUARD): an organization holding a
 * project from before it already had its first_* milestones, so none is ever sent again.
 */
export const NURTURING_CUTOVER_AT = Temporal.Instant.from("2026-10-08T00:00:00Z").epochMilliseconds;

/** Seeded at read: stored by project's backfill, or holding a project from before the cutover. */
export function seededAtRead({
  seeded,
  firstProjectCreatedAt,
}: Readonly<{ seeded: boolean; firstProjectCreatedAt: number | null }>): boolean {
  if (seeded) return true;
  return firstProjectCreatedAt !== null && firstProjectCreatedAt < NURTURING_CUTOVER_AT;
}

/** The organization a settled evaluation was counted against, as nurturing's own store holds it. */
type CountedOrganization = Readonly<{
  organizationId: string;
  adminUserId: string | null;
  seeded: boolean;
  evaluationCount: number;
}>;

/**
 * A project's evaluations one batch counted, against the organization's admin; none where
 * nurturing knows no admin. The milestone is the organization's first when these are all it has.
 */
export function evaluationCompletedSignal({
  latest,
  count,
  organization,
}: Readonly<{
  /** The latest of the counted evaluations; the signal is keyed and timed by it. */
  latest: EvaluationLifecycleCompletedEventData;
  count: number;
  organization: CountedOrganization;
}>): NurturingSignal[] {
  const { organizationId, adminUserId, seeded, evaluationCount } = organization;
  if (!adminUserId) return [];
  return [
    {
      kind: "evaluation_completed",
      sourceEventId: `${latest.projectId}:${latest.evaluationId}`,
      tenantId: latest.tenantId,
      occurredAt: latest.occurredAt,
      userId: adminUserId,
      projectId: latest.projectId,
      evaluationId: latest.evaluationId,
      organizationId,
      evaluatorType: latest.evaluatorType,
      score: latest.score,
      passed: latest.passed,
      evaluationsCounted: count,
      organizationEvaluationCount: evaluationCount,
      first: !seeded && evaluationCount === count,
    },
  ];
}

/**
 * Every member of the organization carries whether it holds a subscription and, once billing
 * names it, the plan. A field billing left out stays out: an old fact invents no plan.
 */
export function subscriptionChangedSignal({
  data,
  aggregateId,
}: OwnerEvent<SubscriptionChangedEventData>): NurturingSignal {
  const { plan, fromCatchUp } = data;
  const sourceEventId = fromCatchUp
    ? `${aggregateId}:subscription:catch-up:${data.occurredAt}`
    : `${aggregateId}:subscription:${data.hasSubscription}:${data.occurredAt}`;
  return {
    kind: "subscription_changed",
    sourceEventId,
    tenantId: data.tenantId,
    occurredAt: data.occurredAt,
    organizationId: data.organizationId,
    memberUserIds: data.memberUserIds,
    hasSubscription: data.hasSubscription,
    ...(plan === undefined ? {} : { plan }),
    ...(fromCatchUp === undefined ? {} : { fromCatchUp }),
  };
}

/** A subscription that became active, once per transition: keyed by it and its instant. */
export function subscriptionStartedSignal({
  data,
  aggregateId,
}: OwnerEvent<SubscriptionStartedEventData>): NurturingSignal {
  return {
    kind: "subscription_started",
    sourceEventId: `${aggregateId}:${data.subscriptionId}:${data.occurredAt}`,
    tenantId: data.tenantId,
    occurredAt: data.occurredAt,
    organizationId: data.organizationId,
    memberUserIds: data.memberUserIds,
    plan: data.plan,
  };
}

/** A completed checkout reaches PostHog as `subscription_created` and the organization group. */
export function checkoutCompletedSignal({
  data,
  aggregateId,
}: OwnerEvent<CheckoutCompletedEventData>): NurturingSignal {
  return {
    kind: "checkout_completed",
    sourceEventId: `${aggregateId}:${data.subscriptionId}`,
    tenantId: data.tenantId,
    occurredAt: data.occurredAt,
    organizationId: data.organizationId,
    subscriptionId: data.subscriptionId,
    checkoutCreatedAt: data.checkoutCreatedAt,
  };
}

/** A paid credits purchase, once per purchase however often billing restates it. */
export function creditsPurchasedSignal({
  data,
  aggregateId,
}: OwnerEvent<CreditsPurchasedEventData>): NurturingSignal {
  return {
    kind: "credits_purchased",
    sourceEventId: `${aggregateId}:credits_purchased:${data.purchaseId}`,
    tenantId: data.tenantId,
    occurredAt: data.occurredAt,
    organizationId: data.organizationId,
    purchaseId: data.purchaseId,
    amountUsdCents: data.amountUsdCents,
    chargedAmountMinor: data.chargedAmountMinor,
    chargedCurrency: data.chargedCurrency,
    ...(data.purchasedByUserId ? { userId: data.purchasedByUserId } : {}),
  };
}

/** A member's session, keyed by the person and its instant as auth's event is. */
export function sessionStartedSignal({
  data,
  aggregateId,
}: OwnerEvent<SessionStartedEventData>): NurturingSignal {
  return {
    kind: "session_started",
    sourceEventId: `${aggregateId}:${data.occurredAt}`,
    tenantId: data.tenantId,
    occurredAt: data.occurredAt,
    userId: data.userId,
    // Auth records only a member of an organization, so nurturing never makes a ghost person.
    hasOrganization: true,
  };
}

/** A member's renewed session, keyed by the person and its instant as auth's event is. */
export function sessionRenewedSignal({
  data,
  aggregateId,
}: OwnerEvent<SessionRenewedEventData>): NurturingSignal {
  return {
    kind: "session_renewed",
    sourceEventId: `${aggregateId}:${data.occurredAt}`,
    tenantId: data.tenantId,
    occurredAt: data.occurredAt,
    userId: data.userId,
  };
}

/**
 * A person's own sign-up, from user's registration or auth's sign-up fact. Keyed by the person
 * alone, so a redelivery or a second owner reporting the same person is one signed_up.
 */
export function userRegisteredSignal({
  data,
}: {
  data: Pick<UserLifecycleEventData, "tenantId" | "userId" | "occurredAt">;
}): NurturingSignal {
  return {
    kind: "user_registered",
    sourceEventId: data.userId,
    tenantId: data.tenantId,
    occurredAt: data.occurredAt,
    userId: data.userId,
  };
}

/** A minted account, from user's created fact. Keyed by the person alone: one identify each. */
export function userCreatedSignal({
  data,
}: {
  data: Pick<UserLifecycleEventData, "tenantId" | "userId" | "occurredAt">;
}): NurturingSignal {
  return {
    kind: "user_created",
    sourceEventId: data.userId,
    tenantId: data.tenantId,
    occurredAt: data.occurredAt,
    userId: data.userId,
  };
}

/** An accepted sign-up, once per person however many screenings one Accept cleared. */
export function signUpAcceptedSignal({
  data,
}: {
  data: Pick<SignUpScreeningAcceptedEventData, "userId" | "occurredAt">;
}): NurturingSignal {
  return {
    kind: "signup_accepted",
    sourceEventId: data.userId,
    tenantId: data.userId,
    occurredAt: data.occurredAt,
    userId: data.userId,
  };
}

/** A domain auto-join, once per person and organization. */
export function ssoAutoAddedSignal({
  data,
  aggregateId,
}: OwnerEvent<SsoAutoAddedEventData>): NurturingSignal {
  const { tenantId, occurredAt, userId, organizationId, organizationName, role } = data;
  const sourceEventId = `${organizationId}:${aggregateId}`;
  const who = { userId, organizationId, organizationName, role };
  return { kind: "sso_auto_added", sourceEventId, tenantId, occurredAt, ...who };
}

/** An organization's sign-up, once per organization, with the questionnaire and the intent. */
export function signedUpSignal({
  data,
  aggregateId,
}: OwnerEvent<OrganizationSignedUpEventData>): NurturingSignal {
  const { tenantId, occurredAt, userId, organizationId, organizationName } = data;
  const who = { userId, organizationId, organizationName };
  const answers = { signUpData: data.signUpData, primaryIntent: data.primaryIntent };
  return {
    kind: "signed_up",
    sourceEventId: aggregateId,
    tenantId,
    occurredAt,
    ...who,
    ...answers,
  };
}

/** One invitation batch: a role per invite and the members counting it. */
export function membersInvitedSignal({
  data,
  aggregateId,
}: OwnerEvent<MembersInvitedEventData>): NurturingSignal {
  const { tenantId, occurredAt, userId, teamMemberCount, roles } = data;
  const sourceEventId = `${aggregateId}:${data.inviteIds.join(",")}`;
  const batch = { userId, teamMemberCount, roles };
  return { kind: "team_member_invited", sourceEventId, tenantId, occurredAt, ...batch };
}

/** An accepted invitation's person and organization. */
export function inviteAcceptedSignal({
  data,
  aggregateId,
}: OwnerEvent<InviteAcceptedEventData>): NurturingSignal {
  const { tenantId, occurredAt, userId, organizationId, organizationName, role } = data;
  const sourceEventId = `${aggregateId}:${data.inviteId}`;
  const who = { userId, organizationId, organizationName, role };
  return { kind: "invite_accepted", sourceEventId, tenantId, occurredAt, ...who };
}

/** An admin's change of a member's role, once per person and moment. */
export function memberRoleChangedSignal({
  data,
  aggregateId,
}: OwnerEvent<OrganizationMemberRoleChangedEventData>): NurturingSignal {
  const { tenantId, occurredAt, userId, organizationId, role, previousRole } = data;
  const sourceEventId = `${aggregateId}:role:${userId}:${occurredAt}`;
  return {
    kind: "member_role_changed",
    sourceEventId,
    tenantId,
    occurredAt,
    userId,
    organizationId,
    role,
    previousRole,
  };
}

/** A person's admission by a path with no joined fact, once per person and moment. */
export function memberAdmittedSignal({
  data,
  aggregateId,
}: OwnerEvent<OrganizationMemberAdmittedEventData>): NurturingSignal {
  const { tenantId, occurredAt, userId, organizationId, role } = data;
  const sourceEventId = `${aggregateId}:admitted:${userId}:${occurredAt}`;
  return {
    kind: "member_admitted",
    sourceEventId,
    tenantId,
    occurredAt,
    userId,
    organizationId,
    role,
  };
}

/** A person's chosen integration method, under their own id. */
export function integrationMethodChosenSignal({
  data,
  aggregateId,
}: OwnerEvent<IntegrationMethodChosenEventData>): NurturingSignal {
  const { tenantId, occurredAt, userId, selection } = data;
  const sourceEventId = `${aggregateId}:${occurredAt}`;
  return {
    kind: "integration_method_chosen",
    sourceEventId,
    tenantId,
    occurredAt,
    userId,
    selection,
  };
}

/** A project's new prompt and the organization's count including it, once per prompt. */
export function promptCreatedSignal({
  data,
  aggregateId,
  tenantId,
}: TenantEvent<PromptCreatedEventData>): NurturingSignal {
  const { occurredAt, userId, projectId, orgPromptCount } = data;
  const counted = { userId, projectId, orgPromptCount };
  return { kind: "prompt_created", sourceEventId: aggregateId, tenantId, occurredAt, ...counted };
}

/** A created workflow and the project's count including it, once per workflow. */
export function workflowCreatedSignal({
  data,
  aggregateId,
  tenantId,
}: TenantEvent<WorkflowCreatedEventData>): NurturingSignal {
  const { occurredAt, userId, projectId, workflowId, workflowCount } = data;
  const counted = { userId, projectId, workflowId, workflowCount };
  return { kind: "workflow_created", sourceEventId: aggregateId, tenantId, occurredAt, ...counted };
}

/** A created scenario, the project's count including it and the onboarding variant, once each. */
export function scenarioCreatedSignal({
  data,
  aggregateId,
  tenantId,
}: TenantEvent<ScenarioCreatedEventData>): NurturingSignal {
  const { occurredAt, userId, projectId, scenarioId, scenarioCount, onboardingVariant } = data;
  const counted = { userId, projectId, scenarioId, scenarioCount, onboardingVariant };
  return { kind: "scenario_created", sourceEventId: aggregateId, tenantId, occurredAt, ...counted };
}

/** A connected agent's run that finished with a verdict, against the admin its event carries. */
export function scenarioRunSucceededSignal({
  data,
  aggregateId,
  tenantId,
}: TenantEvent<SimulationRunFinishedEventData>): NurturingSignal[] {
  const { organizationAdmin: admin, occurredAt } = data;
  if (!isConnectedAgentRunSucceeded(data) || !admin || occurredAt === undefined) return [];
  return [
    {
      kind: "scenario_run_succeeded",
      sourceEventId: aggregateId,
      tenantId,
      occurredAt,
      userId: admin.userId,
      projectId: tenantId,
      scenarioId: data.scenarioId,
      runId: data.scenarioRunId,
      onboardingVariant: admin.onboardingVariant,
    },
  ];
}

/** The project's active day by a succeeded run against a connected agent, as the run's admin. */
export function scenarioRunActiveDaySignal({
  data,
  tenantId,
}: TenantEvent<SimulationRunFinishedEventData>): NurturingSignal[] {
  const { organizationAdmin: admin, occurredAt } = data;
  if (!isConnectedAgentRunSucceeded(data) || !admin || occurredAt === undefined) return [];
  return [
    projectActiveDaySignal({
      source: "scenario_run",
      tenantId,
      projectId: tenantId,
      userId: admin.userId,
      occurredAt,
      organizationCreatedAt: admin.organizationCreatedAt,
      onboardingVariant: admin.onboardingVariant,
    }),
  ];
}

/** The organization a finished run was counted against, as nurturing's own store holds it. */
type CountedRunOrganization = Readonly<{
  adminUserId: string | null;
  seeded: boolean;
  simulationRunCount: number;
}>;

/** A finished run against the organization's admin; none where nurturing knows no admin. */
export function simulationRunFinishedSignal({
  data,
  aggregateId,
  tenantId,
  count,
  organization,
}: TenantEvent<SimulationRunFinishedEventData> & {
  /** The project's runs counted together with this one, the latest of them. */
  count: number;
  organization: CountedRunOrganization;
}): NurturingSignal[] {
  const { adminUserId, seeded, simulationRunCount } = organization;
  const { occurredAt } = data;
  if (!adminUserId || occurredAt === undefined) return [];
  return [
    {
      kind: "simulation_run_finished",
      sourceEventId: aggregateId,
      tenantId,
      occurredAt,
      userId: adminUserId,
      projectId: tenantId,
      organizationRunCount: simulationRunCount,
      first: !seeded && simulationRunCount === count,
    },
  ];
}

/** A project's first real trace against the admin trace recorded, once per project. */
export function firstTraceRecordedSignal({
  data,
  aggregateId,
}: OwnerEvent<FirstTraceRecordedEventData>): NurturingSignal {
  const { tenantId, occurredAt, userId, projectId, sdkLanguage, sdkFramework } = data;
  const sdk = { sdkLanguage, sdkFramework };
  const sourceEventId = aggregateId;
  return {
    kind: "first_trace_integrated",
    sourceEventId,
    tenantId,
    occurredAt,
    userId,
    projectId,
    ...sdk,
  };
}

const DAY_MILLISECONDS = 24 * 60 * 60 * 1000;

/** What an application signal tells nurturing about the project's day, as its owner raised it. */
type ActiveDaySignal = Readonly<{
  source: "trace" | "scenario_run";
  tenantId: string;
  projectId: string;
  /** The organization's admin. */
  userId: string;
  occurredAt: number;
  /** When the organization was created, in epoch milliseconds; absent where the owner did not say. */
  organizationCreatedAt?: number | null;
  onboardingVariant?: OnboardingVariant | null;
}>;

/**
 * The project's active day: keyed by the project and the UTC day of the signal, so delivery's
 * claim lets the first signal of each day through and no other (main's once-per-day marker).
 */
export function projectActiveDaySignal({
  source,
  tenantId,
  projectId,
  userId,
  occurredAt,
  organizationCreatedAt,
  onboardingVariant,
}: ActiveDaySignal): NurturingSignal {
  const day = utcDayOf(occurredAt);
  const daysSinceSignup =
    organizationCreatedAt == null
      ? null
      : Math.max(0, Math.floor((occurredAt - organizationCreatedAt) / DAY_MILLISECONDS));
  return {
    kind: "project_active_day",
    sourceEventId: `${projectId}:${day}`,
    tenantId,
    occurredAt,
    userId,
    projectId,
    source,
    daysSinceSignup,
    onboardingVariant,
  };
}

/** A later real trace against the admin, keyed by the project and the trace's instant. */
export function traceReceivedSignal({
  data,
}: Readonly<{ data: TraceReceivedEventData }>): NurturingSignal {
  const { tenantId, occurredAt, userId, projectId } = data;
  const sourceEventId = `${projectId}:${occurredAt}`;
  return { kind: "trace_received", sourceEventId, tenantId, occurredAt, userId, projectId };
}

/**
 * A run that worked against a connected agent: it finished with a verdict,
 * whichever way the judge decided. An ungraded status (error, unreachable
 * target, timeout) is not one.
 */
export function isConnectedAgentRunSucceeded(data: SimulationRunFinishedEventData): boolean {
  const { target, status, results } = data;
  if (target?.type !== "connected") return false;
  const explicit = status?.toUpperCase();
  if (explicit && UNGRADED_RUN_STATUSES.has(explicit)) return false;
  if (explicit === "SUCCESS" || explicit === "FAILED" || explicit === "FAILURE") return true;
  return results?.verdict === "success" || results?.verdict === "failure";
}
