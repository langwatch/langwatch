/**
 * The settled windows, batch alert triggers and recording notifier the batch alert tests share.
 * @see modules/automation/specs/trigger-batch-alerts.feature
 */
import {
  TRIGGER_MATCH_PLAN_VERSION,
  type BatchAlertMetric,
  type Trigger,
} from "@langwatch/automation-contract";
import type { EvaluationBatchWindowSettledEventData } from "@langwatch/evaluation-contract";
import { Temporal } from "@langwatch/time";

import {
  AutomationGraphNotifier,
  type GraphAlertDispatchInput,
  type GraphAlertDispatchResult,
} from "../../../../channels/automation-graph-alert.channel.ts";

export const PROJECT = "project-1";
export const MONITOR = "monitor-1";
export const NOW = Temporal.Instant.from("2026-12-19T00:20:00Z");
export const DAY_MS = 86_400_000;
export const END = Date.parse("2026-12-19T00:00:00Z");
export const QUERY =
  "SELECT countIf(Passed = 1) / count() AS value, count() AS n FROM evaluations " +
  `WHERE EvaluatorId = '${MONITOR}' AND ScheduledAt >= {dashboard_context_period_start:DateTime64(3)}`;

export type Window = Omit<EvaluationBatchWindowSettledEventData, "tenantId" | "occurredAt">;

export function windowOf(overrides: Partial<Window> = {}): Window {
  return {
    projectId: PROJECT,
    monitorId: MONITOR,
    periodStartMs: END - DAY_MS,
    periodEndMs: END,
    status: "judged",
    error: null,
    matched: 10,
    sent: 10,
    judged: 10,
    capped: 0,
    skipped: 0,
    failed: 0,
    passed: 7,
    withVerdict: 10,
    scored: 10,
    averageScore: 0.7,
    ...overrides,
  };
}

export function batchTrigger({
  metric = "pass_rate",
  threshold = 0.9,
  operator = "lt",
}: { metric?: BatchAlertMetric; threshold?: number; operator?: string } = {}): Trigger {
  return {
    id: "trigger-1",
    projectId: PROJECT,
    name: "Faithfulness: batch alert",
    action: "SEND_EMAIL",
    triggerKind: "ALERT",
    actionParams: {
      members: ["a@example.com"],
      operator,
      threshold,
      timePeriod: 1440,
      minResults: 0,
      cooldownMinutes: 0,
      batch: { metric },
    },
    filters: {},
    filterQuery: null,
    query: QUERY,
    matchPlan: {
      version: TRIGGER_MATCH_PLAN_VERSION,
      subject: "evaluations",
      shape: "value",
      conditions: [],
      traceFilter: null,
      evaluationRow: [],
      needsClickHouse: false,
      usesPeriod: true,
      value: { groupBy: [], counts: true },
    },
    monitorId: MONITOR,
    active: true,
    deleted: false,
    pausedReason: null,
    pausedAt: null,
    message: null,
    alertType: null,
    customGraphId: null,
    notificationCadence: "immediate",
    traceDebounceMs: 0,
    templates: {
      slackTemplateType: null,
      slackTemplate: null,
      emailSubjectTemplate: null,
      emailBodyTemplate: null,
    },
    createdAt: new Date("2026-12-01T00:00:00Z"),
    updatedAt: new Date("2026-12-01T00:00:00Z"),
    lastRunAt: null,
  };
}

export class RecordingNotifier extends AutomationGraphNotifier {
  readonly sent: GraphAlertDispatchInput[] = [];
  failures = 0;
  async dispatch(input: GraphAlertDispatchInput): Promise<GraphAlertDispatchResult> {
    if (this.failures > 0) {
      this.failures -= 1;
      throw new Error("the mail server is down");
    }
    this.sent.push(input);
    return { channel: "email", didSend: true, missingVariables: [], renderErrors: [] };
  }
}
