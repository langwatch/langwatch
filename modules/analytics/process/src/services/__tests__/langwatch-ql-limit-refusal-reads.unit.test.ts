import {
  LangWatchQLUnavailableError,
  QueryMemoryExceededError,
  QueryScanLimitExceededError,
  QueryTimeoutError,
  type LangWatchQLProtections,
} from "@langwatch/analytics-contract";
import { HandledError } from "@langwatch/handled-error";
/**
 * @vitest-environment node
 * A run refused on its memory, scan or time limit says which views it read, how far each
 * window reached, and leads its tips with the hint for the likeliest cause. Catalog names only:
 * never the statement, a literal, a project or a floored twin's name.
 * @see specs/lwql/query-errors.feature
 */
import type * as Observability from "@langwatch/observability";
import { describe, expect, it, vi } from "vitest";

import {
  ADMIT_EVERY_PLACEMENT,
  TEST_RUN_TELEMETRY,
} from "../../app/__tests__/analytics.fixture.ts";
import { GATED_DATASET } from "../../langwatch-ql/__tests__/gatedDatasetFixture.ts";
import { translateClickHouseQueryError } from "../../repositories/clickhouse/clickhouse.query-error-translation.mapper.ts";
import {
  LangWatchQLExecutorRepository,
  type LangWatchQLExecutionRequest,
  type LangWatchQLExecutionResult,
} from "../../repositories/langwatch-ql-executor.repository.ts";
import { LWQL_VIEW_CATALOG } from "../../rules/lwql-view-catalog.rules.ts";
import type { LangWatchQLViewDefinition } from "../langwatch-ql-catalog-shapes.service.ts";
import type { LangWatchQLFlagLookup } from "../langwatch-ql-release-flags.service.ts";
import { LangWatchQLRunTelemetryService } from "../langwatch-ql-run-telemetry.service.ts";
import { LangWatchQLService } from "../langwatch-ql.service.ts";
import { EVERY_CATALOGUE_PERMISSION } from "./lwql-catalogue-access.fixture.ts";

const { lines } = vi.hoisted(() => ({ lines: [] as unknown[][] }));

vi.mock("@langwatch/observability", async (importActual) => {
  const actual = await importActual<typeof Observability>();
  return {
    ...actual,
    createLogger: (name: string) => {
      const real = actual.createLogger(name);
      return new Proxy(real, {
        get: (target, property, receiver) =>
          property === "warn" || property === "error" || property === "info"
            ? (...args: unknown[]) => {
                lines.push(args);
              }
            : Reflect.get(target, property, receiver),
      });
    },
  };
});

const EVERYTHING: LangWatchQLProtections = {
  catalogue: EVERY_CATALOGUE_PERMISSION,
  canSeeCosts: true,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
};

/** A literal only the statement holds, so a refusal that echoes it is caught. */
const LITERAL = "needle-literal-41";
const SERVER_TEXT = `Code: 241. DB::Exception: Memory limit (for query) exceeded. SELECT '${LITERAL}'`;

/** Refuses every statement with `refusal`, keeping each one it was sent. */
class RejectingExecutor extends LangWatchQLExecutorRepository {
  readonly sent: string[] = [];

  constructor(private readonly refusal: () => Error) {
    super();
  }

  execute(request: LangWatchQLExecutionRequest): Promise<LangWatchQLExecutionResult> {
    this.sent.push(request.sql);
    return Promise.reject(this.refusal());
  }
}

async function refusalOf({
  sql,
  refusal = () => new QueryMemoryExceededError({ reasons: [new Error(SERVER_TEXT)] }),
  releaseFlags,
  protections = EVERYTHING,
  views,
}: {
  sql: string;
  refusal?: () => Error;
  releaseFlags?: LangWatchQLFlagLookup;
  protections?: LangWatchQLProtections;
  views?: readonly LangWatchQLViewDefinition[];
}): Promise<HandledError> {
  const service = LangWatchQLService.create({
    runTelemetry: TEST_RUN_TELEMETRY,
    placement: ADMIT_EVERY_PLACEMENT,
    executor: new RejectingExecutor(refusal),
    database: "analytics",
    ...(releaseFlags ? { releaseFlags } : {}),
    ...(views ? { views } : {}),
  });
  const error = await service
    .executeForProjects({
      projects: [{ id: "project-1", lwqlKey: "key-project-1" }],
      protections,
      sql,
    })
    .then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
  if (!(error instanceof HandledError))
    throw new Error(`expected a handled refusal: ${String(error)}`);
  return error;
}

const ONE_DAY = "OccurredAt >= now() - INTERVAL 1 DAY";
const ATTRIBUTE_READ = `SELECT Attributes['laze.agent.name'] AS agent FROM traces WHERE ${ONE_DAY} LIMIT 10`;
/** A PREWHERE bound never reaches the floor rewrite, so LIMIT 1 BY reads the whole history. */
const PREWHERE_ATTRIBUTE_READ = ATTRIBUTE_READ.replace("WHERE", "PREWHERE");

const REWRITE =
  "WHERE OccurredAt >= {dashboard_context_period_start:DateTime} for a widget that follows " +
  "the dashboard's period, or WHERE OccurredAt >= now() - INTERVAL 7 DAY";

/** The first tip per window value, as the table in specs/lwql/query-errors.feature has them. */
const HINTS = {
  none:
    "traces was read with no lower bound on OccurredAt, so it read the project's whole history. " +
    `Add one in the SELECT that reads it: ${REWRITE}.`,
  "not-usable":
    "traces's condition on OccurredAt is one the scan cannot use, so it read the project's whole " +
    `history. Write a bare lower bound: ${REWRITE}.`,
  wide:
    "Reading Attributes of traces is what needed the memory: read fewer of them, or a shorter " +
    "period. For trace totals over a long period, query trace_metrics instead of traces.",
};

describe("given a run refused on its memory limit", () => {
  /** @scenario "A memory refusal names the views it read and leads with the hint for their window" */
  it.each([
    ["none", "SELECT count() AS n FROM traces", HINTS.none, []],
    [
      "not-usable",
      "SELECT count() AS n FROM traces WHERE toDate(OccurredAt) >= today() - 1",
      HINTS["not-usable"],
      [],
    ],
    ["after-dedup", PREWHERE_ATTRIBUTE_READ, HINTS.wide, ["Attributes"]],
  ] as const)(
    "reports a %s read and leads with its hint",
    async (window, sql, hint, wideColumns) => {
      const error = await refusalOf({ sql });

      expect(error).toBeInstanceOf(QueryMemoryExceededError);
      expect(error.code).toBe("query_memory_exceeded");
      expect(error.httpStatus).toBe(422);
      expect(error.retryable).toBe(new QueryMemoryExceededError().retryable);
      expect(error.meta.reads).toEqual([
        { view: "traces", timeColumn: "OccurredAt", window, wideColumns },
      ]);
      expect(error.tips[0]).toBe(hint);
      expect(error.tips.slice(1)).toEqual(new QueryMemoryExceededError().tips);
    },
  );

  /** @scenario "A memory refusal names the views it read and leads with the hint for their window" */
  it("hints a month bound on a rollup whose time column holds a YYYYMM month", async () => {
    const week = "now() - INTERVAL 7 DAY";
    const period = "{dashboard_context_period_start:DateTime}";
    const error = await refusalOf({ sql: "SELECT count() AS n FROM simulation_metric_rollups" });

    expect(error.meta.reads).toEqual([
      {
        view: "simulation_metric_rollups",
        timeColumn: "PartitionMonth",
        isMonth: true,
        window: "none",
        wideColumns: [],
      },
    ]);
    expect(error.tips[0]).toContain(
      `WHERE PartitionMonth >= toYear(${period}) * 100 + toMonth(${period}) for a widget`,
    );
    expect(error.tips[0]).toContain(
      `WHERE PartitionMonth >= toYear(${week}) * 100 + toMonth(${week}).`,
    );
  });

  /** @scenario "A memory refusal names the views it read and leads with the hint for their window" */
  it("reports a bounded traces read as reaching the scan through its keyed floor", async () => {
    const error = await refusalOf({ sql: ATTRIBUTE_READ });

    expect(error.meta.reads).toEqual([
      {
        view: "traces",
        timeColumn: "OccurredAt",
        window: "reaches-scan",
        wideColumns: ["Attributes"],
      },
    ]);
    expect(error.tips[0]).toBe(HINTS.wide);
  });

  /** @scenario "A memory refusal names the views it read and leads with the hint for their window" */
  it("keeps the registry's tips alone when no read has a known cause", async () => {
    const error = await refusalOf({
      sql: `SELECT count() AS n FROM trace_metrics WHERE ${ONE_DAY}`,
    });

    expect(error.meta.reads).toEqual([
      { view: "trace_metrics", timeColumn: "OccurredAt", window: "reaches-scan", wideColumns: [] },
    ]);
    expect(error.tips).toEqual(new QueryMemoryExceededError().tips);
  });

  /** @scenario "A refusal's reads and hint carry no SQL, literal, project or twin name" */
  it("carries no statement, literal, project id, server text or twin name", async () => {
    const error = await refusalOf({
      sql: `SELECT count() AS n FROM traces WHERE TraceId != '${LITERAL}' AND ${ONE_DAY}`,
      releaseFlags: () => Promise.resolve(true),
    });
    const shown = JSON.stringify({ meta: error.meta, tips: error.tips, message: error.message });

    for (const secret of [
      LITERAL,
      "project-1",
      "__floor",
      "SELECT",
      "DB::Exception",
      "analytics.",
    ]) {
      expect(shown).not.toContain(secret);
    }
    expect(error.reasons.map(({ message }) => message)).toEqual([SERVER_TEXT]);
  });

  describe("when the caller may not see the view's time column", () => {
    /**
     * A column is withheld by name across every view, so a captured-input dataset with its own
     * OccurredAt withholds traces' time column from a caller who may not see captured input.
     */
    const withSharedGatedTimeColumn: readonly LangWatchQLViewDefinition[] = [
      ...LWQL_VIEW_CATALOG,
      {
        ...GATED_DATASET,
        columns: [
          ...GATED_DATASET.columns,
          {
            name: "OccurredAt",
            type: "DateTime64(3)",
            description: "When it was said.",
            gates: [],
            sourceColumns: ["OccurredAt"],
          },
        ],
      },
    ];
    const withoutCapturedInput: LangWatchQLProtections = {
      ...EVERYTHING,
      canSeeCapturedInput: false,
    };

    /** @scenario "A limit refusal leaves out a time column the caller may not see" */
    it("leaves the column out of the reads and the leading hint", async () => {
      const error = await refusalOf({
        sql: "SELECT count() AS n FROM traces",
        protections: withoutCapturedInput,
        views: withSharedGatedTimeColumn,
      });

      expect(error.meta.reads).toEqual([{ view: "traces", window: "none", wideColumns: [] }]);
      expect(error.tips[0]).toContain("its time column");
      expect(error.tips[0]).not.toContain("OccurredAt");
    });
  });
});

describe("given a run refused on its scan or time limit", () => {
  /** @scenario "Scan and time refusals carry the same reads" */
  it.each([
    [
      "scan",
      () => new QueryScanLimitExceededError({ reasons: [new Error(SERVER_TEXT)] }),
      QueryScanLimitExceededError,
    ],
    [
      "time",
      () => new QueryTimeoutError(60_000, { reasons: [new Error(SERVER_TEXT)] }),
      QueryTimeoutError,
    ],
  ] as const)(
    "the %s refusal keeps its code and status and gains the reads",
    async (_kind, refusal, type) => {
      const error = await refusalOf({ sql: "SELECT count() AS n FROM traces", refusal });
      const original = refusal();

      expect(error).toBeInstanceOf(type);
      expect(error.code).toBe(original.code);
      expect(error.httpStatus).toBe(original.httpStatus);
      expect(error.retryable).toBe(original.retryable);
      expect(error.meta.reads).toEqual([
        { view: "traces", timeColumn: "OccurredAt", window: "none", wideColumns: [] },
      ]);
      expect(error.tips[0]).toBe(HINTS.none);
    },
  );

  /** @scenario "Scan and time refusals carry the same reads" */
  it("keeps the timeout's own duration", async () => {
    const error = await refusalOf({
      sql: "SELECT count() AS n FROM traces",
      refusal: () => new QueryTimeoutError(42_000),
    });

    expect(error.code).toBe("query_timeout");
    expect(error.meta.durationMs).toBe(42_000);
  });
});

describe("given a timed-out read of a view no filter makes cheaper", () => {
  const timeout = () => new QueryTimeoutError(10_000, { reasons: [new Error(SERVER_TEXT)] });
  const NO_EFFECT = "A time range or a filter on prompt_versions does not make this read shorter: ";

  /** @scenario "A limit refusal on a view no filter makes cheaper says to read fewer columns" */
  it.each([
    [
      "with no condition",
      "SELECT ConfigData FROM prompt_versions LIMIT 10",
      `${NO_EFFECT}read fewer columns, and leave out ConfigData if you can.`,
    ],
    [
      "with a lower bound",
      "SELECT ConfigData FROM prompt_versions WHERE CreatedAt >= now() - INTERVAL 30 DAY LIMIT 10",
      `${NO_EFFECT}read fewer columns, and leave out ConfigData if you can.`,
    ],
    [
      "of no wide column",
      "SELECT count() AS n FROM prompt_versions",
      `${NO_EFFECT}choose only the columns you need.`,
    ],
  ])("gives the one step that helps a read %s, and no other tip", async (_case, sql, hint) => {
    const error = await refusalOf({ sql, refusal: timeout });

    expect(error.code).toBe("query_timeout");
    expect(error.meta.hint).toBe(hint);
    expect(error.meta.ignoresTimeRange).toBe(true);
    expect(error.tips).toEqual([hint]);
  });

  /** @scenario "A limit refusal on a view no filter makes cheaper says to read fewer columns" */
  it("gives it alone on a scan refusal too", async () => {
    const error = await refusalOf({
      sql: "SELECT count() AS n FROM prompt_versions",
      refusal: () => new QueryScanLimitExceededError(),
    });

    expect(error.code).toBe("query_scan_limit_exceeded");
    expect(error.tips).toEqual([`${NO_EFFECT}choose only the columns you need.`]);
  });

  /** @scenario "A limit refusal on a view no filter makes cheaper says to read fewer columns" */
  it("leads the registry's tips with it on a memory refusal, which a filter can help", async () => {
    const error = await refusalOf({ sql: "SELECT count() AS n FROM prompt_versions" });

    expect(error.code).toBe("query_memory_exceeded");
    expect(error.meta.ignoresTimeRange).toBe(true);
    expect(error.tips).toEqual([
      `${NO_EFFECT}choose only the columns you need.`,
      ...new QueryMemoryExceededError().tips,
    ]);
    expect(error.tips).toContainEqual(expect.stringContaining("add a filter"));
  });
});

describe("given any other refusal", () => {
  /** @scenario "A memory refusal names the views it read and leads with the hint for their window" */
  it("passes it through untouched", async () => {
    const original = new LangWatchQLUnavailableError();
    const error = await refusalOf({
      sql: "SELECT count() AS n FROM traces",
      refusal: () => original,
    });

    expect(error).toBe(original);
  });
});

describe("given a memory refusal from the server", () => {
  /** @scenario "A memory refusal is classified from the server's structured code, never its text" */
  it.each([
    [
      "a server-wide (total) limit",
      "Code: 241. DB::Exception: Memory limit (total) exceeded: would use 9.31 GiB",
    ],
    [
      "a per-query limit on a statement that quotes the total-limit text",
      "Code: 241. DB::Exception: Memory limit (for query) exceeded. SELECT 'Memory limit (total) exceeded'",
    ],
  ])("maps %s to query_memory_exceeded at 422, as on main", (_name, message) => {
    const raw = Object.assign(new Error(message), { code: "241", type: "MEMORY_LIMIT_EXCEEDED" });
    const error = translateClickHouseQueryError(raw, 10);

    expect(error).toBeInstanceOf(QueryMemoryExceededError);
    expect((error as QueryMemoryExceededError).httpStatus).toBe(422);
    expect((error as QueryMemoryExceededError).tips).toEqual(new QueryMemoryExceededError().tips);
  });
});

describe("given the failure log line", () => {
  /** @scenario "A limit refusal's log line names the views it read, never its hint or SQL" */
  it("logs the code and each read's view, window and wide columns, never the hint or SQL", () => {
    const telemetry = LangWatchQLRunTelemetryService.create({ queryHashKey: new Uint8Array(32) });
    const reads = [
      { view: "traces", timeColumn: "OccurredAt", window: "none", wideColumns: ["Attributes"] },
    ];
    const hint = HINTS.none;
    const sql = `SELECT '${LITERAL}' AS x FROM traces`;
    lines.length = 0;
    telemetry.recordFailed({
      telemetry: { caller: "dashboard_widget" },
      sql,
      error: new QueryMemoryExceededError({ hint, meta: { reads } }),
      projectIds: ["project-1"],
      target: "shared",
    });

    const [fields] = lines.find((args) => args.at(-1) === "LangWatchQL failed") ?? [];
    expect(fields).toMatchObject({
      code: "query_memory_exceeded",
      reads: [{ view: "traces", window: "none", wideColumns: ["Attributes"] }],
    });
    const logged = JSON.stringify(fields);
    expect(logged).not.toContain(hint);
    expect(logged).not.toContain(LITERAL);
    expect(logged).not.toContain("OccurredAt");
  });
});
