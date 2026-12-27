/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-batch-level.feature
 * @see modules/evaluation/specs/online-evaluation-late-traces.feature
 * A batch window's counts read from the migrated `evaluation_runs` through the routed member and
 * its tenant guard: each trace once at its latest run, in one statement for the listed windows.
 */
import type { ClickHouseClient } from "@clickhouse/client";
import {
  CLICKHOUSE_COLUMNS_QUERY,
  ClickHouseQueryClient,
  type QueryDriver,
  TenantGuard,
} from "@langwatch/clickhouse-client";
import { generate } from "@langwatch/ksuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  deleteSeededTenantRows,
  startMigratedClickHouse,
} from "../../../__tests__/support/monitor-performance.fixtures.ts";
import { ClickHouseEvaluationSession } from "../clickhouse.evaluation-session.store.ts";
import { ClickHouseOnlineEvaluationResultsRepository } from "../online-evaluation-results.repository.ts";

const clickHouseUrl =
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL;

const HOUR_MS = 60 * 60 * 1000;
const suffix = generate("test").toString();
const tenantId = `test-batch-counts-${suffix}`;
const otherTenantId = `test-batch-counts-other-${suffix}`;
const MONITOR = `batch-${suffix}`;
const OTHER_MONITOR = `batch-other-${suffix}`;
/** Window ends in the future, so no retention TTL drops the seeded rows. */
const FIRST_END = Date.parse("2027-02-01T00:00:00.000Z");
const SECOND_END = Date.parse("2027-02-02T00:00:00.000Z");
const THIRD_END = Date.parse("2027-02-04T00:00:00.000Z");
const FOURTH_END = Date.parse("2027-02-05T00:00:00.000Z");
const FIFTH_END = Date.parse("2027-02-06T00:00:00.000Z");
const EMPTY_END = Date.parse("2027-02-03T00:00:00.000Z");

type Seed = {
  tenant?: string;
  evaluatorId?: string;
  traceId: string;
  conversationId?: string;
  periodEndMs: number;
  status: "processed" | "skipped" | "error";
  reason?: string | null;
  evaluationId?: string;
  /** How long after its window ended the run was written. */
  afterMs?: number;
  passed?: boolean;
  score?: number;
};

function row(seed: Seed) {
  const at = new Date(seed.periodEndMs + (seed.afterMs ?? 60_000));
  return {
    ProjectionId: `projection-${generate("test").toString()}`,
    TenantId: seed.tenant ?? tenantId,
    EvaluationId: seed.evaluationId ?? `eval-${generate("test").toString()}`,
    Version: "1",
    EvaluatorId: seed.evaluatorId ?? MONITOR,
    EvaluatorType: "langevals/test",
    TraceId: seed.traceId,
    ConversationId: seed.conversationId ?? null,
    Status: seed.status,
    IsGuardrail: 0,
    ScheduledAt: at,
    UpdatedAt: at,
    LastProcessedEventId: `event-${generate("test").toString()}`,
    Origin: "online",
    Reason: seed.reason ?? null,
    Passed: seed.passed === undefined ? null : Number(seed.passed),
    Score: seed.score ?? null,
    BatchPeriodEnd: new Date(seed.periodEndMs),
  };
}

const SEEDS: Seed[] = [
  // First window: a trace failed, then sent again under a new evaluation id and judged.
  { traceId: "trace-a", periodEndMs: FIRST_END, status: "error", evaluationId: `first-${suffix}` },
  {
    traceId: "trace-a",
    periodEndMs: FIRST_END,
    status: "processed",
    afterMs: HOUR_MS,
    passed: true,
    score: 0.75,
  },
  { traceId: "trace-b", periodEndMs: FIRST_END, status: "skipped" },
  { traceId: "trace-c", periodEndMs: FIRST_END, status: "error" },
  // Second window: capped by the daily cap.
  { traceId: "trace-d", periodEndMs: SECOND_END, status: "processed", passed: false, score: 0.25 },
  { traceId: "trace-h", periodEndMs: SECOND_END, status: "processed", passed: true },
  {
    traceId: "trace-e",
    periodEndMs: SECOND_END,
    status: "skipped",
    reason: "daily_cap_reached",
  },
  // Never counted: another evaluation's run and another project's run in the same window.
  { traceId: "trace-f", periodEndMs: FIRST_END, status: "processed", evaluatorId: OTHER_MONITOR },
  { traceId: "trace-g", periodEndMs: FIRST_END, status: "processed", tenant: otherTenantId },
];

let clickHouse: ClickHouseClient;
let statements = 0;

/** The routed member over the migrated server; `hideWindow` answers a list without the column. */
function repositoryOver({ hideWindow = false }: { hideWindow?: boolean } = {}) {
  const driver: QueryDriver = {
    async execute<Row>(request: Parameters<QueryDriver["execute"]>[0]) {
      const isColumnList = request.sql === CLICKHOUSE_COLUMNS_QUERY;
      if (!isColumnList) statements++;
      const result = await clickHouse.query({
        query: request.sql,
        format: "JSONEachRow",
        ...(request.params === undefined ? {} : { query_params: request.params }),
        ...(request.settings === undefined ? {} : { clickhouse_settings: request.settings }),
      });
      const rows = await result.json<Row>();
      if (!isColumnList || !hideWindow) return { rows };
      return {
        rows: rows.filter((column) => (column as { name?: unknown }).name !== "BatchPeriodEnd"),
      };
    },
    async insert() {
      throw new Error("the counts read never writes");
    },
    async command() {
      throw new Error("the counts read never runs a command");
    },
  };
  const client = new ClickHouseQueryClient({ tenantGuard: new TenantGuard(), driver });
  return ClickHouseOnlineEvaluationResultsRepository.create({
    resolveClient: async (tenant) => new ClickHouseEvaluationSession(client, tenant),
    resolveQueryClient: async () => client,
  });
}

describe.skipIf(!clickHouseUrl)("batch window counts on ClickHouse", () => {
  beforeAll(async () => {
    clickHouse = await startMigratedClickHouse();
    await clickHouse.insert({
      table: "evaluation_runs",
      values: SEEDS.map(row),
      format: "JSONEachRow",
    });
  }, 180_000);

  afterAll(async () => {
    if (!clickHouse) return;
    await deleteSeededTenantRows({ client: clickHouse, tenantId });
    await deleteSeededTenantRows({ client: clickHouse, tenantId: otherTenantId });
  });

  /** @scenario "A window's counts are read from evaluation_runs in one statement" */
  it("counts each trace once at its latest run, a cap skip as capped, in one statement", async () => {
    statements = 0;

    const counts = await repositoryOver().findBatchCounts({
      tenantId,
      monitorId: MONITOR,
      periodEndsMs: [SECOND_END, EMPTY_END, FIRST_END],
    });

    expect(counts).toEqual([
      expect.objectContaining({ judged: 2, capped: 1, skipped: 0, failed: 0 }),
      null,
      expect.objectContaining({ judged: 1, capped: 0, skipped: 1, failed: 1 }),
    ]);
    expect(statements).toBe(1);
  });

  /** @scenario "A window's verdicts are read from evaluation_runs with its counts" */
  it("reads the passes among judged items with a verdict, and their scores", async () => {
    const counts = await repositoryOver().findBatchCounts({
      tenantId,
      monitorId: MONITOR,
      periodEndsMs: [SECOND_END, FIRST_END],
    });

    expect(counts).toEqual([
      expect.objectContaining({ passed: 1, withVerdict: 2, scored: 1, scoreSum: 0.25 }),
      expect.objectContaining({ passed: 1, withVerdict: 1, scored: 1, scoreSum: 0.75 }),
    ]);
  });

  it("reads no counts while the tenant's target lacks the window column", async () => {
    const counts = await repositoryOver({ hideWindow: true }).findBatchCounts({
      tenantId,
      monitorId: MONITOR,
      periodEndsMs: [FIRST_END],
    });

    expect(counts).toEqual([null]);
  });

  /** @scenario "A conversation judged again in its window counts once, at its latest result" */
  it("counts a conversation once at its latest result, and names the ones it judged", async () => {
    const run = { periodEndMs: FOURTH_END, status: "processed", conversationId: "a" } as const;
    await clickHouse.insert({
      table: "evaluation_runs",
      values: [
        row({ ...run, traceId: "turn-1", passed: false, score: 0.1 }),
        row({ ...run, traceId: "turn-2", passed: true, score: 0.9, afterMs: HOUR_MS }),
      ],
      format: "JSONEachRow",
    });
    const window = { tenantId, monitorId: MONITOR };
    const countsOf = async (byConversation: boolean) =>
      (
        await repositoryOver().findBatchCounts({
          ...window,
          periodEndsMs: [FOURTH_END],
          conversationEndsMs: byConversation ? [FOURTH_END] : [],
        })
      )[0];

    expect(await countsOf(true)).toMatchObject({ judged: 1, passed: 1, scoreSum: 0.9 });
    expect(await countsOf(false)).toMatchObject({ judged: 2, passed: 1, scoreSum: 1 });
    expect(
      await repositoryOver().findBatchConversationIds({
        ...window,
        periodEndMs: FOURTH_END,
        conversationIds: ["a", "b"],
      }),
    ).toEqual(["a"]);
  });

  /** @scenario "The late items a spent cap refused are read from evaluation_runs" */
  /** @scenario "A late trace the monthly maximum of PII checks refused is not sent again" */
  it("names the listed items whose latest run a spent cap refused, by their trace", async () => {
    const run = { periodEndMs: FIFTH_END, status: "skipped", reason: "daily_cap_reached" } as const;
    const judged = { periodEndMs: FIFTH_END, status: "processed", afterMs: HOUR_MS } as const;
    await clickHouse.insert({
      table: "evaluation_runs",
      values: [
        row({ ...run, traceId: "refused" }),
        row({ ...run, traceId: "over-budget", reason: "budget_exceeded" }),
        row({ ...run, traceId: "judged-after" }),
        row({ ...judged, traceId: "judged-after" }),
        row({ ...run, traceId: "left-out", reason: "no_input" }),
        row({ ...run, traceId: "over-pii-maximum", reason: "pii_monthly_maximum_reached" }),
        row({ ...run, traceId: "refused-turn", conversationId: "a", afterMs: 2 * HOUR_MS }),
        row({ ...judged, traceId: "judged-turn", conversationId: "a" }),
        row({ ...run, traceId: "not-listed" }),
      ],
      format: "JSONEachRow",
    });
    const cappedOf = async (byConversation: boolean, items: string[]) =>
      (
        await repositoryOver().findBatchCappedTraceIds({
          tenantId,
          monitorId: MONITOR,
          periodEndMs: FIFTH_END,
          byConversation,
          items,
        })
      ).toSorted();
    const traces = ["refused", "over-budget", "judged-after", "left-out", "over-pii-maximum"].map(
      (id) => `trace:${id}`,
    );

    expect(await cappedOf(false, traces)).toEqual(["over-budget", "refused"]);
    expect(await cappedOf(true, ["conversation:a", "trace:refused"])).toEqual([
      "refused",
      "refused-turn",
    ]);
    expect(await cappedOf(false, ["conversation:a", "trace:judged-turn"])).toEqual([]);
    expect(await cappedOf(false, [])).toEqual([]);
  });

  /** @scenario "The traces a window already has results for are read from evaluation_runs" */
  it("returns the listed traces with a run in the window, on its day or the day it was judged", async () => {
    await clickHouse.insert({
      table: "evaluation_runs",
      values: [
        row({
          traceId: "trace-on-its-day",
          periodEndMs: THIRD_END,
          status: "processed",
          afterMs: -1,
        }),
        row({ traceId: "trace-judged-later", periodEndMs: THIRD_END, status: "skipped" }),
      ],
      format: "JSONEachRow",
    });
    const window = { tenantId, monitorId: MONITOR, periodEndMs: THIRD_END };
    const traceIds = ["trace-judged-later", "trace-on-its-day", "trace-a", "trace-unknown"];

    const judged = await repositoryOver().findBatchTraceIds({ ...window, traceIds });

    expect(judged.toSorted()).toEqual(["trace-judged-later", "trace-on-its-day"]);
    expect(await repositoryOver().findBatchTraceIds({ ...window, traceIds: [] })).toEqual([]);
    const [counts] = await repositoryOver().findBatchCounts({
      tenantId,
      monitorId: MONITOR,
      periodEndsMs: [THIRD_END],
    });
    expect(counts).toMatchObject({ judged: 1, skipped: 1 });
  });
});
