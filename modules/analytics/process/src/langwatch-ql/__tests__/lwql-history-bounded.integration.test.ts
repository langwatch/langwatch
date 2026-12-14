/**
 * @vitest-environment node
 * Layer 1 of the history bound: every ClickHouse view read over one hour, for two histories.
 * @see specs/lwql/dedup-floor.feature
 */
import { randomUUID } from "node:crypto";

import { DEFAULT_LWQL_RESOURCE_LIMITS } from "@langwatch/analytics-contract/langwatch-ql-limits";
import {
  CODING_AGENT_SESSION_DECLARATIONS_TABLE,
  SESSION_DECLARATIONS_FILLED_MARKER,
} from "@langwatch/clickhouse-markers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { LangWatchQLViewProvisioningService } from "../../features/provisioning/services/langwatch-ql-view-provisioning.service.ts";
import { SHIPPED_LWQL_DEDUP } from "../../features/provisioning/services/langwatch-ql-view-statements.service.ts";
import { ClickHouseLangWatchQLExecutorRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-executor.repository.ts";
import { lwqlLogComment } from "../../rules/langwatch-ql-tenant-capability.rules.ts";
import {
  flooredViewName,
  floorLangWatchQLDedup,
  isFloorable,
} from "../../rules/lwql-dedup-floor.rules.ts";
import { LWQL_VIEW_CATALOG, TENANT_COLUMN } from "../../rules/lwql-view-catalog.rules.ts";
import { LWQL_DEFAULT_DEDUP_STRATEGY } from "../../rules/lwql-view-dedup-shape.rules.ts";
import {
  LangWatchQLCatalogShapesService,
  type LangWatchQLViewDefinition,
} from "../../services/langwatch-ql-catalog-shapes.service.ts";
import { median, mib, readQueryLogRun, type Run } from "./attribution-widgets-measurement.ts";
import {
  type LangWatchQLClickHouseHarness,
  selectRows,
  startLangWatchQLClickHouse,
} from "./lwql-clickhouse-harness.ts";
import { mapConcurrently } from "./lwql-concurrent-reads.ts";
import {
  type HistoryTenant,
  instantAs,
  LONG_HISTORY,
  type SeededSource,
  seedHistory,
  SHORT_HISTORY,
} from "./lwql-history-bounded-seed.ts";

const viewProvisioning = LangWatchQLViewProvisioningService.create();
const catalogShapes = LangWatchQLCatalogShapesService.create();

/** The PostgreSQL views take one class exemption, so only ClickHouse's are measured here. */
const VIEWS = LWQL_VIEW_CATALOG.filter((view) => !catalogShapes.isPostgresResident(view));

/** The share of the extra history a bounded read may read again; an unbounded one reads ~1. */
const MAX_SLOPE = 0.2;
/** Below this the seed does not make a floored view's plain read grow, so proves nothing. */
const MIN_CONTROL_SLOPE = 0.5;
/** A debt whose waived metric grows less than this no longer owes anything. */
const STALE_DEBT_SLOPE = 0.05;
const MAX_MEMORY_RATIO = 1.5;
/** Below this a peak is the query's fixed cost, too small for a ratio to mean growth. */
const MEMORY_FLOOR_BYTES = 16 * 2 ** 20;
const MEMORY_RUNS = 3;
const WIDE_WINDOW_DAYS = 90;
const CASE_TIMEOUT_MS = 900_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
/** Every row and read is placed by it: the start of this hour, fixed for the file's run. */
const ANCHOR_MS = Math.floor(Date.now() / HOUR_MS) * HOUR_MS;
/** Made once per file run, so a reused container's query log cannot answer for this one. */
const INVOCATION = randomUUID().replaceAll("-", "");

/** Per joined view, a count only its join fills: a row's own columns cannot fake it. */
const JOIN_PROBES: Readonly<Record<string, string>> = {
  coding_tool_results: "countIf(SessionId != '')",
  coding_session_events: "countIf(EventKind = 'model_call' AND notEmpty(Attributes))",
};

type Answer = { rows: number; hash: string; joined: number };
type Read = Run & { answer?: Answer };
type ByTenant<T> = { short: T; long: T };

/** One view's reads over the hour: as a caller sends it, and as written for the reference. */
interface Measured {
  readonly view: LangWatchQLViewDefinition;
  readonly isFloored: boolean;
  /** Whether a floored view's statement was sent to its twin. */
  readonly isRewritten: boolean;
  readonly served: ByTenant<Read>;
  readonly reference: ByTenant<Read>;
  readonly source: SeededSource;
}

const instant = (ms: number) =>
  `toDateTime64('${new Date(ms).toISOString().slice(0, 23).replace("T", " ")}', 3, 'UTC')`;

const debtOf = (view: LangWatchQLViewDefinition) => {
  const exemption = view.dedup.historyExemption;
  return exemption?.kind === "debt" ? exemption : undefined;
};

/** The exposed column holding the view's tenant, for a read made without a row policy. */
function tenantColumnOf(view: LangWatchQLViewDefinition): string {
  const physical = view.tenantColumn ?? TENANT_COLUMN;
  const column = view.columns.find(
    ({ sourceColumns }) => sourceColumns.length === 1 && sourceColumns[0] === physical,
  );
  return column?.name ?? TENANT_COLUMN;
}

/** `SELECT *` of `view` from `from` on its time column, and only `tenantId`'s rows if given. */
function windowed({
  view,
  from,
  database,
  tenantId,
}: {
  view: LangWatchQLViewDefinition;
  from: number;
  database?: string;
  tenantId?: string;
}): string {
  const time = view.columns.find((column) => column.name === view.timeColumn);
  if (time === undefined) throw new Error(`${view.name} has no time column to bound a read on`);
  const relation = database === undefined ? view.name : `${database}.${view.name}`;
  const tenant = tenantId === undefined ? "" : `${tenantColumnOf(view)} = '${tenantId}' AND `;
  const bound = instantAs({ type: time.type, instant: instant(from) });
  return `SELECT * FROM ${relation} WHERE ${tenant}${time.name} >= ${bound}`;
}

/** Every column read, so bytes read and memory follow the payload, and the join's own count. */
const answered = ({ view, sql }: { view: LangWatchQLViewDefinition; sql: string }) =>
  `SELECT count() AS n, sum(cityHash64(*)) AS h, ${JOIN_PROBES[view.name] ?? "0"} AS joined\n` +
  `FROM (\n${sql}\n)`;

const answerOf = (row: Record<string, unknown> | undefined): Answer => ({
  rows: Number(row?.n),
  hash: String(row?.h),
  joined: Number(row?.joined),
});

const slopeOf = ({ short, long, extra }: { short: number; long: number; extra: number }) =>
  (long - short) / extra;

/** Rows and bytes read past the shorter history's, as shares of the rows the longer one adds. */
function slopes({ served, reference, source }: Measured) {
  const extra = source.long - source.short;
  const bytesPerRow = reference.long.bytesRead / Math.max(reference.long.rowsRead, 1);
  return {
    rows: slopeOf({ short: served.short.rowsRead, long: served.long.rowsRead, extra }),
    bytes: slopeOf({
      short: served.short.bytesRead,
      long: served.long.bytesRead,
      extra: extra * bytesPerRow,
    }),
    control: slopeOf({ short: reference.short.rowsRead, long: reference.long.rowsRead, extra }),
  };
}

describe("given every ClickHouse view over a 30-day and a 300-day history", () => {
  let harness: LangWatchQLClickHouseHarness;
  let executor: ClickHouseLangWatchQLExecutorRepository;
  let database: string;
  let sources: Map<string, SeededSource>;
  let seedSeconds = Number.NaN;
  let runCount = 0;
  const phases = new Map<string, Promise<unknown>>();
  const report: Record<string, Record<string, unknown>> = {};

  /** Each measurement once per file run, shared by every case that reads it. */
  function once<T>(name: string, measure: () => Promise<T>): Promise<T> {
    const known = phases.get(name) as Promise<T> | undefined;
    if (known) return known;
    const pending = measure();
    phases.set(name, pending);
    return pending;
  }

  const sent = (sql: string) =>
    floorLangWatchQLDedup({ sql, database, views: VIEWS, keyedFloor: true });

  /** One read as the restricted identity under the shipped limits, its cost from the log. */
  async function asCaller({ tenant, sql }: { tenant: HistoryTenant; sql: string }) {
    runCount += 1;
    const projectIds = [`${tenant.fixture.tenantId}-bounded-${INVOCATION}-${runCount}`];
    let answer: Answer | undefined;
    let refusal: string | undefined;
    try {
      const result = await executor.execute({
        sql,
        tenantCapability: tenant.fixture.keyHash,
        projectIds,
      });
      answer = answerOf(result.rows[0]);
    } catch (error) {
      refusal = String((error as { code?: unknown } | null)?.code ?? error);
    }
    const run = await readQueryLogRun({ harness, comment: lwqlLogComment({ projectIds }) });
    return { ...run, ...(refusal === undefined ? {} : { refusal }), answer } satisfies Read;
  }

  /** One read as the administrator, who has no cap: the reference a twin is held to. */
  async function asAdmin({ tenant, sql }: { tenant: HistoryTenant; sql: string }) {
    runCount += 1;
    const projectIds = [`${tenant.fixture.tenantId}-reference-${INVOCATION}-${runCount}`];
    const comment = lwqlLogComment({ projectIds });
    const [row] = await selectRows<Record<string, unknown>>(
      harness.admin,
      `${sql}\nSETTINGS log_comment = '${comment}'`,
    );
    const run = await readQueryLogRun({ harness, comment });
    return { ...run, answer: answerOf(row) } satisfies Read;
  }

  async function measure(view: LangWatchQLViewDefinition): Promise<Measured> {
    const from = ANCHOR_MS - HOUR_MS;
    const isFloored = isFloorable({ view, keyedFloor: true });
    const written = windowed({ view, from });
    const statement = isFloored ? sent(written) : written;
    const byTenant = async (read: (tenant: HistoryTenant) => Promise<Read>) => ({
      short: await read(SHORT_HISTORY),
      long: await read(LONG_HISTORY),
    });
    const served = await byTenant((tenant) =>
      asCaller({ tenant, sql: answered({ view, sql: statement }) }),
    );
    const reference = isFloored
      ? await byTenant((tenant) =>
          asAdmin({
            tenant,
            sql: answered({
              view,
              sql: windowed({ view, from, database, tenantId: tenant.fixture.tenantId }),
            }),
          }),
        )
      : served;
    const source = sources.get(view.name);
    if (source === undefined) throw new Error(`${view.name}: the seed counted no source rows`);
    const isRewritten = statement.includes(`${flooredViewName(view.name)}(`);
    return { view, isFloored, isRewritten, served, reference, source };
  }

  const measured = () =>
    once("hour", () => mapConcurrently({ items: VIEWS, run: (view) => measure(view) }));

  const floored = async () => (await measured()).filter((entry) => entry.isFloored);

  beforeAll(async () => {
    harness = await startLangWatchQLClickHouse({ suite: "history-bounded", facts: "migrated" });
    database = harness.names.database;
    const facts = harness.factDatabase;
    await harness.applyAsAdmin(
      viewProvisioning.setupStatements({
        names: harness.names,
        sourceDatabase: facts,
        views: VIEWS,
        dedup: SHIPPED_LWQL_DEDUP,
      }),
    );
    await harness.applyAccessModel({
      views: VIEWS,
      sourceDatabase: facts,
      limits: DEFAULT_LWQL_RESOURCE_LIMITS,
    });
    const seeded = await seedHistory({ harness, views: VIEWS, anchorMs: ANCHOR_MS });
    sources = seeded.sources;
    seedSeconds = seeded.seconds;
    executor = ClickHouseLangWatchQLExecutorRepository.create({
      connection: {
        ...harness.restrictedConnection(),
        database,
        tenantSetting: harness.names.tenantSetting,
      },
    });
  }, 600_000);

  afterAll(async () => {
    const hour = (await phases.get("hour")?.catch(() => [])) as Measured[] | undefined;
    for (const entry of hour ?? []) {
      const { rows, bytes, control } = slopes(entry);
      report[entry.view.name] = {
        ...report[entry.view.name],
        floored: entry.isFloored,
        exemption: entry.view.dedup.historyExemption?.kind ?? "",
        rowsSlope: Number(rows.toFixed(3)),
        bytesSlope: Number(bytes.toFixed(3)),
        controlSlope: Number(control.toFixed(3)),
        longRowsRead: entry.served.long.rowsRead,
        refusal: entry.served.long.refusal ?? "",
      };
    }
    console.table(report);
    console.table({ seed: { seconds: Number(seedSeconds.toFixed(1)), views: VIEWS.length } });
    await executor?.close();
    await harness?.stop();
  }, 120_000);

  /** @scenario "A bounded read of every ClickHouse view reads no more for a longer history, unless a debt waives it" */
  it(
    "reads at most 0.2 of the extra history, and a rows-read debt's twin no more than its view",
    async () => {
      const failures = (await measured()).flatMap((entry) => {
        const waives = debtOf(entry.view)?.waives;
        const { rows, bytes } = slopes(entry);
        const refusal = entry.served.long.refusal ?? entry.served.short.refusal;
        // A rows-read debt waives bytes too, which follow the rows its twin keeps; a twin
        // reading more bytes than its plain view for either tenant is worse than no twin.
        const aboveView = [SHORT_HISTORY, LONG_HISTORY].filter(
          ({ name }) => entry.served[name].bytesRead > entry.reference[name].bytesRead,
        );
        const broken = [
          entry.isFloored && !entry.isRewritten ? "not sent to its twin" : "",
          refusal !== undefined && waives !== "all" ? `refused (${refusal})` : "",
          waives === undefined && rows > MAX_SLOPE ? `rows ${rows.toFixed(3)}` : "",
          waives === undefined && bytes > MAX_SLOPE ? `bytes ${bytes.toFixed(3)}` : "",
          waives === "rowsRead" && aboveView.length > 0
            ? `bytes above the plain view's for ${aboveView.map(({ name }) => name).join(", ")}`
            : "",
        ].filter((reason) => reason !== "");
        return broken.length === 0 ? [] : [`${entry.view.name}: ${broken.join(", ")}`];
      });

      expect(VIEWS.length).toBeGreaterThan(30);
      expect(failures, failures.join("\n")).toEqual([]);
    },
    CASE_TIMEOUT_MS,
  );

  /** @scenario "The plain view of every floored view reads the longer history" */
  it(
    "reads at least half the extra history in each floored view as written",
    async () => {
      const failures = (await floored()).flatMap((entry) => {
        // FINAL keeps the caller's bound at the partitions, so its plain read cannot grow.
        const strategy = entry.view.dedup.strategy ?? LWQL_DEFAULT_DEDUP_STRATEGY;
        if (strategy === "final" && entry.view.join === undefined) return [];
        const { control } = slopes(entry);
        return control < MIN_CONTROL_SLOPE ? [`${entry.view.name}: ${control.toFixed(3)}`] : [];
      });

      expect(failures, failures.join("\n")).toEqual([]);
    },
    CASE_TIMEOUT_MS,
  );

  /** @scenario "Every floored twin returns its plain view's rows over a long history" */
  it(
    "returns the rows each floored view returns, EXCEPT ALL empty both ways",
    async () => {
      const tenantId = LONG_HISTORY.fixture.tenantId;
      const compared = await once("equality", async () =>
        mapConcurrently({
          items: await floored(),
          run: async ({ view }) => {
            const plain = windowed({ view, database, tenantId, from: ANCHOR_MS - HOUR_MS });
            const twin = sent(plain);
            const count = async (sql: string) => {
              const [row] = await selectRows<{ n: string }>(
                harness.admin,
                `SELECT count() AS n FROM (${sql})`,
              );
              return Number(row?.n);
            };
            const hashed = (sql: string) => `SELECT cityHash64(*) AS h FROM (${sql})`;
            return {
              name: view.name,
              isRewritten: twin !== plain,
              twinRows: await count(twin),
              onlyTwin: await count(`${hashed(twin)} EXCEPT ALL ${hashed(plain)}`),
              onlyPlain: await count(`${hashed(plain)} EXCEPT ALL ${hashed(twin)}`),
            };
          },
        }),
      );

      const failures = compared.flatMap((result) =>
        result.isRewritten && result.twinRows > 0 && result.onlyTwin + result.onlyPlain === 0
          ? []
          : [JSON.stringify(result)],
      );
      expect(compared.length).toBeGreaterThan(0);
      expect(failures, failures.join("\n")).toEqual([]);
    },
    CASE_TIMEOUT_MS,
  );

  /** @scenario "Every joined view's twin joins rows for both projects" */
  it(
    "fills each joined view's joined columns for both tenants",
    async () => {
      const joined = (await measured()).filter((entry) => entry.view.join !== undefined);
      const failures = joined.flatMap(({ view, served }) =>
        [served.short, served.long].some((read) => !((read.answer?.joined ?? 0) > 0))
          ? [`${view.name}: ${served.short.answer?.joined} / ${served.long.answer?.joined}`]
          : [],
      );

      expect(joined.map(({ view }) => view.name).toSorted()).toEqual(
        Object.keys(JOIN_PROBES).toSorted(),
      );
      expect(failures, failures.join("\n")).toEqual([]);
    },
    CASE_TIMEOUT_MS,
  );

  /** @scenario "A view whose debt waives rows read keeps its memory flat as history grows" */
  it(
    "peaks at most 1.5 times higher for the longer history, once above 16 MiB",
    async () => {
      const waiving = (await floored()).filter(({ view }) => debtOf(view)?.waives === "rowsRead");
      const peaks = await once("memory", async () => {
        const results: { name: string; short: Read[]; long: Read[] }[] = [];
        // One view at a time, so none of this file's reads shares the server with a peak.
        for (const { view } of waiving) {
          const statement = sent(windowed({ view, from: ANCHOR_MS - HOUR_MS }));
          const sql = answered({ view, sql: statement });
          const runs = async (tenant: HistoryTenant) => {
            const taken: Read[] = [];
            for (let n = 0; n < MEMORY_RUNS; n++) taken.push(await asCaller({ tenant, sql }));
            return taken;
          };
          const short = await runs(SHORT_HISTORY);
          results.push({ name: view.name, short, long: await runs(LONG_HISTORY) });
        }
        return results;
      });

      const failures = peaks.flatMap(({ name, short, long }) => {
        const [shortPeak, longPeak] = [median(short), median(long)];
        report[name] = { ...report[name], shortMiB: mib(shortPeak), longMiB: mib(longPeak) };
        const refused = [...short, ...long].some((run) => run.refusal !== undefined);
        const grows = longPeak > MEMORY_FLOOR_BYTES && longPeak > MAX_MEMORY_RATIO * shortPeak;
        return refused || grows ? [`${name}: ${mib(shortPeak)} → ${mib(longPeak)} MiB`] : [];
      });
      expect(waiving.length).toBeGreaterThan(0);
      expect(failures, failures.join("\n")).toEqual([]);
    },
    CASE_TIMEOUT_MS,
  );

  /** @scenario "Over 90 days a keyed or joined twin takes no more memory than its plain view" */
  it(
    "peaks no higher through its twin than as written over 90 days, and is refused only if that is",
    async () => {
      const wide = (await floored()).filter(
        ({ view }) => view.dedup.floorKind === "keyed" || view.join !== undefined,
      );
      const compared = await once("wide", async () => {
        const results: { name: string; twin: Read[]; plain: Read[] }[] = [];
        for (const { view } of wide) {
          const written = windowed({ view, from: ANCHOR_MS - WIDE_WINDOW_DAYS * DAY_MS });
          const runs = async (sql: string) => {
            const taken: Read[] = [];
            for (let n = 0; n < MEMORY_RUNS; n++) {
              taken.push(await asCaller({ tenant: LONG_HISTORY, sql: answered({ view, sql }) }));
            }
            return taken;
          };
          const twin = await runs(sent(written));
          results.push({ name: view.name, twin, plain: await runs(written) });
        }
        return results;
      });

      const failures = compared.flatMap(({ name, twin, plain }) => {
        const isRefused = (runs: readonly Read[]) => runs.some((run) => run.refusal !== undefined);
        const [twinPeak, plainPeak] = [median(twin), median(plain)];
        report[name] = { ...report[name], wideTwinMiB: mib(twinPeak), wideMiB: mib(plainPeak) };
        if (isRefused(twin) && !isRefused(plain)) return [`${name}: refused only through its twin`];
        if (isRefused(twin) || isRefused(plain) || twinPeak <= plainPeak) return [];
        return [`${name}: twin ${mib(twinPeak)} MiB above plain ${mib(plainPeak)} MiB`];
      });
      expect(wide.length).toBeGreaterThan(0);
      expect(failures, failures.join("\n")).toEqual([]);
    },
    CASE_TIMEOUT_MS,
  );

  /** @scenario "A history debt the measurement no longer needs fails, asking for its entry to be deleted" */
  it(
    "fails each debt whose waived metric reads at most 0.05 of the extra history",
    async () => {
      const failures = (await measured()).flatMap((entry) => {
        const debt = debtOf(entry.view);
        if (debt === undefined || entry.served.long.refusal !== undefined) return [];
        const { rows, bytes } = slopes(entry);
        const waived = debt.waives === "all" ? [rows, bytes] : [rows];
        return waived.every((slope) => slope <= STALE_DEBT_SLOPE)
          ? [`${entry.view.name}: waives ${debt.waives} but reads ${rows.toFixed(3)}; delete it`]
          : [];
      });

      expect(failures, failures.join("\n")).toEqual([]);
    },
    CASE_TIMEOUT_MS,
  );

  /** @scenario "coding_session_events returns the same rows from the declarations copy once it is marked" */
  it(
    "returns the session events' rows through the marked copy, as view and as twin",
    async () => {
      const entry = (await measured()).find(({ view }) => view.name === "coding_session_events");
      if (entry === undefined) throw new Error("coding_session_events was not measured");
      const { view } = entry;
      const facts = harness.factDatabase;
      await harness.applyAsAdmin([
        `INSERT INTO ${facts}.${CODING_AGENT_SESSION_DECLARATIONS_TABLE} ` +
          `(TenantId, SessionId, _retention_days) ` +
          `VALUES ('', '${SESSION_DECLARATIONS_FILLED_MARKER}', 0)`,
        ...viewProvisioning.setupStatements({
          names: harness.names,
          sourceDatabase: facts,
          views: [view],
          dedup: SHIPPED_LWQL_DEDUP,
          filledTables: new Set([CODING_AGENT_SESSION_DECLARATIONS_TABLE]),
        }),
      ]);
      const plain = windowed({
        view,
        database,
        tenantId: LONG_HISTORY.fixture.tenantId,
        from: ANCHOR_MS - HOUR_MS,
      });
      const bodies = await selectRows<{ body: string }>(
        harness.admin,
        `SELECT create_table_query AS body FROM system.tables WHERE database = '${database}' ` +
          `AND name IN ('${view.name}', '${flooredViewName(view.name)}')`,
      );
      const answer = async (sql: string) =>
        (await asAdmin({ tenant: LONG_HISTORY, sql: answered({ view, sql }) })).answer;

      expect(
        bodies.map(({ body }) => body.includes(CODING_AGENT_SESSION_DECLARATIONS_TABLE)),
      ).toEqual([true, true]);
      expect(entry.reference.long.answer?.rows).toBeGreaterThan(0);
      expect(await answer(plain)).toEqual(entry.reference.long.answer);
      expect(await answer(sent(plain))).toEqual(entry.reference.long.answer);
    },
    CASE_TIMEOUT_MS,
  );
});
