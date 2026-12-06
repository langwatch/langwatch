/**
 * A slow run answers `/api/v1/query` with the SLOW_QUERY note, the door the CLI and every
 * outside agent use: the real service behind the mounted door, over an executor reporting a
 * slow, heavy read.
 * @see specs/lwql/slow-queries.feature
 * @vitest-environment node
 */
import { lwqlResultSchema, type LangWatchQLProtections } from "@langwatch/analytics-contract";
import { describe, expect, it } from "vitest";

import {
  ADMIT_EVERY_PLACEMENT,
  recordingExecutor,
  TEST_RUN_TELEMETRY,
} from "../../app/__tests__/analytics.fixture.ts";
import { LWQL_CATALOG, LWQL_VIEW_CATALOG } from "../../rules/lwql-view-catalog.rules.ts";
import { EVERY_CATALOGUE_PERMISSION } from "../../services/__tests__/lwql-catalogue-access.fixture.ts";
import { LangWatchQLService } from "../../services/langwatch-ql.service.ts";
import { mountQueryDoor } from "./query-door.harness.ts";

const PERMITTED: LangWatchQLProtections = {
  catalogue: EVERY_CATALOGUE_PERMISSION,
  canSeeCosts: true,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
};

const HEAVY_READ = { rowsRead: 310_000_000, bytesRead: 4_200_000_000, rowsReturned: 1 };
const LIGHT_READ = { rowsRead: 20_000, bytesRead: 4_000_000, rowsReturned: 1 };

/** A monotonic clock that moves `stepMs` on every read: hydration and judging take that long. */
function steppingStopwatch(stepMs: number): () => number {
  let now = 0;
  return () => (now += stepMs);
}

function mountDoor({
  elapsedMs,
  read = HEAVY_READ,
  stopwatch = () => 0,
}: {
  elapsedMs: number;
  read?: typeof HEAVY_READ;
  stopwatch?: () => number;
}) {
  const service = LangWatchQLService.create({
    runTelemetry: TEST_RUN_TELEMETRY,
    placement: ADMIT_EVERY_PLACEMENT,
    executor: recordingExecutor({ statistics: { elapsedMs, ...read } }),
    database: "analytics",
    views: LWQL_VIEW_CATALOG,
    catalog: LWQL_CATALOG,
    stopwatch,
  });
  return mountQueryDoor({
    tenant: () => ({ id: "project-a", lwqlKey: "lwql-key-a" }),
    service: () => service,
    protections: PERMITTED,
  });
}

const SQL =
  "SELECT SpanName, count() AS n FROM spans " +
  "WHERE StartTime >= toDateTime64('2026-02-16 00:00:00', 3) " +
  "AND match(CapturedInput, 'refund') GROUP BY SpanName";

async function run(door: Parameters<typeof mountDoor>[0]) {
  const response = await mountDoor(door).fetch("/api/v1/query", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sql: SQL }),
  });
  expect(response.status).toBe(200);
  return lwqlResultSchema.parse(await response.json());
}

describe("given the query door over the real service", () => {
  describe("when a statement runs for 12 seconds and reads the captured input", () => {
    /** @scenario "A query that ran past 5 seconds answers with a SLOW_QUERY note on every surface" */
    it("answers with the SLOW_QUERY note naming the time, the read and the heavy column", async () => {
      const result = await run({ elapsedMs: 12_400 });
      const note = result.diagnostics.find((diagnostic) => diagnostic.code === "SLOW_QUERY");

      expect(note?.message).toContain("Slow query: it took 12.4 s and read 4.2 GB");
      expect(note?.message).toContain("The likely heavy part: it reads spans.CapturedInput");
      expect(note?.meta).toMatchObject({
        elapsedMs: 12_400,
        heavyColumns: [{ view: "spans", column: "CapturedInput" }],
      });
    });
  });

  describe("when ClickHouse answered in 200 ms and judging took 8 seconds", () => {
    /** @scenario "Time spent judging eval columns does not make a query slow" */
    it("answers without the SLOW_QUERY note, its elapsed time still counting the judging", async () => {
      const result = await run({
        elapsedMs: 200,
        read: LIGHT_READ,
        stopwatch: steppingStopwatch(8_000),
      });

      expect(result.diagnostics.map((diagnostic) => diagnostic.code)).not.toContain("SLOW_QUERY");
      expect(result.statistics.elapsedMs).toBeGreaterThanOrEqual(8_200);
    });
  });
});
