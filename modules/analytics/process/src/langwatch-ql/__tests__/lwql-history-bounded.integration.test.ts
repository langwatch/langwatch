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
import { LWQL_VIEW_CATALOG } from "../../rules/lwql-view-catalog.rules.ts";
import {
  LangWatchQLCatalogShapesService,
  type LangWatchQLViewDefinition,
} from "../../services/langwatch-ql-catalog-shapes.service.ts";
import {
  type LangWatchQLClickHouseHarness,
  selectRows,
  startLangWatchQLClickHouse,
} from "./lwql-clickhouse-harness.ts";
import { mapConcurrently } from "./lwql-concurrent-reads.ts";
import {
  type Answer,
  answered,
  answerOf,
  controlFailures,
  debtOf,
  equalityFailures,
  type HistoryPeaks,
  isHistorySettled,
  isWideSettled,
  JOIN_PROBES,
  joinFailures,
  type Measured,
  memoryFailures,
  type Read,
  recordSlopes,
  type Report,
  type RowComparison,
  slopeFailures,
  staleDebtFailures,
  waivesRowsRead,
  type WidePeaks,
  wideFailures,
  windowed,
} from "./lwql-history-bounded-checks.ts";
import {
  type HistoryTenant,
  LONG_HISTORY,
  type SeededSource,
  seedHistory,
  SHORT_HISTORY,
} from "./lwql-history-bounded-seed.ts";
import { readQueryLogRun } from "./stock-widgets-measurement.ts";

const viewProvisioning = LangWatchQLViewProvisioningService.create();
const catalogShapes = LangWatchQLCatalogShapesService.create();

/** The PostgreSQL views take one class exemption, so only ClickHouse's are measured here. */
const VIEWS = LWQL_VIEW_CATALOG.filter((view) => !catalogShapes.isPostgresResident(view));
const SESSION_EVENTS = VIEWS.find((view) => view.name === "coding_session_events");
if (SESSION_EVENTS === undefined) throw new Error("the catalog has no coding_session_events");

const MEMORY_RUNS = 3;
const WIDE_WINDOW_DAYS = 90;
const CASE_TIMEOUT_MS = 900_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
/** Every row and read is placed by it: the start of this hour, fixed for the file's run. */
const ANCHOR_MS = Math.floor(Date.now() / HOUR_MS) * HOUR_MS;
const HOUR_FROM = ANCHOR_MS - HOUR_MS;
/** Made once per file run, so a reused container's query log cannot answer for this one. */
const INVOCATION = randomUUID().replaceAll("-", "");

/** Each measurement once per file run, shared by every case that reads it. */
function onceIn<T>({
  phases,
  name,
  measure,
}: {
  phases: Map<string, Promise<unknown>>;
  name: string;
  measure: () => Promise<T>;
}): Promise<T> {
  const known = phases.get(name) as Promise<T> | undefined;
  if (known) return known;
  const pending = measure();
  phases.set(name, pending);
  return pending;
}

/** The file's reads: as a caller sends them, or as the administrator for the reference. */
class HistoryReader {
  private runCount = 0;

  static create({
    harness,
    executor,
  }: {
    harness: LangWatchQLClickHouseHarness;
    executor: ClickHouseLangWatchQLExecutorRepository;
  }): HistoryReader {
    return new HistoryReader(harness, executor);
  }

  private constructor(
    private readonly harness: LangWatchQLClickHouseHarness,
    private readonly executor: ClickHouseLangWatchQLExecutorRepository,
  ) {}

  private get database(): string {
    return this.harness.names.database;
  }

  /** `sql` as the executor's floor rewrite sends it, every keyed twin open. */
  sent(sql: string): string {
    return floorLangWatchQLDedup({ sql, database: this.database, views: VIEWS, keyedFloor: true });
  }

  private projectIds({ tenant, kind }: { tenant: HistoryTenant; kind: string }): string[] {
    this.runCount += 1;
    return [`${tenant.fixture.tenantId}-${kind}-${INVOCATION}-${this.runCount}`];
  }

  /** One read as the restricted identity under the shipped limits, its cost from the log. */
  async asCaller({ tenant, sql }: { tenant: HistoryTenant; sql: string }): Promise<Read> {
    const projectIds = this.projectIds({ tenant, kind: "bounded" });
    let answer: Answer | undefined;
    let refusal: string | undefined;
    try {
      const result = await this.executor.execute({
        sql,
        tenantCapability: tenant.fixture.keyHash,
        projectIds,
      });
      answer = answerOf(result.rows[0]);
    } catch (error) {
      refusal = String((error as { code?: unknown } | null)?.code ?? error);
    }
    const comment = lwqlLogComment({ projectIds });
    const run = await readQueryLogRun({ harness: this.harness, comment });
    return { ...run, ...(refusal === undefined ? {} : { refusal }), answer };
  }

  /** One read as the administrator, who has no cap and no row policy. */
  async asAdmin({ tenant, sql }: { tenant: HistoryTenant; sql: string }): Promise<Read> {
    const comment = lwqlLogComment({ projectIds: this.projectIds({ tenant, kind: "reference" }) });
    const [row] = await selectRows<Record<string, unknown>>(
      this.harness.admin,
      `${sql}\nSETTINGS log_comment = '${comment}'`,
    );
    const run = await readQueryLogRun({ harness: this.harness, comment });
    return { ...run, answer: answerOf(row) };
  }

  private async byTenant(read: (tenant: HistoryTenant) => Promise<Read>) {
    return { short: await read(SHORT_HISTORY), long: await read(LONG_HISTORY) };
  }

  /**
   * `view` over the hour for both tenants: as sent, and as written for a floored one. Both as the
   * caller: a view runs as its invoker, so only the row policy scopes its source read to the
   * tenant; an administrator's tenant filter stops at the view's dedup and reads both tenants.
   */
  async measure({
    view,
    source,
  }: {
    view: LangWatchQLViewDefinition;
    source: SeededSource | undefined;
  }): Promise<Measured> {
    if (source === undefined) throw new Error(`${view.name}: the seed counted no source rows`);
    const isFloored = isFloorable({ view, keyedFloor: true });
    const written = windowed({ view, from: HOUR_FROM });
    const statement = isFloored ? this.sent(written) : written;
    const sql = answered({ view, sql: statement });
    const served = await this.byTenant((tenant) => this.asCaller({ tenant, sql }));
    const plain = answered({ view, sql: written });
    const reference = isFloored
      ? await this.byTenant((tenant) => this.asCaller({ tenant, sql: plain }))
      : served;
    const isRewritten = statement.includes(`${flooredViewName(view.name)}(`);
    return { view, isFloored, isRewritten, served, reference, source };
  }

  /** Two reads in turn, once each if their first pair is clearly in bounds, else three times. */
  private async inTurn<First, Second>({
    first,
    second,
    isSettled,
  }: {
    first: () => Promise<First>;
    second: () => Promise<Second>;
    isSettled: (pair: { first: First; second: Second }) => boolean;
  }): Promise<{ first: First[]; second: Second[] }> {
    const taken: { first: First[]; second: Second[] } = { first: [], second: [] };
    for (let n = 0; n < MEMORY_RUNS; n++) {
      const pair = { first: await first(), second: await second() };
      taken.first.push(pair.first);
      taken.second.push(pair.second);
      if (n === 0 && isSettled(pair)) break;
    }
    return taken;
  }

  /** Each view's twin over the hour for both tenants, one view at a time. */
  async historyPeaks(views: readonly LangWatchQLViewDefinition[]): Promise<HistoryPeaks[]> {
    const results: HistoryPeaks[] = [];
    // One view at a time, so none of this file's reads shares the server with a peak.
    for (const view of views) {
      const sql = answered({ view, sql: this.sent(windowed({ view, from: HOUR_FROM })) });
      const waivesMemory = debtOf(view)?.waives === "rowsReadAndMemory";
      const { first: short, second: long } = await this.inTurn({
        first: () => this.asCaller({ tenant: SHORT_HISTORY, sql }),
        second: () => this.asCaller({ tenant: LONG_HISTORY, sql }),
        isSettled: (pair) =>
          isHistorySettled({ short: pair.first, long: pair.second, waivesMemory }),
      });
      results.push({ name: view.name, waivesMemory, short, long });
    }
    return results;
  }

  /** Each view over 90 days, longer history: through its twin and as written, in turn. */
  async widePeaks(views: readonly LangWatchQLViewDefinition[]): Promise<WidePeaks[]> {
    const results: WidePeaks[] = [];
    for (const view of views) {
      const written = windowed({ view, from: ANCHOR_MS - WIDE_WINDOW_DAYS * DAY_MS });
      const longRun = (sql: string) =>
        this.asCaller({ tenant: LONG_HISTORY, sql: answered({ view, sql }) });
      const waivesMemory = debtOf(view)?.waives === "rowsReadAndMemory";
      const { first: twin, second: plain } = await this.inTurn({
        first: () => longRun(this.sent(written)),
        second: () => longRun(written),
        isSettled: (pair) => isWideSettled({ twin: pair.first, plain: pair.second, waivesMemory }),
      });
      results.push({ name: view.name, waivesMemory, twin, plain });
    }
    return results;
  }

  /**
   * `view`'s twin against its plain view over the hour, for the longer history. The measured
   * reads settle it when their count and summed row hashes agree. A plain read the cap refused, or
   * a difference, is read again as the administrator, one balance per row hash.
   */
  async compareRows({ view, isRewritten, served, reference }: Measured): Promise<RowComparison> {
    const { name } = view;
    const [asSent, asWritten] = [served.long.answer, reference.long.answer];
    if (asSent && asSent.rows === asWritten?.rows && asSent.hash === asWritten.hash) {
      return { name, isRewritten, twinRows: asSent.rows, onlyTwin: 0, onlyPlain: 0 };
    }
    const { database } = this;
    const tenantId = LONG_HISTORY.fixture.tenantId;
    const plain = windowed({ view, database, tenantId, from: HOUR_FROM });
    const twin = this.sent(plain);
    const [row] = await selectRows<{ twinRows: string; onlyTwin: string; onlyPlain: string }>(
      this.harness.admin,
      `SELECT sum(twins) AS twinRows, sum(greatest(balance, 0)) AS onlyTwin, ` +
        `sum(greatest(-balance, 0)) AS onlyPlain FROM (` +
        `SELECT h, countIf(side = 1) AS twins, sum(side) AS balance FROM (` +
        `SELECT cityHash64(*) AS h, 1 AS side FROM (${twin}) UNION ALL ` +
        `SELECT cityHash64(*) AS h, -1 AS side FROM (${plain})) GROUP BY h)`,
    );
    return {
      name,
      isRewritten: twin !== plain,
      twinRows: Number(row?.twinRows),
      onlyTwin: Number(row?.onlyTwin),
      onlyPlain: Number(row?.onlyPlain),
    };
  }

  /** Marks the declarations copy filled and provisions `view` again, as reconvergence does. */
  async markCopy(view: LangWatchQLViewDefinition): Promise<void> {
    const facts = this.harness.factDatabase;
    await this.harness.applyAsAdmin([
      `INSERT INTO ${facts}.${CODING_AGENT_SESSION_DECLARATIONS_TABLE} ` +
        `(TenantId, SessionId, _retention_days) ` +
        `VALUES ('', '${SESSION_DECLARATIONS_FILLED_MARKER}', 0)`,
      ...viewProvisioning.setupStatements({
        names: this.harness.names,
        sourceDatabase: facts,
        views: [view],
        dedup: SHIPPED_LWQL_DEDUP,
        filledTables: new Set([CODING_AGENT_SESSION_DECLARATIONS_TABLE]),
      }),
    ]);
  }

  /** The bodies of `view` and its twin, as the server holds them. */
  async bodies(view: LangWatchQLViewDefinition): Promise<string[]> {
    const rows = await selectRows<{ body: string }>(
      this.harness.admin,
      `SELECT create_table_query AS body FROM system.tables WHERE database = '${this.database}' ` +
        `AND name IN ('${view.name}', '${flooredViewName(view.name)}')`,
    );
    return rows.map(({ body }) => body);
  }

  /** `sql` over `view` for the longer history, as the administrator answers it. */
  async longAnswer({ view, sql }: { view: LangWatchQLViewDefinition; sql: string }) {
    return (await this.asAdmin({ tenant: LONG_HISTORY, sql: answered({ view, sql }) })).answer;
  }
}

describe("given every ClickHouse view over a 30-day and a 300-day history", () => {
  let harness: LangWatchQLClickHouseHarness;
  let executor: ClickHouseLangWatchQLExecutorRepository;
  let reader: HistoryReader;
  let sources: Map<string, SeededSource>;
  let seedSeconds = Number.NaN;
  const phases = new Map<string, Promise<unknown>>();
  const report: Report = {};

  /** coding_session_events over the hour for the longer history, before its copy is marked. */
  const unmarked = () =>
    onceIn({
      phases,
      name: "unmarked",
      measure: () => {
        const view = SESSION_EVENTS;
        const database = harness.names.database;
        const tenantId = LONG_HISTORY.fixture.tenantId;
        const sql = windowed({ view, database, tenantId, from: HOUR_FROM });
        return reader.longAnswer({ view, sql });
      },
    });
  const measured = () =>
    onceIn({
      phases,
      name: "hour",
      measure: async () => {
        // Every view as shipped settles: the declarations copy marked, as reconvergence leaves it.
        await unmarked();
        await reader.markCopy(SESSION_EVENTS);
        return mapConcurrently({
          items: VIEWS,
          run: (view) => reader.measure({ view, source: sources.get(view.name) }),
        });
      },
    });
  const floored = async () => (await measured()).filter((entry) => entry.isFloored);

  beforeAll(async () => {
    harness = await startLangWatchQLClickHouse({ suite: "history-bounded", facts: "migrated" });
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
    const seedStartedAt = performance.now();
    try {
      sources = await seedHistory({ harness, views: VIEWS, anchorMs: ANCHOR_MS });
    } finally {
      // Timed even when the seed throws, so a failed run still says how long it took.
      seedSeconds = (performance.now() - seedStartedAt) / 1000;
    }
    executor = ClickHouseLangWatchQLExecutorRepository.create({
      connection: {
        ...harness.restrictedConnection(),
        database: harness.names.database,
        tenantSetting: harness.names.tenantSetting,
      },
    });
    reader = HistoryReader.create({ harness, executor });
  }, 600_000);

  afterAll(async () => {
    const hour = await phases.get("hour")?.catch(() => []);
    recordSlopes({ entries: (hour ?? []) as Measured[], report });
    console.table(report);
    console.table({ seed: { seconds: Number(seedSeconds.toFixed(1)), views: VIEWS.length } });
    await executor?.close();
    await harness?.stop();
  }, 120_000);

  /** @scenario "A bounded read of every ClickHouse view reads no more for a longer history, unless a debt waives it" */
  it(
    "reads at most 0.2 of the extra history, and a rows-read debt's twin no more than its view",
    async () => {
      const failures = slopeFailures(await measured());

      expect(VIEWS.length).toBeGreaterThan(30);
      expect(failures, failures.join("\n")).toEqual([]);
    },
    CASE_TIMEOUT_MS,
  );

  /** @scenario "The plain view of every floored view reads the longer history" */
  it(
    "reads at least half the extra history in each floored view as written",
    async () => {
      const failures = controlFailures(await floored());

      expect(failures, failures.join("\n")).toEqual([]);
    },
    CASE_TIMEOUT_MS,
  );

  /** @scenario "Every floored twin returns its plain view's rows over a long history" */
  it(
    "returns the rows each floored view returns, none only in the twin or only in the view",
    async () => {
      const items = await floored();
      const compared = await onceIn({
        phases,
        name: "equality",
        measure: () => mapConcurrently({ items, run: (entry) => reader.compareRows(entry) }),
      });

      const failures = equalityFailures(compared);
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
      const failures = joinFailures(joined);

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
      const waiving = (await floored()).flatMap(({ view }) => (waivesRowsRead(view) ? [view] : []));
      const peaks = await onceIn({
        phases,
        name: "memory",
        measure: () => reader.historyPeaks(waiving),
      });

      const failures = memoryFailures({ measured: peaks, report });
      expect(waiving.length).toBeGreaterThan(0);
      expect(failures, failures.join("\n")).toEqual([]);
    },
    CASE_TIMEOUT_MS,
  );

  /** @scenario "Over 90 days a keyed or joined twin takes no more memory than its plain view, within noise" */
  it(
    "peaks no higher through its twin than as written over 90 days, and is refused only if that is",
    async () => {
      const wide = (await floored()).flatMap(({ view }) =>
        view.dedup.floorKind === "keyed" || view.join !== undefined ? [view] : [],
      );
      const compared = await onceIn({
        phases,
        name: "wide",
        measure: () => reader.widePeaks(wide),
      });

      const failures = wideFailures({ measured: compared, report });
      expect(wide.length).toBeGreaterThan(0);
      expect(failures, failures.join("\n")).toEqual([]);
    },
    CASE_TIMEOUT_MS,
  );

  /** @scenario "A history debt the measurement no longer needs fails, asking for its entry to be deleted" */
  it(
    "fails each debt whose waived metric reads at most 0.05 of the extra history",
    async () => {
      const failures = staleDebtFailures(await measured());

      expect(failures, failures.join("\n")).toEqual([]);
    },
    CASE_TIMEOUT_MS,
  );

  /** @scenario "coding_session_events returns the same rows from the declarations copy once it is marked" */
  it(
    "returns the session events' rows through the marked copy, as view and as twin",
    async () => {
      await measured();
      const view = SESSION_EVENTS;
      const before = await unmarked();
      const plain = windowed({
        view,
        database: harness.names.database,
        tenantId: LONG_HISTORY.fixture.tenantId,
        from: HOUR_FROM,
      });
      const bodies = await reader.bodies(view);

      expect(bodies.map((body) => body.includes(CODING_AGENT_SESSION_DECLARATIONS_TABLE))).toEqual([
        true,
        true,
      ]);
      expect(before?.rows).toBeGreaterThan(0);
      expect(await reader.longAnswer({ view, sql: plain })).toEqual(before);
      expect(await reader.longAnswer({ view, sql: reader.sent(plain) })).toEqual(before);
    },
    CASE_TIMEOUT_MS,
  );
});
