/**
 * @see modules/automation/specs/trigger-query-value-alerts.feature
 * Alerts on a query's value over the memory store: the sweep's cadence and flag, and one check's
 * statement, groups and incidents, with analytics answering from a table of rows.
 */
import {
  LangWatchQLRateLimitedError,
  type AnalyticsApi,
  type LangWatchQLExecuteInput,
} from "@langwatch/analytics-contract";
import {
  TRIGGER_MATCH_PLAN_VERSION,
  type Trigger,
  type TriggerMatchPlan,
  type TriggerValueOutput,
} from "@langwatch/automation-contract";
import type { Monitor } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal, type Instant } from "@langwatch/time";
import type { TraceApi } from "@langwatch/trace-contract";
import { beforeEach, describe, expect, it } from "vitest";

import {
  contentRestriction,
  HIDDEN_SENTENCE,
  REDACTED,
} from "../../../../__tests__/fixtures/content-restriction.fixture.ts";
import {
  OneProject,
  SilentLogger,
  TestDispatchErrors,
} from "../../../../__tests__/fixtures/graph-activity.fixture.ts";
import {
  refuseHiddenTools,
  TOOLS_RESTRICTED_PROJECT,
} from "../../../../__tests__/fixtures/tools-restricted-project.fixture.ts";
import {
  createTestSlackDestinations,
  fixedQueryFlag,
  followUpMonitor,
  monitorGateOver,
} from "../../../../__tests__/testing.ts";
import {
  AutomationGraphNotifier,
  type GraphAlertDispatchInput,
  type GraphAlertDispatchResult,
} from "../../../../channels/automation-graph-alert.channel.ts";
import { MemoryAutomationStore } from "../../../../repositories/memory/memory.automation.store.ts";
import { MemoryTriggerLatestEvaluationRepository } from "../../../../repositories/memory/memory.trigger-latest-evaluation.repository.ts";
import { MemoryTriggerRepository } from "../../../../repositories/memory/memory.trigger.repository.ts";
import { MemoryValueAlertIncidentRepository } from "../../../../repositories/memory/memory.value-alert-incident.repository.ts";
import {
  assertValueAlertAction,
  isValueAlertDue,
  valueAlertMetricLabel,
  valueAlertMetricName,
  valueAlertStatement,
  valueAlertWindow,
} from "../../../../rules/value-alert.rules.ts";
import { TriggerLatestEvaluationService } from "../../../../services/trigger-latest-evaluation.service.ts";
import { ValueAlertEvaluatorService } from "../value-alert-evaluator.service.ts";
import { ValueAlertSweepService } from "../value-alert-sweep.service.ts";

const PROJECT = "project-1";
const NOW = Temporal.Instant.from("2026-12-18T12:00:00Z");
const MONITOR = "EvaluatorId = 'monitor_1'";
const IN_PERIOD = "ScheduledAt >= {dashboard_context_period_start:DateTime64(3)}";
const QUERY =
  "SELECT Model, countIf(Passed = 0) / count() AS value, count() AS n FROM evaluations " +
  `WHERE ${MONITOR} AND ${IN_PERIOD} GROUP BY Model`;
const GUARD = "(Origin = 'online' OR IsGuardrail = 1)";
const UNTIL_END = "ScheduledAt < {dashboard_context_period_end:DateTime64(3)}";

function valuePlan(output: TriggerValueOutput): TriggerMatchPlan {
  return {
    version: TRIGGER_MATCH_PLAN_VERSION,
    subject: "evaluations",
    shape: "value",
    conditions: [
      {
        text: MONITOR,
        kind: "evaluation",
        runsOn: "evaluation_event",
        filter: null,
        evaluationRow: [{ column: "EvaluatorId", operator: "equals", value: "monitor_1" }],
        added: false,
      },
      {
        text: IN_PERIOD,
        kind: "period",
        runsOn: "window",
        filter: null,
        evaluationRow: null,
        added: false,
      },
    ],
    traceFilter: null,
    evaluationRow: [{ column: "EvaluatorId", operator: "equals", value: "monitor_1" }],
    needsClickHouse: false,
    usesPeriod: true,
    value: output,
  };
}

function valueTrigger(overrides: Partial<Trigger> = {}): Trigger {
  return {
    id: "trigger-1",
    projectId: PROJECT,
    name: "Failure rate",
    action: "SEND_EMAIL",
    triggerKind: "ALERT",
    actionParams: {
      members: ["a@example.com"],
      operator: "gt",
      threshold: 0.2,
      timePeriod: 60,
      minResults: 20,
      cooldownMinutes: 60,
    },
    filters: {},
    filterQuery: null,
    query: QUERY,
    matchPlan: valuePlan({ groupBy: ["Model"], counts: true }),
    monitorId: null,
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
    ...overrides,
  };
}

class RecordingNotifier extends AutomationGraphNotifier {
  readonly sent: GraphAlertDispatchInput[] = [];
  async dispatch(input: GraphAlertDispatchInput): Promise<GraphAlertDispatchResult> {
    this.sent.push(input);
    return { channel: "email", didSend: true, missingVariables: [], renderErrors: [] };
  }
}

const minutes = (count: number): Instant => NOW.subtract({ minutes: count });

describe("value alert rules", () => {
  /** @scenario "A value alert is checked every twelfth of its window and at most once a minute" */
  it("is due every twelfth of the window, at most once a minute, and at once when never checked", () => {
    expect(isValueAlertDue({ lastCheckedAt: minutes(4), now: NOW, timePeriod: 60 })).toBe(false);
    expect(isValueAlertDue({ lastCheckedAt: minutes(5), now: NOW, timePeriod: 60 })).toBe(true);
    const thirtySecondsAgo = NOW.subtract({ seconds: 30 });
    expect(isValueAlertDue({ lastCheckedAt: thirtySecondsAgo, now: NOW, timePeriod: 6 })).toBe(
      false,
    );
    expect(isValueAlertDue({ lastCheckedAt: minutes(1), now: NOW, timePeriod: 6 })).toBe(true);
    expect(isValueAlertDue({ lastCheckedAt: null, now: NOW, timePeriod: 60 })).toBe(true);
  });

  it("refuses any action but a notification", () => {
    expect(() => assertValueAlertAction({ action: "SEND_SLACK_MESSAGE" })).not.toThrow();
    expect(() => assertValueAlertAction({ action: "ADD_TO_DATASET" })).toThrow(
      expect.objectContaining({ code: "trigger_value_alert_action_unsupported" }),
    );
  });
});

describe("ValueAlertSweepService", () => {
  let store: MemoryAutomationStore;
  let latest: TriggerLatestEvaluationService;

  beforeEach(() => {
    store = MemoryAutomationStore.create();
    latest = TriggerLatestEvaluationService.create({
      repository: MemoryTriggerLatestEvaluationRepository.create(),
      logger: new SilentLogger(),
    });
  });

  function sweep(flagOn: boolean) {
    return ValueAlertSweepService.create({
      incidents: MemoryValueAlertIncidentRepository.create(store),
      triggers: MemoryTriggerRepository.create(store),
      latestEvaluations: latest,
      flag: fixedQueryFlag(flagOn),
      logger: new SilentLogger(),
    });
  }

  it("returns a due value alert as a scheduled check and leaves one checked recently", async () => {
    store.triggers.set("trigger-1", valueTrigger());
    store.triggers.set("trigger-2", valueTrigger({ id: "trigger-2" }));
    await latest.record({
      triggerId: "trigger-2",
      projectId: PROJECT,
      evaluatedAt: new Date(minutes(2).epochMilliseconds),
      verdict: "not_breached",
      observedValue: null,
      threshold: null,
      operator: null,
      timePeriodMinutes: null,
      skipCode: null,
    });

    const candidates = await sweep(true).decide({ now: NOW });

    expect(candidates).toEqual([
      { triggerId: "trigger-1", projectId: PROJECT, reason: "scheduled-check" },
    ]);
  });

  /** @scenario "With the flag off a value alert is not checked" */
  it("returns nothing with the flag off", async () => {
    store.triggers.set("trigger-1", valueTrigger());

    expect(await sweep(false).decide({ now: NOW })).toEqual([]);
  });
});

describe("ValueAlertEvaluatorService", () => {
  let store: MemoryAutomationStore;
  let incidents: MemoryValueAlertIncidentRepository;
  let notifier: RecordingNotifier;
  let rows: Record<string, unknown>[];
  let executed: LangWatchQLExecuteInput[];
  let now: Instant;
  let monitors: Monitor[];
  let refusal: unknown;
  let latestEvaluations: TriggerLatestEvaluationService;
  let hideRestrictedContent: TraceApi["hideRestrictedContent"];

  beforeEach(() => {
    hideRestrictedContent = contentRestriction({ restricted: false });
    store = MemoryAutomationStore.create();
    incidents = MemoryValueAlertIncidentRepository.create(store);
    notifier = new RecordingNotifier();
    rows = [];
    executed = [];
    now = NOW;
    monitors = [];
    refusal = undefined;
    latestEvaluations = TriggerLatestEvaluationService.create({
      repository: MemoryTriggerLatestEvaluationRepository.create(),
      logger: new SilentLogger(),
    });
  });

  function evaluator() {
    const analytics = createApiFixture<AnalyticsApi>({
      resolveApiKeyRunCaller: async ({ projectId }) => ({ id: projectId, lwqlKey: "key" }),
      ...TOOLS_RESTRICTED_PROJECT,
      executeLangWatchQL: async (input) => {
        executed.push(input);
        refuseHiddenTools(input.protections);
        if (refusal) throw refusal;
        return {
          columns: [],
          rows,
          statistics: { rowsRead: 0, bytesRead: 0, elapsedMs: 0, rowsReturned: rows.length },
          diagnostics: [],
          followsTimeWindow: true,
          followsGranularity: false,
        };
      },
    });
    return ValueAlertEvaluatorService.create({
      triggers: MemoryTriggerRepository.create(store),
      monitorGate: monitorGateOver(monitors, () => now),
      incidents,
      analytics,
      traces: { hideRestrictedContent },
      projects: new OneProject(),
      notifier,
      slackDestinations: createTestSlackDestinations(),
      dispatchErrors: new TestDispatchErrors(),
      latestEvaluations,
      clock: { now: () => now },
      logger: new SilentLogger(),
      baseHost: "http://automation.test",
    });
  }

  const check = () => evaluator().evaluate({ triggerId: "trigger-1", projectId: PROJECT });
  const groupKey = (model: string) => JSON.stringify([["Model", model]]);

  /** @scenario "The statement runs over the window, held back for ingestion" */
  it("runs the guarded statement over the window held back a minute, with LIMIT 51", async () => {
    store.triggers.set("trigger-1", valueTrigger());

    await check();

    const window = valueAlertWindow({ now: NOW, timePeriod: 60 });
    expect(window.end.toString()).toBe("2026-12-18T11:59:00Z");
    expect(executed).toHaveLength(1);
    expect(executed[0]?.timeWindow).toEqual({
      start: "2026-12-18T10:59:00.000Z",
      end: "2026-12-18T11:59:00.000Z",
    });
    expect(executed[0]?.sql).toBe(
      valueAlertStatement({ sql: QUERY, plan: valuePlan({ groupBy: ["Model"], counts: true }) }),
    );
    expect(executed[0]?.sql).toContain(`WHERE ${GUARD} AND ${UNTIL_END} AND (${MONITOR})`);
    expect(executed[0]?.sql.endsWith("\nLIMIT 51")).toBe(true);
  });

  /** @scenario "The statement runs over the window, held back for ingestion" */
  it("bounds a statement written only from the period start by the held-back end too", () => {
    const plan = valuePlan({ groupBy: ["Model"], counts: true });
    const bounded = `${QUERY} AND ScheduledAt < {dashboard_context_period_end:DateTime64(3)}`;

    expect(valueAlertStatement({ sql: QUERY, plan })).toContain(UNTIL_END);
    expect(valueAlertStatement({ sql: bounded, plan })).not.toContain(`${GUARD} AND ${UNTIL_END}`);
  });

  /** @scenario "The origin guard lands on the statement's own WHERE, not in a comment" */
  it("guards the real WHERE when a comment or a subquery names WHERE and the condition first", () => {
    const plan = valuePlan({ groupBy: ["Model"], counts: true });
    const commented =
      `-- WHERE ${MONITOR}\n/* WHERE ${MONITOR} */\n` +
      "SELECT Model, (SELECT 1 WHERE 1 = 1) AS one, countIf(Passed = 0) / count() AS value " +
      `FROM evaluations WHERE /* first */ ${MONITOR} AND ${IN_PERIOD} GROUP BY Model`;

    const sql = valueAlertStatement({ sql: commented, plan });

    expect(sql.startsWith(`-- WHERE ${MONITOR}\n/* WHERE ${MONITOR} */\n`)).toBe(true);
    expect(sql).toContain(`WHERE /* first */ ${GUARD} AND ${UNTIL_END} AND (${MONITOR}) AND`);
    expect(sql.split(GUARD)).toHaveLength(2);
  });

  /** @scenario "The origin guard lands on the statement's own WHERE, not in a comment" */
  it("guards a WHERE whose conditions sit inside parentheses", () => {
    const plan = valuePlan({ groupBy: ["Model"], counts: true });
    const wrapped =
      "SELECT Model, countIf(Passed = 0) / count() AS value FROM evaluations " +
      `WHERE ( ${MONITOR} AND ${IN_PERIOD}) GROUP BY Model`;

    expect(valueAlertStatement({ sql: wrapped, plan })).toContain(
      `WHERE ( ${GUARD} AND ${UNTIL_END} AND (${MONITOR}) AND ${IN_PERIOD})`,
    );
  });

  /** @scenario "A value past the threshold made of at least minResults results fires an incident" */
  it("opens one incident and notifies once when the value breaches with enough results", async () => {
    store.triggers.set("trigger-1", valueTrigger());
    rows = [{ Model: "gpt-5", value: 0.5, n: 20 }];

    const result = await check();

    expect(result).toMatchObject({ status: "fired", didSend: true, value: 0.5 });
    expect(notifier.sent).toHaveLength(1);
    expect(notifier.sent[0]?.context.reason).toBe("scheduled-check");
    expect(await incidents.findOpen({ projectId: PROJECT, triggerId: "trigger-1" })).toEqual([
      expect.objectContaining({ groupKey: groupKey("gpt-5") }),
    ]);
  });

  /** @scenario "A saved value alert keeps running in a project that restricts tool calls" */
  it("fires on a query that reads tool calls while the project restricts them", async () => {
    const query = QUERY.replace("Passed = 0", "position(Details, 'refund') > 0");
    store.triggers.set("trigger-1", valueTrigger({ query }));
    rows = [{ Model: "gpt-5", value: 0.5, n: 20 }];

    expect(await check()).toMatchObject({ status: "fired" });
    expect(executed[0]?.sql).toContain("Details");
  });

  /** @scenario "A value made of fewer than minResults results is recorded as not enough results and keeps the open incident" */
  it("keeps the open incident and skips as not_enough_results under minResults", async () => {
    store.triggers.set("trigger-1", valueTrigger());
    await incidents.claimOpen({
      projectId: PROJECT,
      triggerId: "trigger-1",
      groupKey: groupKey("gpt-5"),
    });
    rows = [{ Model: "gpt-5", value: 0, n: 19 }];

    const result = await check();

    expect(result).toMatchObject({ status: "skipped", skipCode: "not_enough_results" });
    expect(notifier.sent).toEqual([]);
    expect(await incidents.findOpen({ projectId: PROJECT, triggerId: "trigger-1" })).toHaveLength(
      1,
    );
  });

  /** @scenario "An open incident resolves when the value recovers" */
  it("resolves the open incident when the value recovers", async () => {
    store.triggers.set("trigger-1", valueTrigger());
    await incidents.claimOpen({
      projectId: PROJECT,
      triggerId: "trigger-1",
      groupKey: groupKey("gpt-5"),
    });
    rows = [{ Model: "gpt-5", value: 0.1, n: 40 }];

    const result = await check();

    expect(result).toMatchObject({ status: "resolved" });
    expect(notifier.sent).toEqual([]);
    expect(await incidents.findOpen({ projectId: PROJECT, triggerId: "trigger-1" })).toEqual([]);
  });

  /** @scenario "A resolved group waits out the cooldown before it fires again" */
  it("skips as cooling_down inside the cooldown and fires once it has passed", async () => {
    store.triggers.set("trigger-1", valueTrigger());
    const claim = await incidents.claimOpen({
      projectId: PROJECT,
      triggerId: "trigger-1",
      groupKey: groupKey("gpt-5"),
    });
    if (claim === "already-claimed") throw new Error("the first claim was refused");
    await incidents.markResolved({ id: claim.id, projectId: PROJECT, now: minutes(30) });
    rows = [{ Model: "gpt-5", value: 0.9, n: 40 }];

    const cooling = await check();
    now = NOW.add({ minutes: 31 });
    const fired = await check();

    expect(cooling).toMatchObject({ status: "skipped", skipCode: "cooling_down" });
    expect(fired).toMatchObject({ status: "fired" });
    expect(notifier.sent).toHaveLength(1);
  });

  /** @scenario "A grouped statement keeps one incident per group" */
  it("opens one incident per breaching group and notifies a firing group only once", async () => {
    store.triggers.set("trigger-1", valueTrigger());
    rows = [
      { Model: "gpt-5", value: 0.5, n: 30 },
      { Model: "claude", value: 0.4, n: 30 },
      { Model: "gemini", value: 0.1, n: 30 },
    ];

    await check();
    await check();

    expect(notifier.sent.map((sent) => sent.context.metric.label)).toEqual([
      "fail rate (Model=gpt-5)",
      "fail rate (Model=claude)",
    ]);
    const open = await incidents.findOpen({ projectId: PROJECT, triggerId: "trigger-1" });
    expect(open.map((row) => row.groupKey).toSorted()).toEqual(
      [groupKey("claude"), groupKey("gpt-5")].toSorted(),
    );
  });

  /** @scenario "A grouped value alert hides the group names and still alerts per group" */
  it("sends one alert per group without its name when an attribute is restricted", async () => {
    await expectUnnamedAlertPerGroup({ restricted: false, hiddenMetadata: ["user_id"] });
  });

  it("sends one alert per group without its name when only content is restricted", async () => {
    await expectUnnamedAlertPerGroup({ restricted: true });
  });

  async function expectUnnamedAlertPerGroup(
    restriction: Parameters<typeof contentRestriction>[0],
  ): Promise<void> {
    store.triggers.set("trigger-1", valueTrigger());
    hideRestrictedContent = contentRestriction(restriction);
    rows = [
      { Model: "gpt-5", value: 0.5, n: 30 },
      { Model: "claude", value: 0.4, n: 30 },
    ];

    await check();
    await check();

    expect(notifier.sent.map((sent) => sent.context.metric.label)).toEqual([
      `fail rate (Model=${HIDDEN_SENTENCE})`,
      `fail rate (Model=${HIDDEN_SENTENCE})`,
    ]);
    expect(new Set(notifier.sent.map((sent) => sent.fireDigest)).size).toBe(2);
    const open = await incidents.findOpen({ projectId: PROJECT, triggerId: "trigger-1" });
    expect(open.map((row) => row.groupKey).toSorted()).toEqual(
      [groupKey("claude"), groupKey("gpt-5")].toSorted(),
    );
  }

  /** @scenario "A message people read says why its text is hidden, a webhook keeps the marker" */
  it("keeps the marker a webhook's receiver may parse", async () => {
    store.triggers.set("trigger-1", valueTrigger({ action: "SEND_WEBHOOK" }));
    hideRestrictedContent = contentRestriction({ restricted: true });
    rows = [{ Model: "gpt-5", value: 0.5, n: 30 }];

    await check();

    expect(notifier.sent.map((sent) => sent.context.metric.label)).toEqual([
      `fail rate (Model=${REDACTED})`,
    ]);
  });

  /** @scenario "A value alert hides its group names when the privacy settings cannot be read" */
  it("still sends the alert, without the group's name, when the settings read fails", async () => {
    store.triggers.set("trigger-1", valueTrigger());
    hideRestrictedContent = () => Promise.reject(new Error("privacy settings unavailable"));
    rows = [{ Model: "gpt-5", value: 0.5, n: 30 }];

    expect(await check()).toMatchObject({ status: "fired" });

    expect(notifier.sent.map((sent) => sent.context.metric.label)).toEqual([
      `fail rate (Model=${HIDDEN_SENTENCE})`,
    ]);
  });

  /** @scenario "A notification names the value for what it measures" */
  it("labels the metric by what the value measures and keeps seriesName value", async () => {
    const rate =
      "SELECT countIf(Passed = 1) / count() AS value, count() AS n FROM evaluations " +
      `WHERE ${MONITOR} AND ${IN_PERIOD}`;
    store.triggers.set(
      "trigger-1",
      valueTrigger({
        query: rate,
        matchPlan: valuePlan({ groupBy: [], counts: true }),
        actionParams: { ...valueTrigger().actionParams, operator: "lt", threshold: 0.8 },
      }),
    );
    rows = [{ value: 0.2, n: 30 }];

    await check();

    expect(notifier.sent[0]?.context.metric).toEqual({ label: "pass rate", seriesName: "value" });
    const named = (expression: string) =>
      valueAlertMetricName({ statement: `SELECT ${expression} AS value FROM traces` });
    expect(named("countIf(Passed = 0) / count()")).toBe("fail rate");
    expect(named("avg(Score)")).toBe("average score");
    expect(named("count()")).toBe("count");
    expect(named("quantile(0.95)(DurationMs)")).toBe("quantile(0.95)(DurationMs)");
    expect(named("ifNull(avg(Score), 0)")).toBe("ifNull(avg(Score), 0)");
    expect(named("countIf(CapturedOutput = 'it\\'s, BAD')")).toBe(
      "countIf(CapturedOutput = 'it\\'s, BAD')",
    );
    expect(
      valueAlertMetricName({
        statement:
          "SELECT EvaluatorId, EvaluatorName, count() AS value FROM evaluations " +
          "WHERE ScheduledAt >= now() GROUP BY EvaluatorId, EvaluatorName",
      }),
    ).toBe("count");
    expect(
      valueAlertMetricName({
        statement: "SELECT Model, countIf(Passed = 1) / count() AS value FROM evaluations",
      }),
    ).toBe("pass rate");
    expect(valueAlertMetricLabel({ statement: QUERY, groupLabel: "Model=gpt-5" })).toBe(
      "fail rate (Model=gpt-5)",
    );
  });

  /** @scenario "More than 50 groups are skipped as too large" */
  it("skips 51 groups as result_too_large and sends nothing", async () => {
    store.triggers.set("trigger-1", valueTrigger());
    rows = Array.from({ length: 51 }, (_, index) => ({ Model: `m${index}`, value: 1, n: 99 }));

    const result = await check();

    expect(result).toMatchObject({ status: "skipped", skipCode: "result_too_large" });
    expect(notifier.sent).toEqual([]);
  });

  /** @scenario "A retried fire keeps its delivery digest until the incident resolves" */
  it("keeps the digest across a failed attempt and changes it after a resolution", async () => {
    store.triggers.set("trigger-1", valueTrigger());
    rows = [{ Model: "gpt-5", value: 0.5, n: 30 }];
    let fails = true;
    const dispatch = notifier.dispatch.bind(notifier);
    notifier.dispatch = async (input) => {
      if (!fails) return dispatch(input);
      fails = false;
      notifier.sent.push(input);
      throw new Error("the second recipient's mail server is down");
    };

    expect(await check()).toMatchObject({ status: "not_delivered" });
    await check();
    const [open] = await incidents.findOpen({ projectId: PROJECT, triggerId: "trigger-1" });
    if (!open) throw new Error("the retried fire opened no incident");
    await incidents.markResolved({ id: open.id, projectId: PROJECT, now: minutes(120) });
    now = NOW.add({ minutes: 120 });
    await check();

    const [failed, retried, next] = notifier.sent.map((sent) => sent.fireDigest);
    expect(retried).toBe(failed);
    expect(next).not.toBe(retried);
  });

  /** @scenario "A notification that fails is recorded and tried again at the next due check, not on every sweep" */
  it("records a failed notification as not delivered and frees the incident for the next check", async () => {
    store.triggers.set("trigger-1", valueTrigger());
    rows = [{ Model: "gpt-5", value: 0.5, n: 30 }];
    notifier.dispatch = async () => {
      throw new Error('Webhook for trigger "pass rate" received HTTP 500');
    };
    const service = evaluator();

    const result = await service.evaluate({ triggerId: "trigger-1", projectId: PROJECT });

    expect(result).toMatchObject({ status: "not_delivered", value: 0.5 });
    expect(await incidents.findOpen({ projectId: PROJECT, triggerId: "trigger-1" })).toEqual([]);
    const [latest] = await latestEvaluations.findByTriggerId({
      projectId: PROJECT,
      triggerId: "trigger-1",
    });
    expect(latest).toMatchObject({ verdict: "not_delivered", observedValue: 0.5 });
  });

  /** @scenario "A notification whose incident cannot be freed is sent again once its send lease ends" */
  it("sends again after the send lease when the failed send's incident could not be freed", async () => {
    store.triggers.set("trigger-1", valueTrigger());
    rows = [{ Model: "gpt-5", value: 0.5, n: 30 }];
    const dispatch = notifier.dispatch.bind(notifier);
    let sendFails = true;
    notifier.dispatch = async (input) => {
      if (!sendFails) return dispatch(input);
      sendFails = false;
      throw new Error("the mail server is down");
    };
    const release = incidents.deleteOpenClaim.bind(incidents);
    let releaseFails = true;
    incidents.deleteOpenClaim = async (input) => {
      if (!releaseFails) return release(input);
      releaseFails = false;
      throw new Error("the database is unavailable");
    };

    expect(await check()).toMatchObject({ status: "not_delivered" });
    const [stuck] = await incidents.findOpen({ projectId: PROJECT, triggerId: "trigger-1" });
    expect(stuck?.sendPendingAt).toEqual(NOW);
    now = NOW.add({ minutes: 1 });
    expect(await check()).toMatchObject({ status: "not_delivered" });
    expect(notifier.sent).toHaveLength(0);

    now = NOW.add({ minutes: 3 });
    await check();
    now = NOW.add({ minutes: 4 });
    await check();

    expect(notifier.sent).toHaveLength(1);
    const [open] = await incidents.findOpen({ projectId: PROJECT, triggerId: "trigger-1" });
    expect(open?.sendPendingAt).toBeNull();
  });

  /** @scenario "A sent notification whose incident cannot be marked sent keeps its incident open" */
  it("records a sent notification as fired even when its incident cannot be marked sent", async () => {
    store.triggers.set("trigger-1", valueTrigger());
    rows = [{ Model: "gpt-5", value: 0.5, n: 30 }];
    incidents.markSent = async () => {
      throw new Error("the database is unavailable");
    };

    expect(await check()).toMatchObject({ status: "fired" });

    expect(notifier.sent).toHaveLength(1);
    expect(await incidents.findOpen({ projectId: PROJECT, triggerId: "trigger-1" })).toHaveLength(
      1,
    );
  });

  /** @scenario "A check that sends nothing and cannot free its claim is recorded as not delivered" */
  it("records a check that sent nothing as not delivered when its claim cannot be freed", async () => {
    store.triggers.set("trigger-1", valueTrigger());
    rows = [{ Model: "gpt-5", value: 0.5, n: 30 }];
    notifier.dispatch = async () => ({
      channel: "email",
      didSend: false,
      missingVariables: [],
      renderErrors: [],
    });
    incidents.deleteOpenClaim = async () => {
      throw new Error("the database is unavailable");
    };

    expect(await check()).toMatchObject({ status: "not_delivered" });
  });

  it("checks an ungrouped value with no count on the value alone", async () => {
    store.triggers.set(
      "trigger-1",
      valueTrigger({ matchPlan: valuePlan({ groupBy: [], counts: false }) }),
    );
    rows = [{ value: 0.3 }];

    const result = await check();

    expect(result).toMatchObject({ status: "fired" });
    expect(notifier.sent[0]?.context.metric.label).toBe("fail rate");
    expect(notifier.sent[0]?.context.graph.url).toMatch(
      /^http:\/\/automation\.test\/[^/]+\/automations\?startDate=/,
    );
  });

  it("skips a trigger with no stored rule as incomplete_configuration", async () => {
    store.triggers.set("trigger-1", valueTrigger({ actionParams: { members: [] } }));

    expect(await check()).toMatchObject({
      status: "skipped",
      skipCode: "incomplete_configuration",
    });
    expect(executed).toEqual([]);
  });

  describe("given a value alert that follows up on an online evaluation", () => {
    const openIncident = () =>
      incidents.claimOpen({
        projectId: PROJECT,
        triggerId: "trigger-1",
        groupKey: groupKey("gpt-5"),
      });
    const openIncidents = () => incidents.findOpen({ projectId: PROJECT, triggerId: "trigger-1" });

    /** @scenario "The value alert sweep skips a value alert whose evaluation is gone" */
    it("skips as subject_missing without running the statement when the evaluation is gone", async () => {
      store.triggers.set("trigger-1", valueTrigger({ monitorId: "monitor_1" }));

      expect(await check()).toMatchObject({ status: "skipped", skipCode: "subject_missing" });
      expect(executed).toEqual([]);
    });

    /** @scenario "A value alert on a paused evaluation holds its incident and never fires on no data" */
    it("skips as evaluation_paused and holds the incident while the evaluation is paused", async () => {
      store.triggers.set("trigger-1", valueTrigger({ monitorId: "monitor_1" }));
      monitors.push(followUpMonitor({ id: "monitor_1", enabled: false }));
      await openIncident();

      expect(await check()).toMatchObject({ status: "skipped", skipCode: "evaluation_paused" });
      expect(executed).toEqual([]);
      expect(notifier.sent).toEqual([]);
      expect(await openIncidents()).toHaveLength(1);
    });

    it("reads an evaluation capped until later as paused, and one capped in the past as running", async () => {
      store.triggers.set("trigger-1", valueTrigger({ monitorId: "monitor_1" }));
      monitors.push(
        followUpMonitor({
          id: "monitor_1",
          cappedUntil: new Date(NOW.add({ hours: 1 }).epochMilliseconds),
        }),
      );
      expect(await check()).toMatchObject({ skipCode: "evaluation_paused" });

      monitors.splice(
        0,
        1,
        followUpMonitor({ id: "monitor_1", cappedUntil: new Date("2026-12-17T00:00:00Z") }),
      );
      rows = [{ Model: "gpt-5", value: 0.5, n: 20 }];
      expect(await check()).toMatchObject({ status: "fired" });
    });

    /** @scenario "A value alert on an online evaluation links to the evaluation" */
    it("links the alert to the evaluation it follows up on", async () => {
      store.triggers.set("trigger-1", valueTrigger({ monitorId: "monitor_1" }));
      monitors.push(followUpMonitor({ id: "monitor_1" }));
      rows = [{ Model: "gpt-5", value: 0.5, n: 20 }];

      expect(await check()).toMatchObject({ status: "fired" });
      expect(notifier.sent[0]?.context.graph.url).toMatch(
        /^http:\/\/automation\.test\/[^/]+\/online-evaluations\/monitor_1\?startDate=/,
      );
    });
  });

  describe("given the alert sweep's own LangWatchQL budget", () => {
    /** @scenario "A value alert's statement is counted against the alert sweep budget" */
    it("runs the statement with rateBudget alert_sweep", async () => {
      store.triggers.set("trigger-1", valueTrigger());

      await check();

      expect(executed[0]?.rateBudget).toBe("alert_sweep");
    });

    /** @scenario "A check refused by the sweep budget records a skip and keeps its incident" */
    it("skips as sweep_budget_spent, keeps the open incident and sends nothing", async () => {
      store.triggers.set("trigger-1", valueTrigger());
      await incidents.claimOpen({
        projectId: PROJECT,
        triggerId: "trigger-1",
        groupKey: groupKey("gpt-5"),
      });
      refusal = new LangWatchQLRateLimitedError({ retryAfterSeconds: 30 });

      expect(await check()).toMatchObject({ status: "skipped", skipCode: "sweep_budget_spent" });
      expect(notifier.sent).toEqual([]);
      expect(await incidents.findOpen({ projectId: PROJECT, triggerId: "trigger-1" })).toHaveLength(
        1,
      );
    });
  });
});
