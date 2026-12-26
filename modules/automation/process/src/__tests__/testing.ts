import { TRIGGER_MATCH_PLAN_VERSION, type TriggerMatchPlan } from "@langwatch/automation-contract";
import type { Monitor, MonitorApi } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowInstant, type Instant } from "@langwatch/time";
import type { SetTraceLabelsInput, TraceApi, TracePlatformLabel } from "@langwatch/trace-contract";

import type { AutomationGraphNotifier } from "../channels/automation-graph-alert.channel.ts";
import type { AutomationRunawayNotice } from "../channels/automation-runaway-notice.channel.ts";
import { AutomationTestFire } from "../channels/automation-test-fire.channel.ts";
import { AutomationDispatchError } from "../features/graph-alert/services/automation-graph-activity.service.ts";
import { TriggerLabelRemovalService } from "../features/label/services/trigger-label-removal.service.ts";
import type { AutomationMicrobatchQueue } from "../features/microbatch/services/automation-microbatch-queue.service.ts";
import type { AutomationQueryRefusals } from "../features/query-refusal/services/automation-query-refusal-late.service.ts";
import { AutomationEmailCapService } from "../features/runaway/services/email-cap.service.ts";
import type { AutomationRunawaySignals } from "../features/runaway/services/runaway-containment.service.ts";
import { AutomationSlackConnectionService } from "../features/slack/services/automation-slack-connection.service.ts";
import { SlackDestinationService } from "../features/slack/services/slack-destination.service.ts";
import { AutomationRunawayRepository } from "../repositories/automation-runaway.repository.ts";
import type { TriggerSecretSeal } from "../repositories/trigger.repository.ts";
import type { AutomationHolds } from "../services/automation-owner-hold.service.ts";
import { AutomationLogger } from "../services/automation.service.ts";
import { TriggerMonitorGateService } from "../services/trigger-monitor-gate.service.ts";
import type { TriggerQueryFlag } from "../services/trigger-query-flag.service.ts";

/** Stores secrets as given, as the memory trigger repository does, for fixtures that read none. */
const PLAIN_SECRETS: TriggerSecretSeal = {
  openSecret: ({ sealed }) => sealed,
  sealSecret: ({ plain }) => plain,
};

/** A project where nothing waits for an owner, as every shared one is. */
export const NOTHING_HELD: AutomationHolds = {
  isHeld: async () => false,
  findHeld: async () => new Set(),
};

/** Slack as a project with no connections: every destination is the automation's own. */
export function createTestSlackDestinations(): SlackDestinationService {
  return SlackDestinationService.create({
    slack: { findUsableSlackSecret: async () => [] },
    triggers: PLAIN_SECRETS,
  });
}

/** Refusals that pause nothing, for a run no privacy setting refuses. */
export const NO_QUERY_REFUSALS: AutomationQueryRefusals = {
  record: async () => "waiting",
  clear: async () => {},
};

/** Saves that name no connection and claims that land nowhere. */
export function createTestSlackConnections(): AutomationSlackConnectionService {
  return AutomationSlackConnectionService.create({
    slack: {
      getUsableSlackConnection: () =>
        Promise.reject(new Error("no Slack connection in this fixture")),
      findOrCreateSlackConnectionForSecret: () =>
        Promise.reject(new Error("no Slack connection in this fixture")),
      claimConnection: async () => {},
      releaseConnection: async () => {},
    },
    projects: { getOrganizationId: async () => "organization-test" },
    triggers: PLAIN_SECRETS,
  });
}

/**
 * The graph-alert vertical's fixtures, so a composition root can prove its own
 * wiring against the same rows the feature's own suite uses rather than
 * inventing a second stand-in that agrees with nothing.
 */
export {
  breachingAnalytics,
  createGraphActivityPrismaDouble,
  customGraphRow,
  FROZEN_NOW,
  graphTriggerRow,
  OneProject,
  RecordingDelivery,
  SilentLogger,
  TestDispatchErrors,
} from "./fixtures/graph-activity.fixture.ts";
import { MemoryAutomationEmailCapRepository } from "../repositories/memory/memory.automation-email-cap.repository.ts";

class TestNotifier implements AutomationGraphNotifier {
  async dispatch() {
    return {
      channel: "none" as const,
      didSend: false,
      missingVariables: [],
      renderErrors: [],
    };
  }
}
class TestLogger extends AutomationLogger {
  error(): void {}
  debug(): void {}
  info(): void {}
  warn(): void {}
}
class TestDispatchErrors extends AutomationDispatchError {
  isTerminal(): boolean {
    return false;
  }
  createTerminal(message: string): unknown {
    return new Error(message);
  }
}
class TestRunaway
  extends AutomationRunawayRepository
  implements AutomationRunawayNotice, AutomationRunawaySignals
{
  async countProjectTracesOnDay() {
    return 0;
  }
  async notificationRecipients() {
    return [];
  }
  async sendLimitEmail() {}
  async findNextStep() {
    return undefined;
  }
  async claimOnce() {
    return "already-claimed" as const;
  }
  async releaseClaim() {}
  async projectName() {
    return "Project";
  }
  async automationUrl() {
    return "http://automation.test";
  }
  onCeilingBreach() {}
  onAutoPaused() {}
  onContainmentFailed() {}
  error() {}
  warn() {}
  info() {}
}

class TestFireDelivery extends AutomationTestFire {
  async sendEmail(): Promise<void> {}
  async sendSlack(): Promise<void> {}
  async sendSlackBot(): Promise<void> {}
  async sendWebhook(): Promise<{ status: number }> {
    return { status: 200 };
  }
}

export function createAutomationTestFire(): AutomationTestFire {
  return new TestFireDelivery();
}

/** Complete deterministic graph capability for service tests that do not
 * exercise analytics/provider delivery. */
export function createAutomationTestRuntime(): {
  emailCaps: AutomationEmailCapService;
  projects: never;
  analytics: never;
  notifier: TestNotifier;
  baseHost: string;
  logger: TestLogger;
  slackDestinations: SlackDestinationService;
  dispatchErrors: TestDispatchErrors;
  runaway: TestRunaway;
  testFire: TestFireDelivery;
} {
  return {
    emailCaps: AutomationEmailCapService.create({
      store: MemoryAutomationEmailCapRepository.create(),
      fallback: MemoryAutomationEmailCapRepository.create(),
    }),
    projects: {} as never,
    analytics: {} as never,
    notifier: new TestNotifier(),
    baseHost: "http://automation.test",
    logger: new TestLogger(),
    slackDestinations: createTestSlackDestinations(),
    dispatchErrors: new TestDispatchErrors(),
    runaway: new TestRunaway(),
    testFire: new TestFireDelivery(),
  };
}

/** The editor flag as a trigger reads it, fixed on or off for the test. */
export function fixedQueryFlag(on: boolean): TriggerQueryFlag {
  return { isOn: async () => on, readState: async () => (on ? "on" : "off") };
}

/** The editor flag when its organization or flag store cannot be read. */
export function unreadableQueryFlag(): TriggerQueryFlag {
  return { isOn: async () => false, readState: async () => "unreadable" };
}

/** A rows plan over traces whose settled-trace conditions are `traceFilter`. */
export function tracesRowsPlan(traceFilter: string): TriggerMatchPlan {
  return {
    version: TRIGGER_MATCH_PLAN_VERSION,
    subject: "traces",
    shape: "rows",
    conditions: [
      {
        text: traceFilter,
        kind: "trace",
        runsOn: "settled_trace",
        filter: traceFilter,
        evaluationRow: null,
        added: false,
      },
    ],
    traceFilter,
    evaluationRow: [],
    needsClickHouse: false,
    usesPeriod: false,
  };
}

/** A rows plan over evaluations: failing online or guardrail results of `evaluatorId`. */
export function failingResultsPlan(evaluatorId: string): TriggerMatchPlan {
  const evaluationRow: TriggerMatchPlan["evaluationRow"] = [
    { column: "EvaluatorId", operator: "equals", value: evaluatorId },
    { column: "Passed", operator: "equals", value: 0 },
  ];
  return {
    version: TRIGGER_MATCH_PLAN_VERSION,
    subject: "evaluations",
    shape: "rows",
    conditions: [
      {
        text: `EvaluatorId = '${evaluatorId}' AND Passed = 0`,
        kind: "evaluation",
        runsOn: "evaluation_event",
        filter: null,
        evaluationRow,
        added: false,
      },
    ],
    traceFilter: null,
    evaluationRow,
    needsClickHouse: false,
    usesPeriod: false,
  };
}

type MicrobatchAppend = Parameters<AutomationMicrobatchQueue["append"]>[0];

/** The trigger micro-batch queue as the list of what the subscribers appended to it. */
export function recordingMicrobatchQueue(): AutomationMicrobatchQueue & {
  appended: MicrobatchAppend[];
} {
  const appended: MicrobatchAppend[] = [];
  return {
    appended,
    append: async (input) => {
      appended.push(input);
    },
  };
}

/** A rows plan over `subject` with one condition only ClickHouse can check. */
export function microbatchPlan(
  subject: TriggerMatchPlan["subject"] = "traces",
  evaluationRow: TriggerMatchPlan["evaluationRow"] = [],
): TriggerMatchPlan {
  const text = "positionCaseInsensitive(CapturedOutput, 'refund') > 0";
  return {
    version: TRIGGER_MATCH_PLAN_VERSION,
    subject,
    shape: "rows",
    conditions: [
      {
        text,
        kind: "custom",
        runsOn: "microbatch",
        filter: null,
        evaluationRow: null,
        added: false,
      },
    ],
    traceFilter: null,
    evaluationRow,
    needsClickHouse: true,
    usesPeriod: false,
  };
}

/** A value plan over evaluations: the failure rate of `monitor_1`, not grouped, with a count. */
export function valueRatePlan(): TriggerMatchPlan {
  const evaluationRow: TriggerMatchPlan["evaluationRow"] = [
    { column: "EvaluatorId", operator: "equals", value: "monitor_1" },
  ];
  return {
    version: TRIGGER_MATCH_PLAN_VERSION,
    subject: "evaluations",
    shape: "value",
    conditions: [
      {
        text: "EvaluatorId = 'monitor_1'",
        kind: "evaluation",
        runsOn: "evaluation_event",
        filter: null,
        evaluationRow,
        added: false,
      },
    ],
    traceFilter: null,
    evaluationRow,
    needsClickHouse: false,
    usesPeriod: true,
    value: { groupBy: [], counts: true },
  };
}

/** A stored online evaluation a trigger may follow up on; running unless told otherwise. */
export function followUpMonitor(input: {
  id: string;
  enabled?: boolean;
  cappedUntil?: Date | null;
}): Monitor {
  const at = new Date("2026-12-01T00:00:00Z");
  return {
    id: input.id,
    projectId: "project-1",
    experimentId: null,
    evaluatorId: null,
    checkType: "langevals/llm_boolean",
    name: input.id,
    slug: input.id,
    executionMode: "ON_MESSAGE",
    enabled: input.enabled ?? true,
    preconditions: [],
    parameters: {},
    mappings: null,
    sample: 1,
    level: "trace",
    threadIdleTimeout: null,
    createdAt: at,
    updatedAt: at,
    cappedUntil: input.cappedUntil ?? null,
  };
}

/** Label removal over a trace holding `held`; each label write lands in `writes`. */
export function labelRemovalOver(
  input: { held?: readonly TracePlatformLabel[]; writes?: SetTraceLabelsInput[] } = {},
): TriggerLabelRemovalService {
  const writes = input.writes ?? [];
  return TriggerLabelRemovalService.create({
    labels: createApiFixture<TraceApi>({
      findTraceLabels: async () => [...(input.held ?? [])],
      setTraceLabels: async (write) => {
        writes.push(write);
      },
    }),
  });
}

/** The gate over a fixed set of stored monitors, as monitor answers `getAllByIds`. */
export function monitorGateOver(
  monitors: readonly Monitor[],
  now: () => Instant = () => nowInstant(),
): TriggerMonitorGateService {
  return TriggerMonitorGateService.create({
    monitors: createApiFixture<MonitorApi>({
      getAllByIds: async ({ monitorIds }) =>
        monitors.filter((monitor) => monitorIds.includes(monitor.id)),
    }),
    now,
  });
}
