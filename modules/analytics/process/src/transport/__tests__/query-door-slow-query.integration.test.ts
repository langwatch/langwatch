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
  NOTHING_HIDDEN_PERSONAL_USAGE,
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

function mountDoor({ elapsedMs }: { elapsedMs: number }) {
  const service = LangWatchQLService.create({
    personalUsage: NOTHING_HIDDEN_PERSONAL_USAGE,
    runTelemetry: TEST_RUN_TELEMETRY,
    placement: ADMIT_EVERY_PLACEMENT,
    executor: recordingExecutor({ statistics: { elapsedMs, ...HEAVY_READ } }),
    database: "analytics",
    views: LWQL_VIEW_CATALOG,
    catalog: LWQL_CATALOG,
    stopwatch: () => 0,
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

      expect(note?.message).toContain(
        "Slow query: the database spent 12.4 s on it and read 4.2 GB",
      );
      expect(note?.message).toContain("The likely heavy part: it reads spans.CapturedInput");
      expect(note?.meta).toMatchObject({
        elapsedMs: 12_400,
        heavyColumns: [{ view: "spans", column: "CapturedInput" }],
      });
    });
  });
});
