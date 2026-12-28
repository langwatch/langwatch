/**
 * `evaluator:X AND evaluatorVerdict:fail`, executed against `evaluation_runs`:
 * the failing verdict sits on another evaluator, the only shape that tells
 * "X failed" from "X ran and something failed".
 * @see https://github.com/langwatch/tasks/issues/918
 * @see specs/traces-v2/search.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { checkTenantScope, tenantScope } from "@langwatch/clickhouse-client";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { expandStatementForProject } from "../../../__tests__/support/authorization-proofs.fixture.ts";
import { traceQueryTranslation } from "../../../services/__tests__/fixtures/trace-query-services.fixtures.ts";
import {
  startMigratedTraceClickHouse,
  testClickHouseConfigured,
} from "./support/clickhouse-endpoint.support.ts";

const clickHouseConfigured = testClickHouseConfigured();

const tenantId = `test-eval-scope-${nanoid()}`;
/** Holds evaluations stored in more than one version, kept apart from the rest. */
const versionsTenantId = `test-eval-scope-versions-${nanoid()}`;
const now = Date.now();
const WINDOW = { from: now - 60_000, to: now + 60_000 };

/** X passed, Y failed with a low score and a label. */
const X_PASSED_Y_FAILED = `trace-x-passed-y-failed-${nanoid()}`;
/** X failed with a low score. */
const X_FAILED = `trace-x-failed-${nanoid()}`;
/** X failed, Y passed. */
const X_FAILED_Y_PASSED = `trace-x-failed-y-passed-${nanoid()}`;
/** X was scheduled, then failed; the scheduled version is not merged away. */
const X_SCHEDULED_THEN_FAILED = `trace-x-scheduled-then-failed-${nanoid()}`;
/** X ran twice: one run passed, the other failed. */
const X_RAN_TWICE = `trace-x-ran-twice-${nanoid()}`;
/** Holds two topic clustering evaluations, the project's default and a second one. */
const topicsTenantId = `test-eval-scope-topics-${nanoid()}`;
const DEFAULT_TOPICS = "monitor_default_topics";
const SUPPORT_TOPICS = "monitor_support_topics";
/** The second topic evaluation names Billing and refunds, the default names Account access. */
const SUPPORT_BILLING = `trace-support-billing-${nanoid()}`;
/** The default topic evaluation names Billing and refunds, the second names Account access. */
const DEFAULT_BILLING = `trace-default-billing-${nanoid()}`;
/** Holds one evaluator's topic runs a week apart, for the run-time bound. */
const runTimeTenantId = `test-eval-scope-run-time-${nanoid()}`;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
/** Labelled "Billing" by the run a week ago. */
const BILLING_LAST_WEEK = `trace-billing-last-week-${nanoid()}`;
/** Labelled "Billing" by this week's run. */
const BILLING_THIS_WEEK = `trace-billing-this-week-${nanoid()}`;

function traceRow(traceId: string, tenant = tenantId) {
  return {
    ProjectionId: `proj-${nanoid()}`,
    TenantId: tenant,
    TraceId: traceId,
    Version: "v1",
    Attributes: {},
    OccurredAt: new Date(now),
    CreatedAt: new Date(now),
    UpdatedAt: new Date(now),
    LastEventOccurredAt: new Date(now),
    ComputedIOSchemaVersion: "v1",
    ComputedInput: null,
    ComputedOutput: null,
    TotalDurationMs: 100,
    SpanCount: 1,
    ContainsErrorStatus: false,
    ContainsOKStatus: true,
    Models: [],
    TraceName: "evaluated",
  };
}

function evaluationRow({
  traceId,
  evaluatorId,
  passed,
  score,
  label = null,
  evaluatorType = "custom/test",
  tenant = tenantId,
  evaluationId = `eval-${nanoid()}`,
  status = "processed",
  updatedAt = new Date(now),
  scheduledAt = new Date(now),
}: {
  traceId: string;
  evaluatorId: string;
  passed: 0 | 1 | null;
  score: number | null;
  label?: string | null;
  evaluatorType?: string;
  tenant?: string;
  evaluationId?: string;
  status?: string;
  updatedAt?: Date;
  scheduledAt?: Date;
}) {
  return {
    ProjectionId: `proj-${nanoid()}`,
    TenantId: tenant,
    EvaluationId: evaluationId,
    Version: "v1",
    EvaluatorId: evaluatorId,
    EvaluatorType: evaluatorType,
    EvaluatorName: evaluatorId,
    TraceId: traceId,
    IsGuardrail: 0,
    Status: status,
    Score: score,
    Passed: passed,
    Label: label,
    Details: null,
    Error: null,
    ErrorDetails: null,
    LastProcessedEventId: `evt-${nanoid()}`,
    ScheduledAt: scheduledAt,
    CreatedAt: new Date(now),
    UpdatedAt: updatedAt,
    LastEventOccurredAt: new Date(now),
  };
}

let ch: ClickHouseClient;

/** The statement a compiled filter runs as, expanded for one project. */
function statementFor(filter: string, tenant: string, timeRange = WINDOW) {
  const compiled = traceQueryTranslation.translateFilter({
    queryText: filter,
    timeRange,
  });
  if (!compiled) throw new Error(`compiled to nothing: ${filter}`);
  return expandStatementForProject({
    query: `SELECT DISTINCT TraceId FROM trace_summaries ts WHERE ${tenantScope("OccurredAt")} AND ${compiled.sql}`,
    queryParams: compiled.params,
    projectId: tenant,
  });
}

/** The trace ids a compiled filter selects, sorted. */
async function matching(filter: string, tenant = tenantId, timeRange = WINDOW): Promise<string[]> {
  const statement = statementFor(filter, tenant, timeRange);
  const result = await ch.query({
    query: statement.query,
    query_params: statement.queryParams,
    format: "JSONEachRow",
  });
  const rows = await result.json<{ TraceId: string }>();
  return rows.map((row) => row.TraceId).toSorted();
}

beforeAll(async () => {
  if (!clickHouseConfigured) return;
  ch = await startMigratedTraceClickHouse();
  const settings = { async_insert: 0, wait_for_async_insert: 0 } as const;

  await ch.insert({
    table: "trace_summaries",
    values: [X_PASSED_Y_FAILED, X_FAILED, X_FAILED_Y_PASSED].map((traceId) => traceRow(traceId)),
    format: "JSONEachRow",
    clickhouse_settings: settings,
  });
  await ch.insert({
    table: "evaluation_runs",
    values: [
      evaluationRow({
        traceId: X_PASSED_Y_FAILED,
        evaluatorId: "X",
        passed: 1,
        score: 0.9,
      }),
      evaluationRow({
        traceId: X_PASSED_Y_FAILED,
        evaluatorId: "Y",
        passed: 0,
        score: 0.1,
        label: "toxic",
      }),
      evaluationRow({
        traceId: X_FAILED,
        evaluatorId: "X",
        passed: 0,
        score: 0.1,
      }),
      evaluationRow({
        traceId: X_FAILED_Y_PASSED,
        evaluatorId: "X",
        passed: 0,
        score: 0.2,
      }),
      evaluationRow({
        traceId: X_FAILED_Y_PASSED,
        evaluatorId: "Y",
        passed: 1,
        score: 0.9,
      }),
    ],
    format: "JSONEachRow",
    clickhouse_settings: settings,
  });

  const xScheduled = `eval-${nanoid()}`;
  await ch.insert({
    table: "trace_summaries",
    values: [X_SCHEDULED_THEN_FAILED, X_RAN_TWICE].map((traceId) =>
      traceRow(traceId, versionsTenantId),
    ),
    format: "JSONEachRow",
    clickhouse_settings: settings,
  });
  await ch.insert({
    table: "evaluation_runs",
    values: [
      evaluationRow({
        tenant: versionsTenantId,
        traceId: X_SCHEDULED_THEN_FAILED,
        evaluatorId: "X",
        evaluationId: xScheduled,
        status: "scheduled",
        passed: null,
        score: null,
        updatedAt: new Date(now - 1_000),
      }),
      evaluationRow({
        tenant: versionsTenantId,
        traceId: X_SCHEDULED_THEN_FAILED,
        evaluatorId: "X",
        evaluationId: xScheduled,
        passed: 0,
        score: 0.1,
      }),
      evaluationRow({
        tenant: versionsTenantId,
        traceId: X_RAN_TWICE,
        evaluatorId: "X",
        passed: 1,
        score: 0.9,
      }),
      evaluationRow({
        tenant: versionsTenantId,
        traceId: X_RAN_TWICE,
        evaluatorId: "X",
        passed: 0,
        score: 0.1,
      }),
    ],
    format: "JSONEachRow",
    clickhouse_settings: settings,
  });

  await ch.insert({
    table: "trace_summaries",
    values: [SUPPORT_BILLING, DEFAULT_BILLING].map((traceId) => traceRow(traceId, topicsTenantId)),
    format: "JSONEachRow",
    clickhouse_settings: settings,
  });
  const topic = (traceId: string, evaluatorId: string, label: string) =>
    evaluationRow({
      tenant: topicsTenantId,
      traceId,
      evaluatorId,
      evaluatorType: "langwatch/topic_clustering",
      passed: null,
      score: null,
      label,
    });
  await ch.insert({
    table: "evaluation_runs",
    values: [
      topic(SUPPORT_BILLING, SUPPORT_TOPICS, "Billing and refunds"),
      topic(SUPPORT_BILLING, DEFAULT_TOPICS, "Account access"),
      topic(DEFAULT_BILLING, SUPPORT_TOPICS, "Account access"),
      topic(DEFAULT_BILLING, DEFAULT_TOPICS, "Billing and refunds"),
    ],
    format: "JSONEachRow",
    clickhouse_settings: settings,
  });

  await ch.insert({
    table: "trace_summaries",
    values: [BILLING_LAST_WEEK, BILLING_THIS_WEEK].map((traceId) =>
      traceRow(traceId, runTimeTenantId),
    ),
    format: "JSONEachRow",
    clickhouse_settings: settings,
  });
  const billing = (traceId: string, scheduledAt: Date) =>
    evaluationRow({
      tenant: runTimeTenantId,
      traceId,
      evaluatorId: SUPPORT_TOPICS,
      evaluatorType: "langwatch/topic_clustering",
      passed: null,
      score: null,
      label: "Billing",
      scheduledAt,
    });
  await ch.insert({
    table: "evaluation_runs",
    values: [
      billing(BILLING_LAST_WEEK, new Date(now - WEEK_MS)),
      billing(BILLING_THIS_WEEK, new Date(now)),
    ],
    format: "JSONEachRow",
    clickhouse_settings: settings,
  });
}, 120_000);

afterAll(async () => {
  if (ch) await ch.close();
});

describe.skipIf(!clickHouseConfigured)(
  "a trace filter pairing an evaluator with its result",
  () => {
    describe("when the result belongs to another evaluator on the trace", () => {
      it.each([
        ["evaluator:X AND evaluatorVerdict:fail"],
        ["(evaluator:X AND evaluatorVerdict:fail)"],
        ["evaluator:X AND evaluatorScore:<0.5"],
      ])("leaves it out for %s", async (filter) => {
        expect(await matching(filter)).toEqual([X_FAILED, X_FAILED_Y_PASSED].toSorted());
      });

      it("leaves it out for a label only the other evaluator emitted", async () => {
        expect(await matching("evaluator:X AND evaluatorLabel:toxic")).toEqual([]);
      });
    });

    describe("when the result is excluded", () => {
      it("judges the named evaluator's verdict, not the trace's", async () => {
        expect(await matching("evaluator:X AND NOT evaluatorVerdict:pass")).toEqual(
          [X_FAILED, X_FAILED_Y_PASSED].toSorted(),
        );
      });
    });

    describe("when an evaluation is stored in an older version too", () => {
      it("judges it by its latest version only", async () => {
        expect(
          await matching("evaluator:X AND evaluatorStatus:scheduled", versionsTenantId),
        ).toEqual([]);
        expect(
          await matching("evaluator:X AND NOT evaluatorVerdict:fail", versionsTenantId),
        ).toEqual([]);
      });
    });

    describe("when the evaluator ran more than once", () => {
      it("matches a kept result held by any run", async () => {
        expect(await matching("evaluator:X AND evaluatorVerdict:pass", versionsTenantId)).toEqual([
          X_RAN_TWICE,
        ]);
      });

      it("matches a run holding either of two picked verdicts", async () => {
        expect(
          await matching(
            "(evaluator:X AND evaluatorVerdict:pass AND evaluatorVerdict:fail)",
            versionsTenantId,
          ),
        ).toEqual([X_RAN_TWICE, X_SCHEDULED_THEN_FAILED].toSorted());
      });

      it("needs one run to hold a verdict and a score together", async () => {
        expect(
          await matching(
            "(evaluator:X AND evaluatorVerdict:fail AND evaluatorScore:[0.5 TO 1])",
            versionsTenantId,
          ),
        ).toEqual([]);
        expect(
          await matching(
            "(evaluator:X AND evaluatorVerdict:fail AND evaluatorScore:[0 TO 0.5])",
            versionsTenantId,
          ),
        ).toEqual([X_RAN_TWICE, X_SCHEDULED_THEN_FAILED].toSorted());
      });

      it("drops the trace when any run holds an excluded result", async () => {
        expect(
          await matching("evaluator:X AND NOT evaluatorVerdict:fail", versionsTenantId),
        ).not.toContain(X_RAN_TWICE);
      });
    });

    describe("when a NOT covers the evaluator and its result", () => {
      /** @scenario "NOT over an evaluator group keeps the evaluator's own results together" */
      it.each([
        ["NOT (evaluator:X AND evaluatorVerdict:fail)", tenantId, [X_PASSED_Y_FAILED]],
        ["NOT (evaluator:X AND NOT evaluatorVerdict:pass)", tenantId, [X_PASSED_Y_FAILED]],
        [
          "NOT (evaluator:X AND NOT evaluatorVerdict:fail)",
          versionsTenantId,
          [X_RAN_TWICE, X_SCHEDULED_THEN_FAILED].toSorted(),
        ],
      ])("keeps exactly the traces the group leaves out for %s", async (filter, tenant, kept) => {
        const statement = statementFor(filter, tenant);
        expect(
          checkTenantScope({
            sql: statement.query,
            params: statement.queryParams,
            tenantId: tenant,
            tenantIds: [tenant],
          }),
        ).toBeNull();
        expect(await matching(filter, tenant)).toEqual(kept);
      });
    });

    describe("when another topic evaluation names the same topic on other traces", () => {
      /** @scenario "A topic evaluation's topic is a filter value" */
      it("matches only the traces the named topic evaluation put under it", async () => {
        expect(
          await matching(
            `evaluator:${SUPPORT_TOPICS} AND evaluatorLabel:"Billing and refunds"`,
            topicsTenantId,
          ),
        ).toEqual([SUPPORT_BILLING]);
      });
    });

    describe("when the evaluator's runs are bounded by when they ran", () => {
      /** @scenario "A run-time bound leaves out traces an earlier run labelled" */
      it("leaves out a trace only an earlier run labelled, though the trace time covers it", async () => {
        const bothWeeks = { from: now - 2 * WEEK_MS, to: now + 60_000 };
        const label = `evaluator:${SUPPORT_TOPICS} AND evaluatorLabel:Billing`;
        expect(await matching(label, runTimeTenantId, bothWeeks)).toEqual(
          [BILLING_LAST_WEEK, BILLING_THIS_WEEK].toSorted(),
        );
        const thisWeek = `${label} AND evaluatorRunAt:>=${now - WEEK_MS / 2} AND evaluatorRunAt:<${now + 60_000}`;
        expect(await matching(thisWeek, runTimeTenantId, bothWeeks)).toEqual([BILLING_THIS_WEEK]);
      });
    });

    describe("when no evaluator is named", () => {
      it("matches a result from any evaluator", async () => {
        expect(await matching("evaluatorVerdict:fail")).toEqual(
          [X_PASSED_Y_FAILED, X_FAILED, X_FAILED_Y_PASSED].toSorted(),
        );
      });
    });
  },
);
