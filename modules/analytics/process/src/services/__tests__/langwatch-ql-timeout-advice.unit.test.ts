/**
 * @vitest-environment node
 * A timeout's advice fits the database that stopped the run. Driven from the server's own error
 * text through the real executor and service; only the ClickHouse driver is stood in for.
 * @see specs/lwql/query-errors.feature
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { QueryTimeoutError } from "@langwatch/analytics-contract";
import { describe, expect, it, vi } from "vitest";

import {
  ADMIT_EVERY_PLACEMENT,
  TEST_RUN_TELEMETRY,
} from "../../app/__tests__/analytics.fixture.ts";
import { ClickHouseLangWatchQLExecutorRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-executor.repository.ts";
import { LangWatchQLService } from "../langwatch-ql.service.ts";
import { EVERY_CATALOGUE_PERMISSION } from "./lwql-catalogue-access.fixture.ts";

const { queryMock } = vi.hoisted(() => ({ queryMock: vi.fn() }));

vi.mock("@clickhouse/client", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createClient: () => ({ query: queryMock, close: async () => undefined }),
}));

const stoppedByPostgres = () =>
  new Error(
    "std::exception. Code: 1001, type: pqxx::sql_error, e.what() = Failure during '[END COPY]': " +
      "ERROR:  canceling statement due to statement timeout\n (version 25.10.2.65 (official build))",
  );

const stoppedByClickHouse = () =>
  Object.assign(new Error("Timeout exceeded: elapsed 60 seconds, maximum: 60"), {
    code: "159",
    type: "TIMEOUT_EXCEEDED",
  });

const service = LangWatchQLService.create({
  runTelemetry: TEST_RUN_TELEMETRY,
  placement: ADMIT_EVERY_PLACEMENT,
  executor: ClickHouseLangWatchQLExecutorRepository.create({
    connection: {
      url: "http://clickhouse.invalid:8123",
      username: "lwql_reader",
      password: "unused",
      database: "analytics",
      tenantSetting: "custom_api_key_hash",
    },
  }),
  database: "analytics",
});

/** What the caller is told when the server fails `sql` with `failure`. */
async function timeoutOf({
  sql,
  failure,
}: {
  sql: string;
  failure: Error;
}): Promise<QueryTimeoutError> {
  queryMock.mockReset().mockRejectedValue(failure);
  const error: unknown = await service
    .executeForProjects({
      projects: [{ id: "project-1", lwqlKey: "key-project-1" }],
      protections: {
        catalogue: EVERY_CATALOGUE_PERMISSION,
        canSeeCosts: true,
        canSeeCapturedInput: true,
        canSeeCapturedOutput: true,
      },
      sql,
      timeWindow: { start: "2026-12-01T00:00:00.000Z", end: "2026-12-08T00:00:00.000Z" },
      granularitySeconds: 3600,
    })
    .catch((thrown: unknown) => thrown);
  if (error instanceof QueryTimeoutError) return error;
  throw new Error(`expected a timeout: ${String(error)}`);
}

const REGISTRY_TIPS = new QueryTimeoutError(1).tips;
const columnsHint = (view: string) =>
  `A time range or a filter on ${view} does not make this read shorter: ` +
  "choose only the columns you need.";

/** The shipped "changes" query, over prompt_versions, prompts and a bounded trace_metrics. */
function shippedChangesSql(): string {
  const queries: readonly { label: string; sql: string }[] = JSON.parse(
    readFileSync(
      fileURLToPath(
        new URL("../../langwatch-ql/__tests__/fixtures/stock-widget-queries.json", import.meta.url),
      ),
      "utf8",
    ),
  );
  const changes = queries.find(({ label }) => label === "up-errors/changes");
  if (!changes) throw new Error("the up-errors widget ships no changes query");
  return changes.sql;
}

const CHANGES_SQL = shippedChangesSql();
const UNBOUNDED_TRACES_SQL =
  "SELECT count() AS n FROM traces WHERE TraceId IN (SELECT PromptId FROM prompt_versions)";

describe("given a statement over PostgreSQL and ClickHouse tables", () => {
  describe("when PostgreSQL cancels its read", () => {
    /** @scenario "A timeout's advice fits the database that stopped the run" */
    it.each([
      ["with an unbounded traces read", UNBOUNDED_TRACES_SQL],
      ["with a bounded trace_metrics read, as shipped", CHANGES_SQL],
    ])("gives only the PostgreSQL read's hint %s", async (_case, sql) => {
      const error = await timeoutOf({ sql, failure: stoppedByPostgres() });

      expect(error.httpStatus).toBe(504);
      expect(error.meta.hint).toBe(columnsHint("prompt_versions"));
      expect(error.tips).toEqual([columnsHint("prompt_versions")]);
      expect(error.meta.ignoresTimeRange).toBe(true);
    });
  });

  describe("when ClickHouse stops it at its own time limit", () => {
    /** @scenario "A timeout's advice fits the database that stopped the run" */
    it("leads with the bound the traces read lacks, then the registry's tips", async () => {
      const error = await timeoutOf({
        sql: UNBOUNDED_TRACES_SQL,
        failure: stoppedByClickHouse(),
      });

      expect(error.tips[0]).toContain("traces was read with no lower bound on OccurredAt");
      expect(error.tips.slice(1)).toEqual(REGISTRY_TIPS);
      expect(error.meta).not.toHaveProperty("ignoresTimeRange");
    });

    /** @scenario "A timeout's advice fits the database that stopped the run" */
    it("keeps the registry's tips alone when its ClickHouse reads are bounded", async () => {
      const error = await timeoutOf({ sql: CHANGES_SQL, failure: stoppedByClickHouse() });

      expect(error.tips).toEqual(REGISTRY_TIPS);
      expect(error.meta).not.toHaveProperty("hint");
      expect(error.meta).not.toHaveProperty("ignoresTimeRange");
    });
  });
});

describe("given a PostgreSQL table with no time column", () => {
  /** @scenario "A table with no time column is not told to use a time range" */
  it("lists the read and gives no time range advice when PostgreSQL cancels it", async () => {
    const error = await timeoutOf({
      sql: "SELECT count() AS n FROM annotation_queue_scores",
      failure: stoppedByPostgres(),
    });

    expect(error.meta.reads).toEqual([
      { view: "annotation_queue_scores", window: "no-effect", wideColumns: [] },
    ]);
    expect(error.meta.ignoresTimeRange).toBe(true);
    expect(error.tips).toEqual([columnsHint("annotation_queue_scores")]);
  });
});
