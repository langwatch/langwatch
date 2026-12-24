import type { LangWatchQLProtections, LangWatchQLViolation } from "@langwatch/analytics-contract";
import { HandledError } from "@langwatch/handled-error";
/**
 * @vitest-environment node
 * `release_lwql_require_time_bound` refuses a read of a view with a history floor whose bound is
 * missing, unusable or seen only after its whole-history read, before anything is sent; off,
 * unanswerable or exempted, the read runs as before.
 * @see specs/lwql/query-errors.feature
 */
import type * as Observability from "@langwatch/observability";
import { describe, expect, it, vi } from "vitest";

import {
  ADMIT_EVERY_PLACEMENT,
  TEST_ACCESS_REFUSALS,
  TEST_RUN_TELEMETRY,
} from "../../app/__tests__/analytics.fixture.ts";
import {
  LangWatchQLExecutorRepository,
  type LangWatchQLExecutionRequest,
  type LangWatchQLExecutionResult,
} from "../../repositories/langwatch-ql-executor.repository.ts";
import type { LangWatchQLFlagLookup } from "../langwatch-ql-release-flags.service.ts";
import { LangWatchQLService } from "../langwatch-ql.service.ts";
import {
  EVERY_CATALOGUE_PERMISSION,
  NO_CATALOGUE_PERMISSION,
} from "./lwql-catalogue-access.fixture.ts";

const { warnings } = vi.hoisted(() => ({ warnings: [] as unknown[][] }));

vi.mock("@langwatch/observability", async (importActual) => {
  const actual = await importActual<typeof Observability>();
  return {
    ...actual,
    createLogger: (name: string) => {
      const real = actual.createLogger(name);
      return new Proxy(real, {
        get: (target, property, receiver) =>
          property === "warn"
            ? (...args: unknown[]) => {
                warnings.push(args);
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

const REQUIRE_ON: LangWatchQLFlagLookup = ({ flag }) =>
  Promise.resolve(flag === "release_lwql_require_time_bound");

/** Answers every statement with one row, keeping each one it was sent. */
class RecordingExecutor extends LangWatchQLExecutorRepository {
  readonly sent: string[] = [];

  execute(request: LangWatchQLExecutionRequest): Promise<LangWatchQLExecutionResult> {
    this.sent.push(request.sql);
    return Promise.resolve({
      columns: [{ name: "n", type: "UInt64" }],
      rows: [{ n: "3" }],
      statistics: { elapsedMs: 1, rowsRead: 3, bytesRead: 0, rowsReturned: 1 },
    });
  }
}

function serviceWith({ releaseFlags }: { releaseFlags?: LangWatchQLFlagLookup }) {
  const executor = new RecordingExecutor();
  const service = LangWatchQLService.create({
    accessRefusals: TEST_ACCESS_REFUSALS,
    runTelemetry: TEST_RUN_TELEMETRY,
    placement: ADMIT_EVERY_PLACEMENT,
    executor,
    database: "analytics",
    ...(releaseFlags ? { releaseFlags } : {}),
  });
  return { service, executor };
}

async function run({
  sql,
  releaseFlags = REQUIRE_ON,
  projectIds = ["project-1"],
  protections = EVERYTHING,
  parameters,
  timeBoundExemption,
}: {
  sql: string;
  releaseFlags?: LangWatchQLFlagLookup;
  projectIds?: readonly string[];
  protections?: LangWatchQLProtections;
  parameters?: Readonly<Record<string, unknown>>;
  timeBoundExemption?: { reason: string };
}) {
  const { service, executor } = serviceWith({ releaseFlags });
  try {
    const result = await service.executeForProjects({
      projects: projectIds.map((id) => ({ id, lwqlKey: `key-${id}` })),
      protections,
      sql,
      ...(parameters ? { parameters } : {}),
      timeWindow: { start: "2026-12-01T00:00:00.000Z", end: "2026-12-08T00:00:00.000Z" },
      ...(timeBoundExemption ? { timeBoundExemption } : {}),
    });
    return { result, error: undefined, sent: executor.sent };
  } catch (error) {
    return { result: undefined, error, sent: executor.sent };
  }
}

function violationsOf(error: unknown): readonly LangWatchQLViolation[] {
  if (!(error instanceof HandledError))
    throw new Error(`expected a handled error: ${String(error)}`);
  return error.meta.violations as readonly LangWatchQLViolation[];
}

/** What the caller receives, without the ids of the span each refusal happened in. */
function wireBody(error: unknown) {
  if (!(error instanceof HandledError))
    throw new Error(`expected a handled error: ${String(error)}`);
  const { traceId: _traceId, spanId: _spanId, ...body } = error.serialize();
  return body;
}

const SEVEN_DAYS = "now() - INTERVAL 7 DAY";

const REFUSED: readonly { name: string; sql: string; view: string; timeColumn: string }[] = [
  {
    name: "no bound",
    sql: "SELECT count() AS n FROM traces",
    view: "traces",
    timeColumn: "OccurredAt",
  },
  {
    name: "an upper bound only",
    sql: "SELECT count() AS n FROM traces WHERE OccurredAt <= now()",
    view: "traces",
    timeColumn: "OccurredAt",
  },
  {
    name: "a bound under a function of the column",
    sql: "SELECT count() AS n FROM traces WHERE toDate(OccurredAt) >= today() - 7",
    view: "traces",
    timeColumn: "OccurredAt",
  },
  {
    name: "a bound on another table's column in a join",
    sql:
      "SELECT count() AS n FROM spans s INNER JOIN traces t ON s.TraceId = t.TraceId " +
      `WHERE s.StartTime >= ${SEVEN_DAYS}`,
    view: "traces",
    timeColumn: "OccurredAt",
  },
  {
    name: "a self-join with one side bounded",
    sql:
      "SELECT count() AS n FROM traces t1 INNER JOIN traces t2 ON t1.TraceId = t2.TraceId " +
      `WHERE t1.OccurredAt >= ${SEVEN_DAYS}`,
    view: "traces",
    timeColumn: "OccurredAt",
  },
  {
    name: "a bound only in the outer query around a subquery that reads the view",
    sql:
      "SELECT count() AS n FROM (SELECT TraceId, OccurredAt FROM traces) AS sub " +
      `WHERE sub.OccurredAt >= ${SEVEN_DAYS}`,
    view: "traces",
    timeColumn: "OccurredAt",
  },
  {
    name: "an unbounded CTE under a bounded outer query",
    sql:
      "WITH recent AS (SELECT TraceId, OccurredAt FROM traces) " +
      `SELECT count() AS n FROM recent WHERE OccurredAt >= ${SEVEN_DAYS}`,
    view: "traces",
    timeColumn: "OccurredAt",
  },
  {
    name: "a bound on one branch of a UNION ALL",
    sql:
      `SELECT count() AS n FROM traces WHERE OccurredAt >= ${SEVEN_DAYS} LIMIT 1 ` +
      "UNION ALL SELECT count() AS n FROM traces LIMIT 1",
    view: "traces",
    timeColumn: "OccurredAt",
  },
  {
    name: "a SELECT alias that shadows the time column",
    sql:
      "SELECT toStartOfDay(OccurredAt) AS OccurredAt, count() AS n FROM traces " +
      `WHERE OccurredAt >= ${SEVEN_DAYS} GROUP BY OccurredAt`,
    view: "traces",
    timeColumn: "OccurredAt",
  },
  {
    name: "a WITH alias that shadows the time column",
    sql: `WITH now() AS OccurredAt SELECT count() AS n FROM traces WHERE OccurredAt >= ${SEVEN_DAYS}`,
    view: "traces",
    timeColumn: "OccurredAt",
  },
  {
    name: "a bound under OR",
    sql: `SELECT count() AS n FROM traces WHERE OccurredAt >= ${SEVEN_DAYS} OR 1 = 1`,
    view: "traces",
    timeColumn: "OccurredAt",
  },
  {
    name: "a bound in HAVING only",
    sql:
      "SELECT TraceId, count() AS n FROM traces GROUP BY TraceId " +
      `HAVING max(OccurredAt) >= ${SEVEN_DAYS}`,
    view: "traces",
    timeColumn: "OccurredAt",
  },
  {
    name: "a key list from a subquery",
    sql:
      "SELECT count() AS n FROM traces WHERE TraceId IN " +
      `(SELECT TraceId FROM trace_metrics WHERE OccurredAt >= ${SEVEN_DAYS})`,
    view: "traces",
    timeColumn: "OccurredAt",
  },
  {
    name:
      "a trace id literal, which does not reach the scan " + "(ADR-006 2026-12-11 amendment (d))",
    sql: "SELECT count() AS n FROM traces WHERE TraceId = 'trace-1'",
    view: "traces",
    timeColumn: "OccurredAt",
  },
  {
    name: "coding session events with no bound",
    sql: "SELECT count() AS n FROM coding_session_events",
    view: "coding_session_events",
    timeColumn: "TimeUnixMs",
  },
];

const ACCEPTED: readonly { name: string; sql: string; parameters?: Record<string, unknown> }[] = [
  {
    name: "a literal bound",
    sql: "SELECT count() AS n FROM traces WHERE OccurredAt >= toDateTime64('2026-12-01 00:00:00', 3)",
  },
  {
    name: "a parameter bound",
    sql: "SELECT count() AS n FROM traces WHERE OccurredAt >= {since:DateTime64(3)}",
    parameters: { since: "2026-12-01 00:00:00.000" },
  },
  {
    name: "now() minus an interval",
    sql: `SELECT count() AS n FROM traces WHERE OccurredAt >= ${SEVEN_DAYS}`,
  },
  {
    name: "subtractDays(now(), N) with >",
    sql: "SELECT count() AS n FROM traces WHERE OccurredAt > subtractDays(now(), 7)",
  },
  {
    name: "a reversed bound",
    sql: `SELECT count() AS n FROM traces WHERE ${SEVEN_DAYS} <= OccurredAt`,
  },
  {
    name: "a bounded CTE read from an unbounded outer query",
    sql:
      `WITH recent AS (SELECT TraceId FROM traces WHERE OccurredAt >= ${SEVEN_DAYS}) ` +
      "SELECT count() AS n FROM recent",
  },
  {
    name: "the board's period parameter in a nested subquery that reads the view",
    sql:
      "SELECT count() AS n FROM (SELECT TraceId FROM traces " +
      "WHERE OccurredAt >= {dashboard_context_period_start:DateTime})",
  },
  {
    name:
      "a session id literal on coding_session_events, which reaches the scan " +
      "(ADR-006 2026-12-11 amendment (d))",
    sql: "SELECT count() AS n FROM coding_session_events WHERE SessionId = 'session-1'",
  },
  {
    name: "a view with no floored twin, read with no bound",
    sql: "SELECT count() AS n FROM trace_metrics_by_minute",
  },
  {
    name: "BETWEEN, which the parser gives as two comparisons",
    sql: `SELECT count() AS n FROM traces WHERE OccurredAt BETWEEN ${SEVEN_DAYS} AND now()`,
  },
];

/** Bounds the floor rewrite cannot carry into traces' twin, so they apply after its dedup. */
const AFTER_DEDUP: readonly { name: string; sql: string }[] = [
  {
    name: "a bound in PREWHERE",
    sql: `SELECT count() AS n FROM traces PREWHERE OccurredAt >= ${SEVEN_DAYS}`,
  },
  {
    name: "a bound on the right side of a LEFT JOIN",
    sql:
      "SELECT count() AS n FROM trace_metrics AS m " +
      "LEFT JOIN traces AS t ON t.TraceId = m.TraceId " +
      `WHERE m.OccurredAt >= ${SEVEN_DAYS} AND t.OccurredAt >= ${SEVEN_DAYS}`,
  },
  {
    name: "a database-qualified bound",
    sql:
      "SELECT count() AS n FROM analytics.traces " +
      `WHERE analytics.traces.OccurredAt >= ${SEVEN_DAYS}`,
  },
  {
    name: "a bound on a qualifier a SELECT alias shares",
    sql: `SELECT 1 AS t FROM traces AS t WHERE t.OccurredAt >= ${SEVEN_DAYS}`,
  },
  {
    name: "a bound on a view whose name a WITH also spells",
    sql:
      `SELECT count() AS n FROM traces WHERE OccurredAt >= ${SEVEN_DAYS} AND TraceId IN ` +
      "(WITH traces AS (SELECT 't-1' AS TraceId) SELECT TraceId FROM traces)",
  },
];

describe("given release_lwql_require_time_bound is on", () => {
  /** @scenario "A bound that reaches a whole-history view only after its whole-history read is refused" */
  it.each(AFTER_DEDUP)("refuses $name, asking for the bound in WHERE", async ({ sql }) => {
    const { error, sent } = await run({ sql });

    const violations = violationsOf(error);

    expect(sent).toEqual([]);
    expect(new Set(violations.map(({ code, view }) => `${code} ${view}`))).toEqual(
      new Set(["TIME_RANGE_REQUIRED traces"]),
    );
    expect(violations).toContainEqual(
      expect.objectContaining({
        timeColumn: "OccurredAt",
        message: "traces applies the bound on OccurredAt only after reading its whole history.",
        hint: expect.stringContaining("Move it into WHERE of the SELECT that reads traces"),
      }),
    );
  });

  /** @scenario "A bound that reaches a whole-history view only after its whole-history read is refused" */
  it.each(AFTER_DEDUP)("runs $name as before while the flag is off", async ({ sql }) => {
    const { error, sent } = await run({ sql, releaseFlags: () => Promise.resolve(false) });

    expect(error).toBeUndefined();
    expect(sent.length).toBeGreaterThan(0);
  });

  /** @scenario "A read of a whole-history view with no usable lower bound is refused before it runs" */
  it.each(REFUSED)(
    "refuses $name, naming the view and sending nothing",
    async ({ sql, view, timeColumn }) => {
      const { error, sent } = await run({ sql });

      expect(sent).toEqual([]);
      expect(error).toBeInstanceOf(HandledError);
      expect((error as HandledError).code).toBe("lwql_not_permitted");
      expect((error as HandledError).httpStatus).toBe(400);
      const violations = violationsOf(error);
      expect(violations.length).toBeGreaterThan(0);
      for (const violation of violations) {
        expect(violation).toMatchObject({ code: "TIME_RANGE_REQUIRED", view, timeColumn });
        expect(violation.hint).toContain(
          `WHERE ${timeColumn} >= {dashboard_context_period_start:DateTime}`,
        );
        expect(violation.hint).toContain(`WHERE ${timeColumn} >= now() - INTERVAL 7 DAY`);
      }
    },
  );

  /** @scenario "A read of a whole-history view with no usable lower bound is refused before it runs" */
  it("gives one violation per unbounded read", async () => {
    const { error } = await run({
      sql: "SELECT count() AS n FROM traces t1 INNER JOIN traces t2 ON t1.TraceId = t2.TraceId",
    });

    expect(violationsOf(error).map(({ code }) => code)).toEqual([
      "TIME_RANGE_REQUIRED",
      "TIME_RANGE_REQUIRED",
    ]);
  });

  /** @scenario "A refused read of a view whose time column is a month is shown a month bound" */
  it("hints a month bound on the rollup's PartitionMonth, which then runs", async () => {
    const week = "now() - INTERVAL 7 DAY";
    const month = `WHERE PartitionMonth >= toYear(${week}) * 100 + toMonth(${week})`;
    const period = "{dashboard_context_period_start:DateTime}";
    const read = "SELECT count() AS n FROM simulation_metric_rollups";
    const { error } = await run({ sql: read });
    const [violation] = violationsOf(error);
    const hinted = await run({ sql: `${read} ${month}` });

    expect(violation).toMatchObject({
      code: "TIME_RANGE_REQUIRED",
      view: "simulation_metric_rollups",
      timeColumn: "PartitionMonth",
    });
    expect(violation?.hint).toContain(
      `WHERE PartitionMonth >= toYear(${period}) * 100 + toMonth(${period})`,
    );
    expect(violation?.hint).toContain(month);
    expect(hinted.error).toBeUndefined();
    expect(hinted.sent.length).toBeGreaterThan(0);
  });

  /** @scenario "Reads with a lower bound the scan can use run as before" */
  it.each(ACCEPTED)("runs $name", async ({ sql, parameters }) => {
    const { error, sent } = await run({ sql, ...(parameters ? { parameters } : {}) });

    expect(error).toBeUndefined();
    // A statement that follows the board's period earns a completeness read after it.
    expect(sent.length).toBeGreaterThan(0);
  });

  /** @scenario "A hidden view stays unnameable, whatever the flag says" */
  it("answers a view the caller cannot see exactly as with the flag off", async () => {
    const protections = { ...EVERYTHING, catalogue: NO_CATALOGUE_PERMISSION };
    const sql = "SELECT count() AS n FROM traces";
    const on = await run({ sql, protections });
    const off = await run({ sql, protections, releaseFlags: () => Promise.resolve(false) });

    expect(violationsOf(on.error).map(({ code }) => code)).toEqual(["TABLE_NOT_ALLOWED"]);
    expect(wireBody(on.error)).toEqual(wireBody(off.error));
    expect(on.sent).toEqual([]);
  });

  /** @scenario "Internal statements with no period run through a named exemption" */
  it("runs a statement the service exempts, with its reason", async () => {
    const { error, sent } = await run({
      sql: "SELECT 1 AS present FROM simulations LIMIT 1",
      timeBoundExemption: { reason: "presence check: no period, so a quiet week is not 'never'" },
    });

    expect(error).toBeUndefined();
    expect(sent).toHaveLength(1);
  });

  /** @scenario "A read of a whole-history view with no usable lower bound is refused before it runs" */
  it("refuses the same statement without the exemption", async () => {
    const { error, sent } = await run({ sql: "SELECT 1 AS present FROM simulations LIMIT 1" });

    expect(violationsOf(error)[0]).toMatchObject({
      code: "TIME_RANGE_REQUIRED",
      view: "simulations",
    });
    expect(sent).toEqual([]);
  });

  /** @scenario "A read of a whole-history view with no usable lower bound is refused before it runs" */
  it("refuses at validateForRun too, before a run starts", async () => {
    const { service } = serviceWith({ releaseFlags: REQUIRE_ON });

    await expect(
      service.validateForRun({
        projectId: "project-1",
        protections: EVERYTHING,
        sql: "SELECT count() AS n FROM traces",
      }),
    ).rejects.toMatchObject({ code: "lwql_not_permitted" });
  });

  /** @scenario "The required window follows release_lwql_require_time_bound for every project a run reads" */
  it("does not ask the flag store for a read that is bounded", async () => {
    const asked: unknown[] = [];
    await run({
      sql: `SELECT count() AS n FROM traces WHERE OccurredAt >= ${SEVEN_DAYS}`,
      releaseFlags: (input) => {
        asked.push(input);
        return Promise.resolve(false);
      },
    });

    expect(asked).not.toContainEqual(
      expect.objectContaining({ flag: "release_lwql_require_time_bound" }),
    );
  });
});

describe("given release_lwql_require_time_bound is off, or cannot be read", () => {
  /** @scenario "The required window follows release_lwql_require_time_bound for every project a run reads" */
  it.each(REFUSED)("runs $name as on main, with UNBOUNDED_TIME_RANGE", async ({ sql }) => {
    const { error, sent, result } = await run({
      sql,
      releaseFlags: () => Promise.resolve(false),
    });

    expect(error).toBeUndefined();
    expect(sent).toHaveLength(1);
    expect(result?.diagnostics.map(({ code }) => code)).toContain("UNBOUNDED_TIME_RANGE");
  });

  /** @scenario "The required window follows release_lwql_require_time_bound for every project a run reads" */
  it("runs as off when no flag lookup is wired, as on main", async () => {
    const { service, executor } = serviceWith({});
    await service.executeForProjects({
      projects: [{ id: "project-1", lwqlKey: "key-project-1" }],
      protections: EVERYTHING,
      sql: "SELECT count() AS n FROM traces",
    });

    expect(executor.sent).toHaveLength(1);
  });

  /** @scenario "The required window follows release_lwql_require_time_bound for every project a run reads" */
  it("runs as off when the flag is off for one project of a fan-out", async () => {
    const { error, sent } = await run({
      sql: "SELECT count() AS n FROM traces",
      projectIds: ["project-1", "project-2"],
      releaseFlags: ({ flag, projectId }) =>
        Promise.resolve(flag === "release_lwql_require_time_bound" && projectId === "project-1"),
    });

    expect(error).toBeUndefined();
    expect(sent).toHaveLength(1);
  });

  /** @scenario "A flag lookup that fails leaves the required window off and warns once" */
  it("runs, answers and warns once when the flag lookup throws", async () => {
    warnings.length = 0;
    const { error, sent, result } = await run({
      sql: "SELECT count() AS n FROM traces",
      releaseFlags: ({ flag }) =>
        flag === "release_lwql_require_time_bound"
          ? Promise.reject(new Error("flag store down"))
          : Promise.resolve(false),
    });

    expect(error).toBeUndefined();
    expect(sent).toHaveLength(1);
    expect(result?.rows).toEqual([{ n: "3" }]);
    expect(warnings.filter((args) => String(args.at(-1)).includes("release flag"))).toHaveLength(1);
  });
});

describe("given a deployment with no LangWatchQL identity and the flag on", () => {
  const unprovisioned = (asked: unknown[]) =>
    LangWatchQLService.create({
      accessRefusals: TEST_ACCESS_REFUSALS,
      runTelemetry: TEST_RUN_TELEMETRY,
      placement: ADMIT_EVERY_PLACEMENT,
      database: "analytics",
      executor: null,
      releaseFlags: (input) => {
        asked.push(input);
        return REQUIRE_ON(input);
      },
    });
  const UNBOUNDED = "SELECT count() AS n FROM traces";

  /** @scenario "A deployment with no LangWatchQL identity answers lwql_unavailable before the required window" */
  it("answers lwql_unavailable for an unbounded read, never asking the flag store", async () => {
    const asked: unknown[] = [];

    await expect(
      unprovisioned(asked).executeForProjects({
        projects: [{ id: "project-1", lwqlKey: "key-project-1" }],
        protections: EVERYTHING,
        sql: UNBOUNDED,
      }),
    ).rejects.toMatchObject({ code: "lwql_unavailable" });
    expect(asked).toEqual([]);
  });

  /** @scenario "A deployment with no LangWatchQL identity answers lwql_unavailable before the required window" */
  it("does not refuse the unbounded read at validateForRun either", async () => {
    const asked: unknown[] = [];

    await expect(
      unprovisioned(asked).validateForRun({
        projectId: "project-1",
        protections: EVERYTHING,
        sql: UNBOUNDED,
      }),
    ).resolves.toBeDefined();
    expect(asked).toEqual([]);
  });
});

describe("given a statement being saved", () => {
  /** The refusal saving `sql` settles with, or undefined when the save may go ahead. */
  async function saveRefusal({
    sql,
    releaseFlags = REQUIRE_ON,
    projectId = "project-1",
    projects,
  }: {
    sql: string;
    releaseFlags?: LangWatchQLFlagLookup;
    projectId?: string;
    projects?: readonly string[];
  }): Promise<unknown> {
    const { service } = serviceWith({ releaseFlags });
    try {
      await service.assertSavedTimeBound({ projectId, projects, sql, protections: EVERYTHING });
      return undefined;
    } catch (error) {
      return error;
    }
  }

  /** @scenario "Saving a statement its run would refuse for want of a time window is refused with the same reason" */
  it.each(REFUSED)(
    "refuses $name with the violations its run gets, while the flag is on",
    async ({ sql }) => {
      const { error: runError } = await run({ sql });
      const saveError = await saveRefusal({ sql });

      expect(saveError).toMatchObject({ code: "lwql_not_permitted", httpStatus: 400 });
      expect(violationsOf(saveError)).toEqual(violationsOf(runError));
    },
  );

  /** @scenario "Saving a statement its run would refuse for want of a time window is refused with the same reason" */
  it("saves an unbounded statement while the flag is off", async () => {
    const sql = "SELECT count() AS n FROM traces";

    expect(await saveRefusal({ sql, releaseFlags: () => Promise.resolve(false) })).toBeUndefined();
  });

  /** @scenario "Saving a statement its run would refuse for want of a time window is refused with the same reason" */
  it("saves an unbounded statement while no flag lookup is wired", async () => {
    const { service } = serviceWith({});

    await expect(
      service.assertSavedTimeBound({
        projectId: "project-1",
        sql: "SELECT count() AS n FROM traces",
        protections: EVERYTHING,
      }),
    ).resolves.toBeUndefined();
  });

  /** @scenario "Saving a statement its run would refuse for want of a time window is refused with the same reason" */
  it("refuses only while the flag is on for every project the run reads", async () => {
    const sql = "SELECT count() AS n FROM traces";
    const onForFirst: LangWatchQLFlagLookup = ({ flag, projectId }) =>
      Promise.resolve(flag === "release_lwql_require_time_bound" && projectId === "project-1");
    const projects = ["project-1", "project-2"];

    expect(await saveRefusal({ sql, releaseFlags: onForFirst, projects })).toBeUndefined();
    expect(await saveRefusal({ sql, projects })).toMatchObject({ code: "lwql_not_permitted" });
  });

  /** @scenario "Saving a statement its run would refuse for want of a time window is refused with the same reason" */
  it("judges a statement that names no projects under its own project's flag", async () => {
    const sql = "SELECT count() AS n FROM traces";
    const onForFirst: LangWatchQLFlagLookup = ({ flag, projectId }) =>
      Promise.resolve(flag === "release_lwql_require_time_bound" && projectId === "project-1");

    expect(
      await saveRefusal({ sql, releaseFlags: onForFirst, projectId: "project-2" }),
    ).toBeUndefined();
    expect(await saveRefusal({ sql, releaseFlags: onForFirst, projects: [] })).toMatchObject({
      code: "lwql_not_permitted",
    });
  });

  /** @scenario "Saving a statement its run would refuse for want of a time window is refused with the same reason" */
  it.each(ACCEPTED)("saves $name, never asking the flag store", async ({ sql }) => {
    const asked: unknown[] = [];

    expect(
      await saveRefusal({
        sql,
        releaseFlags: (input) => {
          asked.push(input);
          return REQUIRE_ON(input);
        },
      }),
    ).toBeUndefined();
    expect(asked).toEqual([]);
  });

  /** @scenario "Saving a statement its run would refuse for want of a time window is refused with the same reason" */
  it("leaves a statement the policy refuses for another reason to its run", async () => {
    expect(await saveRefusal({ sql: "SELECT count() AS n FROM no_such_view" })).toBeUndefined();
    expect(await saveRefusal({ sql: "SELECT count( FROM traces" })).toBeUndefined();
  });
});
