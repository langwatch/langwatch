/**
 * @vitest-environment node
 * coding_session_events read through its unjoined twin: the same answers as the view, without
 * reading the declarations. Own suite database, so dropping the twin touches no other suite.
 * @see modules/analytics/specs/lwql-unused-join.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  ADMIT_EVERY_PLACEMENT,
  TEST_ACCESS_REFUSALS,
  TEST_RUN_TELEMETRY,
} from "../../app/__tests__/analytics.fixture.ts";
import { LangWatchQLViewProvisioningService } from "../../features/provisioning/services/langwatch-ql-view-provisioning.service.ts";
import { SHIPPED_LWQL_DEDUP } from "../../features/provisioning/services/langwatch-ql-view-statements.service.ts";
import { ClickHouseLangWatchQLExecutorRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-executor.repository.ts";
import {
  LangWatchQLExecutorRepository,
  type LangWatchQLExecutionRequest,
  type LangWatchQLExecutionResult,
} from "../../repositories/langwatch-ql-executor.repository.ts";
import {
  skipUnusedLangWatchQLJoins,
  unjoinedViewName,
} from "../../rules/lwql-unused-join.rules.ts";
import { LWQL_VIEW_CATALOG } from "../../rules/lwql-view-catalog.rules.ts";
import { EVERY_CATALOGUE_PERMISSION } from "../../services/__tests__/lwql-catalogue-access.fixture.ts";
import { LangWatchQLService } from "../../services/langwatch-ql.service.ts";
import {
  expectOnlyTenantA,
  type LangWatchQLClickHouseHarness,
  measureQuery,
  recordSeedControl,
  selectRows,
  startLangWatchQLClickHouse,
} from "./lwql-clickhouse-harness.ts";
import { validateLangWatchQL } from "./lwql-validate.ts";

const viewProvisioning = LangWatchQLViewProvisioningService.create();
const VIEW = "coding_session_events";
const TWIN = unjoinedViewName(VIEW);
const VIEWS = LWQL_VIEW_CATALOG.filter((view) => view.name === VIEW);
const SOURCE = "coding_agent_session_events";

const NOW = Date.now();
const T0 = NOW - 10 * 60_000;
const at = (time: number) => new Date(time).toISOString().slice(0, 23).replace("T", " ");

/** Declarations only, weeks before the window and so in a partition of their own. */
const HISTORY_DECLARATIONS = 40_000;
const HISTORY_AT = NOW - 21 * 86_400_000;

type SeedEvent = {
  session: string;
  record: string;
  at: number;
  kind: string;
  cost?: number;
  attributes?: Record<string, string>;
};

/** One session with several declarations, one with none, and one with two at the same instant. */
const EVENTS: SeedEvent[] = [
  { session: "several", record: "prompt-a", at: T0, kind: "user_prompt" },
  { session: "several", record: "call-a", at: T0 + 300, kind: "model_call", cost: 1.5 },
  { session: "several", record: "call-b", at: T0 + 61_000, kind: "model_call", cost: 0.5 },
  { session: "several", record: "call-c", at: T0 + 121_000, kind: "model_call", cost: 0.25 },
  { session: "none", record: "prompt-d", at: T0, kind: "user_prompt" },
  { session: "none", record: "call-d", at: T0 + 300, kind: "model_call", cost: 2 },
  { session: "twice", record: "call-e", at: T0, kind: "model_call", cost: 4 },
  { session: "twice", record: "call-f", at: T0 + 5_000, kind: "model_call", cost: 8 },
];
const declareAttributes = (
  session: string,
  record: string,
  offset: number,
  agent: string,
): SeedEvent => ({
  session,
  record,
  at: T0 + offset,
  kind: "prompt_attributes_declared",
  attributes: { "agent.name": agent },
});
const DECLARATIONS: SeedEvent[] = [
  declareAttributes("several", "declare-a", 800, "one"),
  declareAttributes("several", "declare-b", 60_800, "two"),
  declareAttributes("several", "declare-c", 120_800, "three"),
  declareAttributes("twice", "declare-e", 1_000, "one"),
  declareAttributes("twice", "declare-f", 1_000, "two"),
];

const PERIOD =
  "WHERE TimeUnixMs >= {dashboard_context_period_start:DateTime} " +
  "AND TimeUnixMs < {dashboard_context_period_end:DateTime}";
const RECENT = `TimeUnixMs >= toDateTime64('${at(T0 - 60_000)}', 3)`;

/** Statements that read no `Attributes`, each in a shape the rewrite has to keep the rows of. */
const statements = (view: string): [string, string][] => [
  [
    "every row of the recent sessions",
    `SELECT SessionId, RecordId, EventKind, CostUsd FROM ${view} WHERE ${RECENT} ` +
      `ORDER BY SessionId, TimeUnixMs, RecordId`,
  ],
  [
    "totals by session and kind",
    `SELECT SessionId, EventKind, count() AS n, sum(CostUsd) AS cost FROM ${view} AS e ` +
      `WHERE e.${RECENT} GROUP BY SessionId, EventKind ORDER BY SessionId, EventKind`,
  ],
  ["the whole history's count", `SELECT count(*) AS n FROM ${view}`],
  [
    "a WITH joined back to the view",
    `WITH costly AS (SELECT DISTINCT SessionId FROM ${view} WHERE CostUsd > 1) ` +
      `SELECT e.SessionId, count() AS n FROM ${view} AS e ` +
      `INNER JOIN costly AS c ON c.SessionId = e.SessionId ` +
      `GROUP BY e.SessionId ORDER BY e.SessionId`,
  ],
  [
    "a running total over a window",
    `SELECT RecordId, sum(CostUsd) OVER (PARTITION BY SessionId ORDER BY TimeUnixMs, RecordId) AS cost ` +
      `FROM ${view} WHERE ${RECENT} ORDER BY SessionId, TimeUnixMs, RecordId`,
  ],
];

/** The shipped executor, keeping each statement it was handed. */
class RecordingExecutor extends LangWatchQLExecutorRepository {
  readonly sent: string[] = [];

  constructor(private readonly executor: LangWatchQLExecutorRepository) {
    super();
  }

  execute(request: LangWatchQLExecutionRequest): Promise<LangWatchQLExecutionResult> {
    this.sent.push(request.sql);
    return this.executor.execute(request);
  }
}

describe("given coding_session_events provisioned with its unjoined twin", () => {
  let harness: LangWatchQLClickHouseHarness;
  let tenantA: ClickHouseClient;
  let shipped: ClickHouseLangWatchQLExecutorRepository;
  let database: string;

  /** `sql` as the service sends it, by the walk of the statement itself. */
  function asSent(sql: string): string {
    const walked = validateLangWatchQL({
      sql,
      allowedTables: [`${database}.${VIEW}`],
      gatedColumns: [],
      defaultDatabase: database,
    });
    if (!walked.ok) throw new Error(`refused: ${JSON.stringify(walked.violations)}`);
    const sent = skipUnusedLangWatchQLJoins({ sql, database, views: VIEWS, blocks: walked.blocks });
    expect(sent).toContain(TWIN);
    return sent;
  }

  /** The windowed count and cost, run by the service with its completeness report. */
  async function runService() {
    const executor = new RecordingExecutor(shipped);
    const service = LangWatchQLService.create({
      accessRefusals: TEST_ACCESS_REFUSALS,
      runTelemetry: TEST_RUN_TELEMETRY,
      placement: ADMIT_EVERY_PLACEMENT,
      executor,
      database,
      views: VIEWS,
    });
    const result = await service.executeForProjects({
      projects: [{ id: harness.tenantA.tenantId, lwqlKey: harness.tenantA.rawSecret }],
      protections: {
        catalogue: EVERY_CATALOGUE_PERMISSION,
        canSeeCosts: true,
        canSeeCapturedInput: true,
        canSeeCapturedOutput: true,
      },
      sql: `SELECT count() AS n, round(sum(CostUsd), 2) AS cost FROM ${VIEW} ${PERIOD}`,
      timeWindow: {
        start: new Date(NOW - 3_600_000).toISOString(),
        end: new Date(NOW + 3_600_000).toISOString(),
      },
    });
    return { result, sent: executor.sent };
  }

  beforeAll(async () => {
    harness = await startLangWatchQLClickHouse({
      suite: "unused-join",
      facts: "migrated",
      server: "native-when-configured",
    });
    database = harness.names.database;
    const facts = harness.factDatabase;
    const row = ({ tenantId, event }: { tenantId: string; event: SeedEvent }) => ({
      TenantId: tenantId,
      SessionId: event.session,
      TimeUnixMs: at(event.at),
      RecordId: `${tenantId}-${event.record}`.padEnd(64, "0"),
      EventKind: event.kind,
      Agent: "claude_code",
      Model: event.kind === "model_call" ? "model-a" : "",
      CostUsd: event.cost ?? 0,
      UpdatedAt: at(NOW),
      Attributes: event.attributes ?? {},
    });
    const insert = (values: ReturnType<typeof row>[]) =>
      harness.admin.insert({ table: `${facts}.${SOURCE}`, format: "JSONEachRow", values });
    const mine = [...EVENTS, ...DECLARATIONS].map((event) =>
      row({ tenantId: harness.tenantA.tenantId, event }),
    );

    await insert(mine);
    // Every row again as a later version, declarations included, in a part of its own.
    await insert(mine.map((written) => ({ ...written, UpdatedAt: at(NOW + 1_000) })));
    await insert(EVENTS.map((event) => row({ tenantId: harness.tenantB.tenantId, event })));
    await harness.applyAsAdmin([
      `INSERT INTO ${facts}.${SOURCE} ` +
        `(TenantId, SessionId, TimeUnixMs, RecordId, EventKind, Agent, UpdatedAt, Attributes) ` +
        `SELECT '${harness.tenantA.tenantId}', concat('history-', toString(intDiv(number, 100))), ` +
        `toDateTime64('${at(HISTORY_AT)}', 3) + toIntervalMillisecond(number), ` +
        `toFixedString(concat('history-', toString(number)), 64), 'prompt_attributes_declared', ` +
        `'claude_code', toDateTime64('${at(NOW)}', 3), map('agent.name', toString(number % 13)) ` +
        `FROM numbers(${HISTORY_DECLARATIONS})`,
      ...viewProvisioning.setupStatements({
        names: harness.names,
        sourceDatabase: facts,
        views: VIEWS,
        dedup: SHIPPED_LWQL_DEDUP,
      }),
    ]);
    await harness.applyAccessModel({ views: VIEWS, sourceDatabase: facts });
    tenantA = await harness.restrictedClient({ keyHash: harness.tenantA.keyHash });
    shipped = ClickHouseLangWatchQLExecutorRepository.create({
      connection: {
        ...harness.restrictedConnection(),
        database,
        tenantSetting: harness.names.tenantSetting,
      },
    });
  }, 600_000);

  afterAll(async () => {
    await shipped?.close();
    await harness?.stop();
  });

  /** @scenario "The unjoined twin gives the same answers as the view" */
  it("gives the same rows as written and as sent", async () => {
    for (const [question, sql] of statements(`${database}.${VIEW}`)) {
      const joined = await selectRows<Record<string, unknown>>(tenantA, sql);
      const unjoined = await selectRows<Record<string, unknown>>(tenantA, asSent(sql));

      expect(joined.length, question).toBeGreaterThan(0);
      expect(unjoined, question).toEqual(joined);
    }
  });

  /** @scenario "The unjoined twin gives the same answers as the view" */
  it("holds each event once, whatever its session declared", async () => {
    const [counted] = await selectRows<{ n: string }>(
      tenantA,
      `SELECT count() AS n FROM ${database}.${TWIN}`,
    );

    expect(Number(counted?.n)).toBe(EVENTS.length + DECLARATIONS.length + HISTORY_DECLARATIONS);
  });

  /** @scenario "An unused join is not read" */
  it("reads fewer rows by at least the declarations, and only the window's when bounded", async () => {
    const whole = `SELECT count() AS n, sum(CostUsd) AS cost FROM ${database}.${VIEW}`;
    const joined = await measureQuery({ harness, client: tenantA, query: whole });
    const unjoined = await measureQuery({ harness, client: tenantA, query: asSent(whole) });
    const windowed = await measureQuery({
      harness,
      client: tenantA,
      query: asSent(`${whole} WHERE ${RECENT}`),
    });

    expect(unjoined.rowsRead).toBeGreaterThanOrEqual(HISTORY_DECLARATIONS);
    expect(
      joined.rowsRead - unjoined.rowsRead,
      `with the join ${joined.rowsRead} rows, without it ${unjoined.rowsRead}`,
    ).toBeGreaterThanOrEqual(HISTORY_DECLARATIONS);
    expect(windowed.rowsRead).toBeLessThan(HISTORY_DECLARATIONS / 2);
  });

  /** @scenario "The unjoined twin returns only the calling tenant's rows" */
  it("returns its own tenant's rows and none of the other tenant's", async () => {
    await recordSeedControl({
      harness,
      table: SOURCE,
      database: harness.factDatabase,
      tenantColumn: "TenantId",
    });
    const rows = await selectRows<{ TenantId: string }>(
      tenantA,
      `SELECT DISTINCT TenantId FROM ${database}.${TWIN}`,
    );

    expectOnlyTenantA({ rows, tenantColumn: "TenantId", harness, context: `${TWIN} twin` });
  });

  // Last: it drops the twin.
  /** @scenario "A read the unjoined twin cannot answer yet is sent with its join" */
  it("answers a run and its report from the twin, and the same with the join once it is missing", async () => {
    const withTwin = await runService();
    await harness.applyAsAdmin([`DROP VIEW ${database}.${TWIN}`]);
    const without = await runService();

    expect(withTwin.sent.map((sql) => sql.includes(TWIN))).toEqual([true, true]);
    expect(withTwin.result.completeness?.total).toBe(EVENTS.length + DECLARATIONS.length);
    expect(without.sent.map((sql) => sql.includes(TWIN))).toEqual([true, false, true, false]);
    expect(without.result.rows).toEqual(withTwin.result.rows);
    expect(without.result.completeness).toEqual(withTwin.result.completeness);
  });
});
