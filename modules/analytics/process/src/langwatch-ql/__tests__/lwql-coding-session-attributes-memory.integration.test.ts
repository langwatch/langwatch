/**
 * @vitest-environment node
 * A dashboard's day of coding_session_events Attributes on long sessions, sent as the service
 * sends it under the shipped 1 GB cap: the peak grows with a session, not with its declarations
 * squared or times its rows. The per-session array form refused 2,000 and 4,000 turns (241).
 * @see specs/coding-agent/session-attributes.feature
 */
import { DEFAULT_LWQL_RESOURCE_LIMITS } from "@langwatch/analytics-contract/langwatch-ql-limits";
import { CODING_AGENT_SESSION_DECLARATIONS_TABLE } from "@langwatch/clickhouse-markers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { LangWatchQLViewProvisioningService } from "../../features/provisioning/services/langwatch-ql-view-provisioning.service.ts";
import { SHIPPED_LWQL_DEDUP } from "../../features/provisioning/services/langwatch-ql-view-statements.service.ts";
import { ClickHouseLangWatchQLExecutorRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-executor.repository.ts";
import { lwqlLogComment } from "../../rules/langwatch-ql-tenant-capability.rules.ts";
import { LWQL_VIEW_CATALOG } from "../../rules/lwql-view-catalog.rules.ts";
import { LangWatchQLCapabilityService } from "../../services/langwatch-ql-capability.service.ts";
import { LangWatchQLFlooredReadService } from "../../services/langwatch-ql-floored-read.service.ts";
import { mib, readQueryLogRun, type Run } from "./attribution-widgets-measurement.ts";
import {
  type LangWatchQLClickHouseHarness,
  startLangWatchQLClickHouse,
} from "./lwql-clickhouse-harness.ts";

const viewProvisioning = LangWatchQLViewProvisioningService.create();
const capabilities = LangWatchQLCapabilityService.create();
const flooredRead = LangWatchQLFlooredReadService.create();

const VIEWS = LWQL_VIEW_CATALOG.filter((view) => view.name === "coding_session_events");
/** The interval form peaks near 12 MiB at every size; the array form took 102 MiB at 500 turns. */
const MEMORY_BUDGET_BYTES = 64 * 2 ** 20;
/** A doubled session may at most double the peak; the array form's grew 3.8 times. */
const DOUBLING_GROWTH = 2;
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const WINDOW_END = Math.floor(Date.now() / MINUTE_MS) * MINUTE_MS;
const WINDOW_START = WINDOW_END - DAY_MS;
const SESSION_ID = "long-session";

/** One long session a tenant: `turns` prompts a minute apart, ending at the window's end. */
type SessionSize = { turns: number; declareEvery: number };
type Tenant = SessionSize & { name: string; tenantId: string; keyHash: string };

const tenantOf = (size: SessionSize): Tenant => {
  const name = `${size.turns}x${size.declareEvery}`;
  const tenantId = `attributes-memory-${name}`;
  const keyHash = capabilities.tenantCapability({ secret: `raw-lwql-key-${tenantId}-DO-NOT-LOG` });
  return { ...size, name, tenantId, keyHash };
};

/** Every prompt declares (an attribute provider installed), doubling. */
const GROWTH = [500, 1_000, 2_000, 4_000].map((turns) => tenantOf({ turns, declareEvery: 1 }));
/** 2,000 prompts and 200 declarations, beside 600 older sessions that declared. */
const SPARSE = tenantOf({ turns: 2_000, declareEvery: 10 });
const TENANTS = [...GROWTH, SPARSE];
const CROWD_SESSIONS = 600;
const CROWD_ROWS_PER_SESSION = 100;
const CROWD_ROWS = CROWD_SESSIONS * CROWD_ROWS_PER_SESSION;
/** Its prompts and both model calls every turn, a declaration every tenth. */
const SPARSE_SESSION_ROWS = SPARSE.turns * 3 + SPARSE.turns / SPARSE.declareEvery;
/** The table's index_granularity: a merge may put neighbours' rows in a session's edge granules. */
const GRANULE_ROWS = 8_192;

const at = (time: number) => new Date(time).toISOString().slice(0, 23).replace("T", " ");

/** Turn k: a prompt, a model call, the prompt hook's declaration 800 ms later, a second call. */
function seedSession({ facts, tenant }: { facts: string; tenant: Tenant }): string {
  return `INSERT INTO ${facts}.coding_agent_session_events
    (TenantId, SessionId, TimeUnixMs, RecordId, EventKind, Agent, Model, CostUsd, UpdatedAt, Attributes)
  SELECT '${tenant.tenantId}', '${SESSION_ID}',
    toDateTime64('${at(WINDOW_END)}', 3) - toIntervalMillisecond((${tenant.turns} - k) * ${MINUTE_MS})
      + toIntervalMillisecond([0, 300, 800, 5000][j + 1]),
    toFixedString(concat('rec-', toString(number)), 64),
    ['user_prompt', 'model_call', 'prompt_attributes_declared', 'model_call'][j + 1],
    'claude_code', if(j IN (1, 3), 'claude-opus-5-5', ''), if(j IN (1, 3), 0.5, 0),
    toDateTime64('${at(WINDOW_END)}', 3),
    if(j = 2, map('kanban.conversation', concat('conversation-', toString(k % 7))), map())
  FROM (SELECT number, intDiv(number, 4) AS k, number % 4 AS j FROM numbers(${tenant.turns * 4}))
  WHERE j != 2 OR k % ${tenant.declareEvery} = 0`;
}

/** Sessions of prompts and declarations, all a week before the window. */
function seedCrowd({ facts, tenant }: { facts: string; tenant: Tenant }): string {
  return `INSERT INTO ${facts}.coding_agent_session_events
    (TenantId, SessionId, TimeUnixMs, RecordId, EventKind, Agent, UpdatedAt, Attributes)
  SELECT '${tenant.tenantId}', concat('crowd-', toString(intDiv(number, ${CROWD_ROWS_PER_SESSION}))),
    toDateTime64('${at(WINDOW_START - 7 * DAY_MS)}', 3) + toIntervalMillisecond(number * 1000),
    toFixedString(concat('crowd-', toString(number)), 64),
    if(number % 2 = 0, 'user_prompt', 'prompt_attributes_declared'), 'claude_code',
    toDateTime64('${at(WINDOW_END)}', 3), map('laze.channel', 'crowd')
  FROM numbers(${CROWD_ROWS})`;
}

/** The widget: the dashboard period's cost by the Kanban conversation of each turn. */
const WIDGET_SQL = `
  SELECT Attributes['kanban.conversation'] AS Conversation,
    round(sumIf(CostUsd, EventKind = 'model_call'), 4) AS Cost,
    countIf(EventKind = 'model_call') AS Calls
  FROM coding_session_events
  WHERE TimeUnixMs >= {dashboard_context_period_start:DateTime}
    AND TimeUnixMs < {dashboard_context_period_end:DateTime}
  GROUP BY Conversation
  ORDER BY Conversation
`;
/** The docs' one-session split, with no period: the SessionId equality is its bound. */
const SESSION_SQL = `
  SELECT Attributes['kanban.conversation'] AS Conversation,
    round(sumIf(CostUsd, EventKind = 'model_call'), 4) AS Cost
  FROM coding_session_events
  WHERE SessionId = '${SESSION_ID}'
  GROUP BY Conversation
  ORDER BY Conversation
`;
const PARAMETERS = {
  dashboard_context_period_start: new Date(WINDOW_START).toISOString(),
  dashboard_context_period_end: new Date(WINDOW_END).toISOString(),
};

type Measured = Run & { rows: Record<string, unknown>[] };

/** Both relations the view joins: the session events, and coding-agent's copy once filled. */
const RELATIONS = [
  { relation: "the session events", suffix: "", readsCopy: false },
  { relation: "coding-agent's filled copy", suffix: "-copy", readsCopy: true },
];

describe.each(RELATIONS)(
  "given tenants whose one long session declares attributes on its prompts, joined from $relation",
  ({ suffix, readsCopy }) => {
    let harness: LangWatchQLClickHouseHarness;
    let executor: ClickHouseLangWatchQLExecutorRepository;
    const runs = new Map<string, Promise<Measured>>();
    let runCount = 0;

    /** One run as the service sends it, its cost from the query log, once per tenant and query. */
    function measured({ tenant, sql }: { tenant: Tenant; sql: string }): Promise<Measured> {
      const key = `${tenant.name}:${sql === WIDGET_SQL ? "widget" : "session"}`;
      const known = runs.get(key);
      if (known) return known;
      runCount += 1;
      const projectIds = [`${tenant.tenantId}${suffix}-${WINDOW_END}-run-${runCount}`];
      const pending = (async () => {
        let rows: Record<string, unknown>[] = [];
        let refusal: string | undefined;
        try {
          const result = await flooredRead.execute({
            executor,
            request: { sql, parameters: PARAMETERS, tenantCapability: tenant.keyHash, projectIds },
            database: harness.names.database,
            views: VIEWS,
          });
          rows = result.rows as Record<string, unknown>[];
        } catch (error) {
          refusal = String((error as { code?: unknown } | null)?.code ?? error);
        }
        const run = await readQueryLogRun({ harness, comment: lwqlLogComment({ projectIds }) });
        return { ...run, rows, ...(refusal === undefined ? {} : { refusal }) };
      })();
      runs.set(key, pending);
      return pending;
    }

    beforeAll(async () => {
      harness = await startLangWatchQLClickHouse({
        suite: `coding-session-attributes-memory${suffix}`,
        facts: "migrated",
        server: "native-when-configured",
      });
      const { names, factDatabase: facts } = harness;
      await harness.applyAsAdmin(
        viewProvisioning.setupStatements({
          names,
          sourceDatabase: facts,
          views: VIEWS,
          dedup: SHIPPED_LWQL_DEDUP,
          ...(readsCopy
            ? { filledTables: new Set([CODING_AGENT_SESSION_DECLARATIONS_TABLE]) }
            : {}),
        }),
      );
      await harness.applyAccessModel({ views: VIEWS, sourceDatabase: facts });
      await harness.admin.insert({
        table: `${facts}.${names.keyMapTable}`,
        format: "JSONEachRow",
        values: TENANTS.map(({ keyHash, tenantId }) => ({ KeyHash: keyHash, TenantId: tenantId })),
      });
      await harness.applyAsAdmin([
        ...TENANTS.map((tenant) => seedSession({ facts, tenant })),
        seedCrowd({ facts, tenant: SPARSE }),
      ]);
      executor = ClickHouseLangWatchQLExecutorRepository.create({
        connection: {
          ...harness.restrictedConnection(),
          database: names.database,
          tenantSetting: names.tenantSetting,
        },
      });
    }, 600_000);

    afterAll(async () => {
      const settled = await Promise.all(
        [...runs.entries()].map(async ([key, pending]) => [key, await pending] as const),
      );
      console.table(
        settled.map(([key, run]) => ({
          key,
          peakMiB: mib(run.peakBytes),
          code: run.exceptionCode,
          ms: run.durationMs,
          rowsRead: run.rowsRead,
          refusal: run.refusal ?? "-",
        })),
      );
      await executor?.close();
      await harness?.stop();
    }, 120_000);

    /** @scenario "A long session's attributes are read within the memory cap" */
    it.each(TENANTS)(
      "answers a day of the $name session's cost by conversation within the budget",
      async (tenant) => {
        const run = await measured({ tenant, sql: WIDGET_SQL });
        const context = `code ${run.exceptionCode} at ${mib(run.peakBytes)} MiB`;

        expect(run.exceptionCode, context).toBe(0);
        expect(run.refusal, context).toBeUndefined();
        expect(run.peakBytes, context).toBeLessThan(MEMORY_BUDGET_BYTES);
        expect(run.peakBytes).toBeLessThan(DEFAULT_LWQL_RESOURCE_LIMITS.maxMemoryUsageBytes);
        // Seven conversations, two calls a declared turn.
        expect(run.rows).toHaveLength(7);
      },
      300_000,
    );

    /** @scenario "A long session's attributes are read within the memory cap" */
    it("peaks no more than about twice as high when the session doubles", async () => {
      const peaks = await Promise.all(
        GROWTH.map(async (tenant) => (await measured({ tenant, sql: WIDGET_SQL })).peakBytes),
      );

      for (const [index, peak] of peaks.slice(1).entries()) {
        const previous = peaks[index]!;
        expect(
          peak,
          `peaks ${peaks.map((bytes) => mib(bytes)).join(" / ")} MiB over ${GROWTH.map((t) => t.turns).join(" / ")} turns`,
        ).toBeLessThan(previous * DOUBLING_GROWTH);
      }
    }, 300_000);

    /** @scenario "A read of one session reaches only that session's declarations" */
    it("reads one session's declarations, not the other sessions'", async () => {
      const run = await measured({ tenant: SPARSE, sql: SESSION_SQL });

      expect(run.exceptionCode).toBe(0);
      expect(run.rows).toHaveLength(7);
      // The session's rows for the events and again for the declarations, at most two edge granules
      // each: reading the other sessions' declarations would add their 60,000 rows.
      expect(
        run.rowsRead,
        `read ${run.rowsRead} rows; the session holds ${SPARSE_SESSION_ROWS}, the others ${CROWD_ROWS}`,
      ).toBeLessThan(2 * (SPARSE_SESSION_ROWS + 2 * GRANULE_ROWS));
    }, 300_000);
  },
);
