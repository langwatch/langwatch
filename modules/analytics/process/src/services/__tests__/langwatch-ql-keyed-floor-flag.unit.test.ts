/**
 * @vitest-environment node
 * A bounded traces read always goes to its keyed floored twin. For evaluations,
 * `release_lwql_keyed_floor_more_views` decides it per run: on only when on for every project
 * the run reads; off, or unanswerable, as written.
 * @see specs/lwql/dedup-floor.feature
 * @see modules/analytics/adrs/006-stock-widget-views-latest-in-order.md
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
import { EVERY_CATALOGUE_PERMISSION } from "./lwql-catalogue-access.fixture.ts";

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

const BOUNDED_TRACES_READ =
  "SELECT count() AS n FROM traces WHERE OccurredAt >= subtractDays(now(), 7) LIMIT 1";
const BOUNDED_EVALUATIONS_READ =
  "SELECT count() AS n FROM evaluations WHERE ScheduledAt >= subtractDays(now(), 7) LIMIT 1";
const MORE_VIEWS_FLAG = "release_lwql_keyed_floor_more_views";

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

async function run({
  releaseFlags,
  projectIds = ["project-1"],
  sql = BOUNDED_TRACES_READ,
}: {
  releaseFlags?: LangWatchQLFlagLookup;
  projectIds?: readonly string[];
  sql?: string;
}) {
  const executor = new RecordingExecutor();
  const service = LangWatchQLService.create({
    accessRefusals: TEST_ACCESS_REFUSALS,
    runTelemetry: TEST_RUN_TELEMETRY,
    placement: ADMIT_EVERY_PLACEMENT,
    executor,
    database: "analytics",
    ...(releaseFlags ? { releaseFlags } : {}),
  });
  const result = await service.executeForProjects({
    projects: projectIds.map((id) => ({ id, lwqlKey: `key-${id}` })),
    protections: {
      catalogue: EVERY_CATALOGUE_PERMISSION,
      canSeeCosts: true,
      canSeeCapturedInput: true,
      canSeeCapturedOutput: true,
    },
    sql,
  });
  return { result, sent: executor.sent };
}

const flagWarnings = () => warnings.filter((args) => String(args.at(-1)).includes("release flag"));

describe("given a bounded traces read", () => {
  /** @scenario "The keyed floor of traces needs no release flag" */
  it("reads the keyed floored twin when no flag lookup is wired", async () => {
    const { result, sent } = await run({});

    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("traces__floor(lwql_floor = ");
    expect(result.rows).toEqual([{ n: "3" }]);
  });

  /** @scenario "The keyed floor of traces needs no release flag" */
  it("reads the keyed twin with every flag off, asking the flag store nothing", async () => {
    const asked: unknown[] = [];
    const { sent } = await run({
      releaseFlags: (input) => {
        asked.push(input);
        return Promise.resolve(false);
      },
    });

    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("traces__floor(lwql_floor = ");
    expect(asked).toEqual([]);
  });

  /** @scenario "The keyed floor of traces needs no release flag" */
  it("reads the keyed floored twin and answers when the flag lookup throws", async () => {
    warnings.length = 0;
    const { result, sent } = await run({
      releaseFlags: () => Promise.reject(new Error("flag store down")),
    });

    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("traces__floor(lwql_floor = ");
    expect(result.rows).toEqual([{ n: "3" }]);
    expect(flagWarnings()).toEqual([]);
  });
});

describe("given a bounded evaluations read", () => {
  /** @scenario "release_lwql_keyed_floor_more_views follows every project a run reads" */
  it("is sent as written when no flag lookup is wired", async () => {
    const { result, sent } = await run({ sql: BOUNDED_EVALUATIONS_READ });

    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toContain("__floor");
    expect(result.rows).toEqual([{ n: "3" }]);
  });

  /** @scenario "release_lwql_keyed_floor_more_views follows every project a run reads" */
  it("is sent as written while the flag is off for the project", async () => {
    const { sent } = await run({
      sql: BOUNDED_EVALUATIONS_READ,
      releaseFlags: () => Promise.resolve(false),
    });

    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toContain("__floor");
  });

  /** @scenario "release_lwql_keyed_floor_more_views follows every project a run reads" */
  it("reads the keyed floored twin when the flag is on for the project", async () => {
    const asked: unknown[] = [];
    const { sent } = await run({
      sql: BOUNDED_EVALUATIONS_READ,
      releaseFlags: (input) => {
        asked.push(input);
        return Promise.resolve(true);
      },
    });

    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("evaluations__floor(lwql_floor = ");
    expect(asked).toContainEqual({ flag: MORE_VIEWS_FLAG, projectId: "project-1" });
  });

  /** @scenario "release_lwql_keyed_floor_more_views follows every project a run reads" */
  it("is sent as written when the flag is off for one project of a fan-out", async () => {
    const { sent } = await run({
      sql: BOUNDED_EVALUATIONS_READ,
      projectIds: ["project-1", "project-2"],
      releaseFlags: ({ projectId }) => Promise.resolve(projectId === "project-1"),
    });

    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toContain("__floor");
  });

  /** @scenario "A flag lookup that fails leaves the keyed floor off and warns once" */
  it("is sent as written, answers, and warns once when the flag lookup throws", async () => {
    warnings.length = 0;
    const { result, sent } = await run({
      sql: BOUNDED_EVALUATIONS_READ,
      releaseFlags: () => Promise.reject(new Error("flag store down")),
    });

    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toContain("__floor");
    expect(result.rows).toEqual([{ n: "3" }]);
    expect(flagWarnings()).toHaveLength(1);
  });

  /** @scenario "release_lwql_keyed_floor_more_views follows every project a run reads" */
  it("does not ask the flag store for a run that reads no view behind the flag", async () => {
    const asked: unknown[] = [];
    const { sent } = await run({
      sql: "SELECT count() AS n FROM trace_metrics WHERE OccurredAt >= subtractDays(now(), 7) LIMIT 1",
      releaseFlags: (input) => {
        asked.push(input);
        return Promise.resolve(true);
      },
    });

    expect(asked).toEqual([]);
    expect(sent[0]).toContain("trace_metrics__floor(lwql_floor = ");
  });
});

describe("given a bounded traces read that follows the board's period", () => {
  /** @scenario "The completeness read follows the run's keyed floor" */
  it.each([
    ["no flag lookup wired", undefined],
    ["every flag off", () => Promise.resolve(false)],
  ] as const)(
    "sends the run and its completeness read to the keyed twin alike with %s",
    async (_case, releaseFlags) => {
      const executor = new RecordingExecutor();
      const service = LangWatchQLService.create({
        accessRefusals: TEST_ACCESS_REFUSALS,
        runTelemetry: TEST_RUN_TELEMETRY,
        placement: ADMIT_EVERY_PLACEMENT,
        executor,
        database: "analytics",
        ...(releaseFlags ? { releaseFlags } : {}),
      });
      await service.executeForProjects({
        projects: [{ id: "project-1", lwqlKey: "key-project-1" }],
        protections: {
          catalogue: EVERY_CATALOGUE_PERMISSION,
          canSeeCosts: true,
          canSeeCapturedInput: true,
          canSeeCapturedOutput: true,
        },
        sql:
          "SELECT count() AS n FROM traces " +
          "WHERE OccurredAt >= {dashboard_context_period_start:DateTime} LIMIT 1",
        timeWindow: { start: "2026-12-01T00:00:00.000Z", end: "2026-12-08T00:00:00.000Z" },
      });

      expect(executor.sent).toHaveLength(2);
      for (const sql of executor.sent) expect(sql).toContain("traces__floor(lwql_floor = ");
    },
  );
});
