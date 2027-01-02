// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import {
  APP_PAGE_OPENED_EVENT_TYPE,
  appPageOpenedEventDataSchema,
  SESSION_RENEWED_EVENT_TYPE,
  SESSION_STARTED_EVENT_TYPE,
  sessionRenewedEventDataSchema,
  sessionStartedEventDataSchema,
  SIGNED_UP_EVENT_TYPE,
  signedUpEventDataSchema,
  SSO_AUTO_ADDED_EVENT_TYPE,
  ssoAutoAddedEventDataSchema,
} from "@langwatch/auth-contract";
import {
  CODING_AGENT_SESSION_STORED_EVENT_TYPE,
  type CodingAgentSessionStoredEventData,
  codingAgentSessionStoredEventDataSchema,
} from "@langwatch/coding-agent-contract";
import {
  PII_CHECKS_MAXIMUM_NOTICED_EVENT_TYPE,
  piiChecksMaximumNoticedEventDataSchema,
} from "@langwatch/data-privacy-contract/pii-redaction-spend";
import {
  CHECKOUT_COMPLETED_EVENT_TYPE,
  checkoutCompletedEventDataSchema,
  CREDITS_PURCHASED_EVENT_TYPE,
  creditsPurchasedEventDataSchema,
  SUBSCRIPTION_STARTED_EVENT_TYPE,
  subscriptionStartedEventDataSchema,
} from "@langwatch/enterprise-billing-contract";
import {
  INGESTION_SOURCE_CREATED_EVENT_TYPE,
  INGESTION_SOURCE_WENT_LIVE_EVENT_TYPE,
  type IngestionSourceFactData,
  ingestionSourceFactDataSchema,
} from "@langwatch/enterprise-governance-contract/ingestion-source-lifecycle";
import type { NurturingSignal } from "@langwatch/enterprise-nurturing-contract";
import {
  USAGE_REPORT_RECEIVED_EVENT_TYPE,
  type UsageReportReceivedEventData,
  usageReportReceivedEventDataSchema,
} from "@langwatch/enterprise-saas-contract";
import {
  SCENARIO_RUN_GRACE_ENDED_EVENT_TYPE,
  SCENARIO_RUNS_THRESHOLD_REACHED_EVENT_TYPE,
  scenarioRunGraceEndedEventDataSchema,
  scenarioRunsThresholdReachedEventDataSchema,
} from "@langwatch/entitlement-contract";
import {
  EVALUATION_COMPLETED_EVENT_TYPE,
  EVALUATION_LIFECYCLE_AGGREGATE_TYPE,
  EVALUATION_LIFECYCLE_COMPLETED_EVENT_TYPE,
  EVALUATION_ONLINE_EVALUATION_CAPPED_EVENT_TYPE,
  EVALUATION_RAN_EVENT_TYPE,
  EVALUATION_REPORTED_EVENT_TYPE,
  type EvaluationLifecycleCompletedEventData,
  evaluationLifecycleCompletedEventDataSchema,
  type EvaluationOnlineEvaluationCappedEventData,
  evaluationOnlineEvaluationCappedEventDataSchema,
  evaluationRanEventDataSchema,
  evaluationReportedEventDataSchema,
  evaluationRunDataSchema,
  isUnreactedEvaluationOrigin,
} from "@langwatch/evaluation-contract";
import {
  defineAggregate,
  defineEventingModule,
  definePipeline,
  type EventingSetup,
  type LaneAlias,
  type StaticPipelineDefinition,
} from "@langwatch/eventing";
import {
  EXPERIMENT_RAN_EVENT_TYPE,
  experimentRanEventDataSchema,
} from "@langwatch/experiment-contract";
import {
  GATEWAY_BUDGET_CROSSING_EVENT_TYPE,
  GATEWAY_UNBUDGETED_SPEND_EVENT_TYPE,
  GATEWAY_VK_FIRST_REQUEST_EVENT_TYPE,
  GATEWAY_VK_LIFECYCLE_EVENT_TYPE,
  type RecordBudgetCrossingCommandData,
  recordBudgetCrossingCommandDataSchema,
  type RecordUnbudgetedSpendCommandData,
  recordUnbudgetedSpendCommandDataSchema,
  type RecordVkFirstRequestCommandData,
  recordVkFirstRequestCommandDataSchema,
  type RecordVkLifecycleCommandData,
  recordVkLifecycleCommandDataSchema,
} from "@langwatch/gateway-contract";
import {
  INSIGHT_EVENT_TYPES,
  insightFiledEventDataSchema,
  insightReaderEventDataSchema,
} from "@langwatch/insight-contract";
import {
  GUIDED_ONBOARDING_TURN_FAILED_EVENT_TYPE,
  type GuidedOnboardingTurnFailedEventData,
  guidedOnboardingTurnFailedEventDataSchema,
  LANGY_FIRST_MESSAGE_SEEN_EVENT_TYPE,
  langyFirstMessageSeenEventDataSchema,
} from "@langwatch/langy-contract";
import {
  GUIDED_ONBOARDING_RECORDED_EVENT_TYPE,
  guidedOnboardingRecordedEventDataSchema,
  ONBOARDING_VARIANT_ASSIGNED_EVENT_TYPE,
  onboardingVariantAssignedEventDataSchema,
  onboardingVariantSchema,
} from "@langwatch/onboarding-contract";
import {
  INTEGRATION_METHOD_CHOSEN_EVENT_TYPE,
  integrationMethodChosenEventDataSchema,
  INVITE_ACCEPTED_EVENT_TYPE,
  inviteAcceptedEventDataSchema,
  MEMBERS_INVITED_EVENT_TYPE,
  membersInvitedEventDataSchema,
  ORGANIZATION_MEMBER_ADMITTED_EVENT_TYPE,
  organizationMemberAdmittedEventDataSchema,
  ORGANIZATION_MEMBER_ROLE_CHANGED_EVENT_TYPE,
  organizationMemberRoleChangedEventDataSchema,
  ORGANIZATION_SIGNED_UP_EVENT_TYPE,
  organizationSignedUpEventDataSchema,
  SIGN_UP_SCREENING_ACCEPTED_EVENT_TYPE,
  signUpScreeningAcceptedEventDataSchema,
} from "@langwatch/organization-contract";
import {
  PROMPT_CREATED_EVENT_TYPE,
  promptCreatedEventDataSchema,
} from "@langwatch/prompt-contract";
import {
  SCENARIO_CREATED_EVENT_TYPE,
  scenarioCreatedEventDataSchema,
  SIMULATION_RUN_EVENT_TYPES,
  type SimulationRunFinishedEventData,
  simulationRunFinishedEventDataSchema,
} from "@langwatch/scenario-contract";
import {
  FIRST_TRACE_RECORDED_EVENT_TYPE,
  firstTraceRecordedEventDataSchema,
  TRACE_RECEIVED_EVENT_TYPE,
  traceReceivedEventDataSchema,
} from "@langwatch/trace-contract";
import {
  USER_CREATED_EVENT_TYPE,
  USER_ERASED_EVENT_TYPE,
  USER_REGISTERED_EVENT_TYPE,
  userCreatedEventDataSchema,
  userErasedEventDataSchema,
  userLifecycleEventDataSchema,
} from "@langwatch/user-contract";
import {
  WORKFLOW_CREATED_EVENT_TYPE,
  workflowCreatedEventDataSchema,
} from "@langwatch/workflow-contract";
import { z } from "zod";

import type { NurturingModule } from "../app/nurturing.app.ts";
import {
  appOpenedSignals,
  langyFirstMessageSeenSignal,
} from "../rules/nurturing-app-opened.rules.ts";
import {
  insightFiledSignal,
  insightReaderSignal,
} from "../rules/nurturing-insight-signals.rules.ts";
import { onlineEvaluationCappedSignal } from "../rules/nurturing-online-evaluation-capped.rules.ts";
import {
  checkoutCompletedSignal,
  creditsPurchasedSignal,
  evaluationRanSignal,
  experimentRanSignal,
  firstTraceRecordedSignal,
  guidedOnboardingSignal,
  integrationMethodChosenSignal,
  inviteAcceptedSignal,
  memberAdmittedSignal,
  memberRoleChangedSignal,
  membersInvitedSignal,
  onboardingVariantAssignedSignal,
  projectActiveDaySignal,
  promptCreatedSignal,
  scenarioCreatedSignal,
  scenarioRunActiveDaySignal,
  scenarioRunSucceededSignal,
  sessionRenewedSignal,
  sessionStartedSignal,
  signedUpSignal,
  signUpAcceptedSignal,
  ssoAutoAddedSignal,
  subscriptionStartedSignal,
  traceReceivedSignal,
  userCreatedSignal,
  userRegisteredSignal,
  workflowCreatedSignal,
} from "../rules/nurturing-owner-signals.rules.ts";
import { piiChecksMaximumSignal } from "../rules/nurturing-pii-checks-maximum.rules.ts";
import {
  scenarioRunGraceEndedSignal,
  scenarioRunsThresholdSignal,
} from "../rules/nurturing-scenario-run-cap.rules.ts";
import { settledEvaluationOfReported } from "../rules/nurturing-settled-evaluation.rules.ts";
import { nurturingBatchLane } from "./nurturing-batch.subscriber.ts";
import { nurturingSignalKey, RecordNurturingSignalCommand } from "./nurturing-signal.commands.ts";
import {
  NURTURING_PIPELINE_NAME,
  NURTURING_SIGNAL_AGGREGATE_TYPE,
  NURTURING_SIGNAL_RECORDED_EVENT_TYPE,
  type NurturingSignalRecordedEvent,
  nurturingSignalRecordedEventSchema,
  type RecordNurturingSignalCommandData,
} from "./nurturing-signal.events.ts";

/** What nurturing reads of a reported evaluation: who judged it, how and why it ran. */
const reportedEvaluationSchema = evaluationReportedEventDataSchema.pick({
  evaluationId: true,
  evaluatorType: true,
  score: true,
  passed: true,
  origin: true,
});

/** Main's Customer.io evaluation job: the settled evaluation's event and its run's fold state. */
const mainEvaluationSyncJobSchema = z.object({
  event: z.record(z.string(), z.unknown()),
  foldState: evaluationRunDataSchema.pick({
    evaluationId: true,
    evaluatorType: true,
    score: true,
    passed: true,
  }),
});
const mainEvaluationEventSchema = z.object({
  tenantId: z.string().min(1),
  occurredAt: z.number().int().nonnegative(),
});

/** Main's job as the settled-evaluation fact evaluation records now, keyed by the evaluation. */
export function mainEvaluationSyncAsLifecycleCompleted(stored: unknown): Record<string, unknown> {
  const { event, foldState } = mainEvaluationSyncJobSchema.parse(stored);
  const { tenantId, occurredAt } = mainEvaluationEventSchema.parse(event);
  const data: EvaluationLifecycleCompletedEventData = {
    tenantId,
    occurredAt,
    projectId: tenantId,
    ...foldState,
  };
  return {
    ...event,
    aggregateType: EVALUATION_LIFECYCLE_AGGREGATE_TYPE,
    aggregateId: foldState.evaluationId,
    type: EVALUATION_LIFECYCLE_COMPLETED_EVENT_TYPE,
    data,
  };
}

/**
 * Main's lanes whose work is nurturing's now, for one release. Main's Customer.io syncs (SaaS only)
 * reach the lanes that count the same milestones, each claimed before it is counted; trace's sync
 * is tombstoned, as trace's `projectMetadata` job, queued beside it, records its facts.
 */
export const MAIN_NURTURING_LANE_ALIASES: readonly LaneAlias[] = [
  {
    from: "simulation_processing:subscriber:scenarioRunMilestones",
    to: { jobType: "subscriber", lane: "scenarioRunSucceeded" },
  },
  {
    from: "simulation_processing:reactor:customerIoSimulationSync",
    to: { jobType: "subscriber", lane: "simulationRunFinished" },
    eventTypes: [SIMULATION_RUN_EVENT_TYPES.FINISHED],
  },
  {
    from: "evaluation_processing:reactor:customerIoEvaluationSync",
    to: { jobType: "subscriber", lane: "evaluationCompleted" },
    eventTypes: [EVALUATION_COMPLETED_EVENT_TYPE, EVALUATION_REPORTED_EVENT_TYPE],
    data: mainEvaluationSyncAsLifecycleCompleted,
  },
  {
    from: "trace_processing:reactor:customerIoTraceSync",
    tombstone:
      "trace's projectMetadata job, queued beside it, records the first-trace and trace-received facts nurturing sends",
  },
];

export type NurturingPipeline = StaticPipelineDefinition<
  NurturingSignalRecordedEvent,
  Record<string, never>,
  { name: "recordSignal"; payload: RecordNurturingSignalCommandData }
>;

/**
 * Owners record their own lifecycle events and nurturing reacts to them here as peers (§9),
 * delivered without a hop; a recorded signal command is sent out by the worker's subscriber.
 */
export function buildNurturingPipeline(deps: {
  deliver: (input: {
    key: string;
    signal: NurturingSignal;
    deliveryAttempt?: number;
  }) => Promise<void>;
  /** The organization's member user ids, each told an organization-wide fact. */
  organizationMembers: (organizationId: string) => Promise<string[]>;
  /** The user ids of the organization's admins who can still sign in. */
  organizationAdmins: (organizationId: string) => Promise<string[]>;
  /** The organization nurturing's own copy places the project in; null when it knows none. */
  projectOrganization: (projectId: string) => Promise<string | null>;
  guidedTurnFailed: (data: GuidedOnboardingTurnFailedEventData) => Promise<void>;
  usageReportReceived: (input: {
    data: UsageReportReceivedEventData;
    eventId: string;
  }) => Promise<void>;
  /** Counts a project's batch of settled evaluations and delivers one signal per organization. */
  evaluationsCompleted: (input: {
    evaluations: readonly EvaluationLifecycleCompletedEventData[];
    deliver: (signal: NurturingSignal) => Promise<void>;
  }) => Promise<void>;
  /** Counts a project's batch of finished runs and delivers one signal per organization. */
  simulationRunsFinished: (input: {
    runs: readonly {
      data: SimulationRunFinishedEventData;
      aggregateId: string;
      tenantId: string;
    }[];
    deliver: (signal: NurturingSignal) => Promise<void>;
  }) => Promise<void>;
  /** Decides the first session, agent types and active days from a project's stored sessions. */
  codingSessionsStored: (input: {
    sessions: readonly CodingAgentSessionStoredEventData[];
    deliver: (signal: NurturingSignal) => Promise<void>;
  }) => Promise<void>;
  /** Takes an erased account out of nurturing's own rows; never delivers. */
  forgetErasedUser: (input: { userId: string }) => Promise<void>;
  /** A gateway key's lifecycle fact: a created person's key delivers one person's signal. */
  virtualKeyCreated: (input: {
    data: RecordVkLifecycleCommandData;
    deliver: (signal: NurturingSignal) => Promise<void>;
  }) => Promise<void>;
  /** A budget crossing: a copied person's key delivers one person's signal. */
  keyBudgetCrossed: (input: {
    data: RecordBudgetCrossingCommandData;
    deliver: (signal: NurturingSignal) => Promise<void>;
  }) => Promise<void>;
  /** A key's first request: a copied person's key delivers one person's signal. */
  keyFirstRequested: (input: {
    data: RecordVkFirstRequestCommandData;
    deliver: (signal: NurturingSignal) => Promise<void>;
    deliveryAttempt?: number;
  }) => Promise<void>;
  /** An organization's weekly unbudgeted spend: its admin's signal. */
  unbudgetedSpendRecorded: (input: {
    data: RecordUnbudgetedSpendCommandData;
    deliver: (signal: NurturingSignal) => Promise<void>;
  }) => Promise<void>;
  /** A governance source was created: its creator's signal, else its organization admin's. */
  governanceSourceConnected: (input: {
    data: IngestionSourceFactData;
    deliver: (signal: NurturingSignal) => Promise<void>;
  }) => Promise<void>;
  /** A governance source took its first data: its creator's signal, else the admin's. */
  governanceSourceLive: (input: {
    data: IngestionSourceFactData;
    deliver: (signal: NurturingSignal) => Promise<void>;
  }) => Promise<void>;
}): NurturingPipeline {
  const deliverSignal = (signal: NurturingSignal, deliveryAttempt?: number) =>
    deps.deliver({ key: nurturingSignalKey(signal), signal, deliveryAttempt });
  /** Each signal once, in order: a batch can raise the same day's signal many times over. */
  const deliverEach = async (signals: readonly NurturingSignal[]) => {
    const byKey = new Map(signals.map((signal) => [nurturingSignalKey(signal), signal]));
    for (const [key, signal] of byKey) await deps.deliver({ key, signal });
  };
  /** The project's first application signal of the UTC day; delivery's claim drops the rest. */
  const activeDaySignal = ({
    onboardingVariant,
    ...input
  }: Omit<Parameters<typeof projectActiveDaySignal>[0], "onboardingVariant"> & {
    onboardingVariant?: string | null;
  }) => {
    const parsed = onboardingVariantSchema.safeParse(onboardingVariant);
    return projectActiveDaySignal({
      ...input,
      onboardingVariant: parsed.success ? parsed.data : null,
    });
  };
  return (
    definePipeline({
      name: NURTURING_PIPELINE_NAME,
      aggregate: defineAggregate({ type: NURTURING_SIGNAL_AGGREGATE_TYPE }),
    })
      .withEvents([nurturingSignalRecordedEventSchema])
      .withEventSubscriber("deliverSignal", {
        events: [NURTURING_SIGNAL_RECORDED_EVENT_TYPE],
        handler: (event: NurturingSignalRecordedEvent) =>
          deps.deliver({ key: event.aggregateId, signal: event.data.signal }),
      })
      .withPeerSubscriber("guidedOnboardingRecorded", {
        eventType: GUIDED_ONBOARDING_RECORDED_EVENT_TYPE,
        data: guidedOnboardingRecordedEventDataSchema,
        handle: (data, { aggregateId }) => {
          const signal = guidedOnboardingSignal({ data, aggregateId });
          return deliverSignal(signal);
        },
      })
      .withPeerSubscriber("onboardingVariantAssigned", {
        eventType: ONBOARDING_VARIANT_ASSIGNED_EVENT_TYPE,
        data: onboardingVariantAssignedEventDataSchema,
        handle: (data, { aggregateId }) => {
          const signal = onboardingVariantAssignedSignal({ data, aggregateId });
          return deliverSignal(signal);
        },
      })
      .withPeerSubscriber("guidedOnboardingTurnFailed", {
        eventType: GUIDED_ONBOARDING_TURN_FAILED_EVENT_TYPE,
        data: guidedOnboardingTurnFailedEventDataSchema,
        handle: (data) => deps.guidedTurnFailed(data),
      })
      .withPeerSubscriber("usageReportReceived", {
        eventType: USAGE_REPORT_RECEIVED_EVENT_TYPE,
        data: usageReportReceivedEventDataSchema,
        handle: (data, { eventId }) => deps.usageReportReceived({ data, eventId }),
      })
      .withPeerSubscriber("experimentRan", {
        eventType: EXPERIMENT_RAN_EVENT_TYPE,
        data: experimentRanEventDataSchema,
        handle: (data) => {
          const signal = experimentRanSignal({ data });
          return deliverSignal(signal);
        },
      })
      .withPeerSubscriber("evaluationRan", {
        eventType: EVALUATION_RAN_EVENT_TYPE,
        data: evaluationRanEventDataSchema,
        handle: (data) => {
          const signal = evaluationRanSignal({ data });
          return deliverSignal(signal);
        },
      })
      .withPeerSubscriber(
        "evaluationReported",
        nurturingBatchLane({
          eventType: EVALUATION_REPORTED_EVENT_TYPE,
          data: reportedEvaluationSchema,
          limitedSlots: "first",
          handleBatch: (items) =>
            deps.evaluationsCompleted({
              // A backfill or audit result is no use of the product.
              evaluations: items
                .filter(({ data }) => !isUnreactedEvaluationOrigin(data.origin))
                .map(({ data, context }) =>
                  settledEvaluationOfReported({
                    data,
                    tenantId: context.tenantId,
                    occurredAt: context.occurredAt,
                  }),
                ),
              deliver: deliverSignal,
            }),
        }),
      )
      // Evaluation no longer records this fact; the lane stays so facts already queued are counted.
      .withPeerSubscriber(
        "evaluationCompleted",
        nurturingBatchLane({
          eventType: EVALUATION_LIFECYCLE_COMPLETED_EVENT_TYPE,
          data: evaluationLifecycleCompletedEventDataSchema,
          handleBatch: (items) =>
            deps.evaluationsCompleted({
              evaluations: items.map(({ data }) => data),
              deliver: deliverSignal,
            }),
        }),
      )
      .withPeerSubscriber("subscriptionStarted", {
        eventType: SUBSCRIPTION_STARTED_EVENT_TYPE,
        data: subscriptionStartedEventDataSchema,
        handle: (data, { aggregateId }) => {
          const signal = subscriptionStartedSignal({ data, aggregateId });
          return deliverSignal(signal);
        },
      })
      .withPeerSubscriber("scenarioRunsThresholdReached", {
        eventType: SCENARIO_RUNS_THRESHOLD_REACHED_EVENT_TYPE,
        data: scenarioRunsThresholdReachedEventDataSchema,
        handle: async (data, context) => {
          const memberUserIds = await deps.organizationMembers(data.organizationId);
          return deliverSignal(scenarioRunsThresholdSignal({ data, ...context, memberUserIds }));
        },
      })
      .withPeerSubscriber("scenarioRunGraceEnded", {
        eventType: SCENARIO_RUN_GRACE_ENDED_EVENT_TYPE,
        data: scenarioRunGraceEndedEventDataSchema,
        handle: async (data, context) => {
          const memberUserIds = await deps.organizationMembers(data.organizationId);
          return deliverSignal(scenarioRunGraceEndedSignal({ data, ...context, memberUserIds }));
        },
      })
      .withPeerSubscriber("onlineEvaluationCapped", {
        eventType: EVALUATION_ONLINE_EVALUATION_CAPPED_EVENT_TYPE,
        data: evaluationOnlineEvaluationCappedEventDataSchema,
        handle: (data) => tellOnlineEvaluationCapped({ data, deps, deliverSignal }),
      })
      .withPeerSubscriber("piiChecksMaximumNoticed", {
        eventType: PII_CHECKS_MAXIMUM_NOTICED_EVENT_TYPE,
        data: piiChecksMaximumNoticedEventDataSchema,
        handle: async (data) => {
          const adminUserIds = await deps.organizationAdmins(data.organizationId);
          return deliverSignal(piiChecksMaximumSignal({ data, adminUserIds }));
        },
      })
      .withPeerSubscriber("creditsPurchased", {
        eventType: CREDITS_PURCHASED_EVENT_TYPE,
        data: creditsPurchasedEventDataSchema,
        handle: (data, { aggregateId }) => {
          const signal = creditsPurchasedSignal({ data, aggregateId });
          return deliverSignal(signal);
        },
      })
      .withPeerSubscriber("checkoutCompleted", {
        eventType: CHECKOUT_COMPLETED_EVENT_TYPE,
        data: checkoutCompletedEventDataSchema,
        handle: (data, { aggregateId }) => {
          const signal = checkoutCompletedSignal({ data, aggregateId });
          return deliverSignal(signal);
        },
      })
      .withPeerSubscriber("sessionStarted", {
        eventType: SESSION_STARTED_EVENT_TYPE,
        data: sessionStartedEventDataSchema,
        handle: (data, { aggregateId }) => {
          const signal = sessionStartedSignal({ data, aggregateId });
          return deliverSignal(signal);
        },
      })
      .withPeerSubscriber("sessionRenewed", {
        eventType: SESSION_RENEWED_EVENT_TYPE,
        data: sessionRenewedEventDataSchema,
        handle: (data, { aggregateId }) => {
          const signal = sessionRenewedSignal({ data, aggregateId });
          return deliverSignal(signal);
        },
      })
      .withPeerSubscriber("ssoAutoAdded", {
        eventType: SSO_AUTO_ADDED_EVENT_TYPE,
        data: ssoAutoAddedEventDataSchema,
        handle: (data, { aggregateId }) => {
          const signal = ssoAutoAddedSignal({ data, aggregateId });
          return deliverSignal(signal);
        },
        options: { onExhausted: "dead-letter" },
      })
      .withPeerSubscriber("organizationSignedUp", {
        eventType: ORGANIZATION_SIGNED_UP_EVENT_TYPE,
        data: organizationSignedUpEventDataSchema,
        handle: (data, { aggregateId }) => {
          const signal = signedUpSignal({ data, aggregateId });
          return deliverSignal(signal);
        },
      })
      .withPeerSubscriber("userRegistered", {
        eventType: USER_REGISTERED_EVENT_TYPE,
        data: userLifecycleEventDataSchema,
        handle: (data) => {
          const signal = userRegisteredSignal({ data });
          return deliverSignal(signal);
        },
      })
      // Identify only (round 35): a seeded fact names an account older than the fact, never sent.
      .withPeerSubscriber("userCreated", {
        eventType: USER_CREATED_EVENT_TYPE,
        data: userCreatedEventDataSchema,
        handle: async (data) => {
          if (data.backfilled) return;
          const signal = userCreatedSignal({ data });
          await deliverSignal(signal);
        },
      })
      // A held sign-up is not sent at creation; staff's Accept sends it here (ADR-223). Whether
      // anything was held back is nurturing's own mark, so the fact says nothing of it. Each fact
      // in its own group: a second Accept never waits behind a first whose retries blocked it.
      .withPeerSubscriber("signUpAccepted", {
        eventType: SIGN_UP_SCREENING_ACCEPTED_EVENT_TYPE,
        data: signUpScreeningAcceptedEventDataSchema,
        options: { groupKeyFn: (event) => event.id },
        handle: (data, { deliveryAttempt }) =>
          deliverSignal(signUpAcceptedSignal({ data }), deliveryAttempt),
      })
      .withPeerSubscriber("authSignedUp", {
        eventType: SIGNED_UP_EVENT_TYPE,
        data: signedUpEventDataSchema,
        handle: (data) => {
          const signal = userRegisteredSignal({ data });
          return deliverSignal(signal);
        },
      })
      .withPeerSubscriber("membersInvited", {
        eventType: MEMBERS_INVITED_EVENT_TYPE,
        data: membersInvitedEventDataSchema,
        handle: (data, { aggregateId }) => {
          const signal = membersInvitedSignal({ data, aggregateId });
          return deliverSignal(signal);
        },
      })
      .withPeerSubscriber("inviteAccepted", {
        eventType: INVITE_ACCEPTED_EVENT_TYPE,
        data: inviteAcceptedEventDataSchema,
        handle: (data, { aggregateId }) => {
          const signal = inviteAcceptedSignal({ data, aggregateId });
          return deliverSignal(signal);
        },
        options: { onExhausted: "dead-letter" },
      })
      .withPeerSubscriber("memberRoleChanged", {
        eventType: ORGANIZATION_MEMBER_ROLE_CHANGED_EVENT_TYPE,
        data: organizationMemberRoleChangedEventDataSchema,
        handle: (data, { aggregateId }) => {
          const signal = memberRoleChangedSignal({ data, aggregateId });
          return deliverSignal(signal);
        },
      })
      .withPeerSubscriber("memberAdmitted", {
        eventType: ORGANIZATION_MEMBER_ADMITTED_EVENT_TYPE,
        data: organizationMemberAdmittedEventDataSchema,
        handle: (data, { aggregateId }) => {
          const signal = memberAdmittedSignal({ data, aggregateId });
          return deliverSignal(signal);
        },
      })
      .withPeerSubscriber("integrationMethodChosen", {
        eventType: INTEGRATION_METHOD_CHOSEN_EVENT_TYPE,
        data: integrationMethodChosenEventDataSchema,
        handle: (data, { aggregateId }) => {
          const signal = integrationMethodChosenSignal({ data, aggregateId });
          return deliverSignal(signal);
        },
      })
      .withPeerSubscriber("promptCreated", {
        eventType: PROMPT_CREATED_EVENT_TYPE,
        data: promptCreatedEventDataSchema,
        handle: (data, context) => {
          const signal = promptCreatedSignal({ data, ...context });
          return deliverSignal(signal);
        },
      })
      .withPeerSubscriber("workflowCreated", {
        eventType: WORKFLOW_CREATED_EVENT_TYPE,
        data: workflowCreatedEventDataSchema,
        handle: (data, context) => {
          const signal = workflowCreatedSignal({ data, ...context });
          return deliverSignal(signal);
        },
      })
      .withPeerSubscriber("scenarioCreated", {
        eventType: SCENARIO_CREATED_EVENT_TYPE,
        data: scenarioCreatedEventDataSchema,
        handle: (data, context) => {
          const signal = scenarioCreatedSignal({ data, ...context });
          return deliverSignal(signal);
        },
      })
      .withPeerSubscriber("scenarioRunSucceeded", {
        eventType: SIMULATION_RUN_EVENT_TYPES.FINISHED,
        data: simulationRunFinishedEventDataSchema,
        handle: async (data, context) => {
          for (const signal of scenarioRunSucceededSignal({ data, ...context })) {
            await deliverSignal(signal);
          }
          for (const signal of scenarioRunActiveDaySignal({ data, ...context })) {
            await deliverSignal(signal);
          }
        },
      })
      .withPeerSubscriber(
        "simulationRunFinished",
        nurturingBatchLane({
          eventType: SIMULATION_RUN_EVENT_TYPES.FINISHED,
          data: simulationRunFinishedEventDataSchema,
          handleBatch: (items) =>
            deps.simulationRunsFinished({
              runs: items.map(({ data, context }) => ({
                data,
                aggregateId: context.aggregateId,
                tenantId: context.tenantId,
              })),
              deliver: deliverSignal,
            }),
        }),
      )
      .withPeerSubscriber("firstTraceRecorded", {
        eventType: FIRST_TRACE_RECORDED_EVENT_TYPE,
        data: firstTraceRecordedEventDataSchema,
        handle: async (data, { aggregateId }) => {
          const signal = firstTraceRecordedSignal({ data, aggregateId });
          await deliverSignal(signal);
          const activeDay = activeDaySignal({ source: "trace", ...data });
          await deliverSignal(activeDay);
        },
        options: { onExhausted: "dead-letter" },
      })
      // One trace_received per batch, the latest: Customer.io debounces it per tenant anyway.
      .withPeerSubscriber(
        "traceReceived",
        nurturingBatchLane({
          eventType: TRACE_RECEIVED_EVENT_TYPE,
          data: traceReceivedEventDataSchema,
          handleBatch: async (items) => {
            const datas = items.map(({ data }) => data);
            const latest = datas.reduce((a, b) => (b.occurredAt > a.occurredAt ? b : a));
            await deliverEach([
              traceReceivedSignal({ data: latest }),
              ...datas.map((data) => activeDaySignal({ source: "trace", ...data })),
            ]);
          },
        }),
      )
      .withPeerSubscriber(
        "codingAgentSessionStored",
        nurturingBatchLane({
          eventType: CODING_AGENT_SESSION_STORED_EVENT_TYPE,
          data: codingAgentSessionStoredEventDataSchema,
          onExhausted: "dead-letter",
          handleBatch: (items) =>
            deps.codingSessionsStored({
              sessions: items.map(({ data }) => data),
              deliver: deliverSignal,
            }),
        }),
      )
      // User's erasure fact: nurturing deletes its own rows naming the account, and sends nothing.
      .withPeerSubscriber("userErased", {
        eventType: USER_ERASED_EVENT_TYPE,
        data: userErasedEventDataSchema,
        handle: ({ userId }) => deps.forgetErasedUser({ userId }),
      })
      .withPeerSubscriber("appPageOpened", {
        eventType: APP_PAGE_OPENED_EVENT_TYPE,
        data: appPageOpenedEventDataSchema,
        handle: (data) => deliverEach(appOpenedSignals({ data })),
        // A spent send must not block the person's later facts; a later one sends again.
        options: { onExhausted: "dead-letter" },
      })
      // Gateway's key facts: the recipient is chosen from nurturing's own key and member copies.
      .withPeerSubscriber("virtualKeyCreated", {
        eventType: GATEWAY_VK_LIFECYCLE_EVENT_TYPE,
        data: recordVkLifecycleCommandDataSchema,
        handle: (data) => deps.virtualKeyCreated({ data, deliver: deliverSignal }),
      })
      .withPeerSubscriber("keyBudgetThreshold", {
        eventType: GATEWAY_BUDGET_CROSSING_EVENT_TYPE,
        data: recordBudgetCrossingCommandDataSchema,
        handle: (data) => deps.keyBudgetCrossed({ data, deliver: deliverSignal }),
      })
      .withPeerSubscriber("keyFirstRequest", {
        eventType: GATEWAY_VK_FIRST_REQUEST_EVENT_TYPE,
        data: recordVkFirstRequestCommandDataSchema,
        handle: (data, { deliveryAttempt }) =>
          deps.keyFirstRequested({ data, deliveryAttempt, deliver: deliverSignal }),
      })
      .withPeerSubscriber("gatewaySpendWithoutBudget", {
        eventType: GATEWAY_UNBUDGETED_SPEND_EVENT_TYPE,
        data: recordUnbudgetedSpendCommandDataSchema,
        handle: (data) => deps.unbudgetedSpendRecorded({ data, deliver: deliverSignal }),
      })
      .withPeerSubscriber("governanceSourceConnected", {
        eventType: INGESTION_SOURCE_CREATED_EVENT_TYPE,
        data: ingestionSourceFactDataSchema,
        handle: (data) => deps.governanceSourceConnected({ data, deliver: deliverSignal }),
      })
      .withPeerSubscriber("governanceSourceLive", {
        eventType: INGESTION_SOURCE_WENT_LIVE_EVENT_TYPE,
        data: ingestionSourceFactDataSchema,
        handle: (data) => deps.governanceSourceLive({ data, deliver: deliverSignal }),
      })
      .withPeerSubscriber("langyFirstMessageSeen", {
        eventType: LANGY_FIRST_MESSAGE_SEEN_EVENT_TYPE,
        data: langyFirstMessageSeenEventDataSchema,
        handle: (data) => deliverSignal(langyFirstMessageSeenSignal({ data })),
        // A spent send must not block the person's later facts; a later one sends again.
        options: { onExhausted: "dead-letter" },
      })
      // Insight's facts for PostHog: one signal per event, never its words or ids.
      .withPeerSubscriber("insightFiled", {
        eventType: INSIGHT_EVENT_TYPES.FILED,
        data: insightFiledEventDataSchema,
        handle: (data, context) => deliverEach(insightFiledSignal({ data, context })),
      })
      .withPeerSubscriber("insightSeen", {
        eventType: INSIGHT_EVENT_TYPES.SEEN,
        data: insightReaderEventDataSchema,
        handle: (data, context) =>
          deliverSignal(insightReaderSignal({ act: "seen", data, context })),
      })
      .withPeerSubscriber("insightArchived", {
        eventType: INSIGHT_EVENT_TYPES.ARCHIVED,
        data: insightReaderEventDataSchema,
        handle: (data, context) =>
          deliverSignal(insightReaderSignal({ act: "archived", data, context })),
      })
      .withPeerSubscriber("insightKept", {
        eventType: INSIGHT_EVENT_TYPES.KEPT,
        data: insightReaderEventDataSchema,
        handle: (data, context) =>
          deliverSignal(insightReaderSignal({ act: "kept", data, context })),
      })
      .withCommand("recordSignal", RecordNurturingSignalCommand)
      .withLaneAliases(MAIN_NURTURING_LANE_ALIASES)
      .build()
  );
}

export const nurturingEventing = defineEventingModule({
  pipeline: NURTURING_PIPELINE_NAME,
  build: ({ app }: EventingSetup<never, NurturingModule>) => app.pipeline(),
  connect: ({ app, commands }) => app.connectCommands(commands),
});

/** Told to every member of the project's organization, unless a budget stopped the evaluation. */
async function tellOnlineEvaluationCapped({
  data,
  deps,
  deliverSignal,
}: {
  data: EvaluationOnlineEvaluationCappedEventData;
  deps: {
    projectOrganization: (projectId: string) => Promise<string | null>;
    organizationMembers: (organizationId: string) => Promise<string[]>;
  };
  deliverSignal: (signal: NurturingSignal) => Promise<void>;
}): Promise<void> {
  // This message is about the daily cap. A budget has its own crossing fact and webhook event.
  if (data.budget) return;
  const organizationId = await deps.projectOrganization(data.projectId);
  if (organizationId === null) return;
  const memberUserIds = await deps.organizationMembers(organizationId);
  await deliverSignal(onlineEvaluationCappedSignal({ data, organizationId, memberUserIds }));
}
