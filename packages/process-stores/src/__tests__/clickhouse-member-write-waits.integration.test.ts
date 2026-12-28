/**
 * @vitest-environment node
 * A local HTTP server stands in for a ClickHouse that has no room and ends no delete.
 * Spec: specs/analytics/clickhouse-concurrency-resilience.feature
 */
import { createServer, type Server } from "node:http";

import { ClickHouseMutationRunningError } from "@langwatch/clickhouse-client";
import type { OrganizationMoveState } from "@langwatch/clickhouse-client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildClickHouse } from "../clickhouse-member.ts";

const HOLD_MS = 15_000;
/** The shortest wait of a client of our API is 20 s, and the answer takes a moment as well. */
const ANSWERED_WITHIN_MS = 19_000;
const NO_ROOM =
  "Code: 202. DB::Exception: Too many simultaneous queries for user app. Current: 100, " +
  "maximum: 100. (TOO_MANY_SIMULTANEOUS_QUERIES) (version 26.3.1)";
const TENANT = "project_acme";
const HELD: OrganizationMoveState = {
  organizationId: "org_acme",
  number: 2,
  phase: "held",
  writeDatabase: null,
  writeRole: null,
  recordedLabel: null,
};
const OPENED: OrganizationMoveState = { ...HELD, number: 3, phase: "open" };

/** How a write ended, and how many milliseconds after its call. */
async function ending(write: Promise<void>) {
  const began = performance.now();
  const outcome = await write.then(
    () => "written",
    (error: unknown) => error,
  );
  return { outcome, afterMs: performance.now() - began };
}

describe("given an API process whose organization's writes are held for 15 seconds", () => {
  let server: Server;
  let member: ReturnType<typeof buildClickHouse>;
  let phase: OrganizationMoveState;
  let refusedInserts: number;
  let deletes: number;

  beforeEach(async () => {
    phase = HELD;
    refusedInserts = 0;
    deletes = 0;
    server = createServer((request, response) => {
      let text = decodeURIComponent(request.url ?? "");
      request.on("data", (chunk: Buffer) => (text += chunk.toString()));
      request.on("end", () => {
        response.setHeader("Content-Type", "application/x-ndjson");
        if (text.includes("ALTER TABLE")) deletes += 1;
        if (!text.includes("refused-row")) return response.end();
        refusedInserts += 1;
        response.statusCode = 500;
        response.setHeader("X-ClickHouse-Exception-Code", "202");
        return response.end(NO_ROOM);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("No port was bound.");
    member = buildClickHouse({
      config: {
        url: `http://127.0.0.1:${address.port}/langwatch`,
        stagedRoutes: [
          { organizationId: "org_acme", label: "acme", url: "http://u:p@127.0.0.1:1/langwatch" },
        ],
      },
      directory: {
        organizationForTenant: async () => "org_acme",
        recordedPrivateDataplaneOf: async () => ({ clickhouseLabel: null, s3Label: null }),
      },
      role: "api",
      moveRecords: { read: async () => [phase], report: async () => undefined },
    });
  });

  afterEach(async () => {
    await member.close?.();
    await new Promise((resolve) => server.close(resolve));
  });

  describe("when the server then has no room for an insert and does not end a delete", () => {
    /** @scenario "An insert and a delete of an API process both end before their caller gives up" */
    it("answers both before their caller gives up", { timeout: 60_000 }, async () => {
      const opened = setTimeout(() => (phase = OPENED), HOLD_MS);

      const [insert, erased] = await Promise.all([
        ending(
          member.value.insert({
            tenantId: TENANT,
            table: "event_log",
            rows: [{ TenantId: TENANT, EventId: "refused-row" }],
          }),
        ),
        ending(
          member.value.mutate({
            mutations: [
              {
                tenantId: TENANT,
                table: "stored_spans",
                change: "DELETE",
                where: "TenantId = {tenantId:String} AND TraceId IN {traceIds:Array(String)}",
                params: { tenantId: TENANT, traceIds: ["trace-1"] },
              },
            ],
          }),
        ),
      ]);
      clearTimeout(opened);

      expect(insert.outcome).toMatchObject({
        code: "clickhouse_overloaded",
        httpStatus: 503,
        retryable: true,
      });
      expect(insert.afterMs).toBeGreaterThan(HOLD_MS);
      expect(insert.afterMs).toBeLessThan(ANSWERED_WITHIN_MS);
      expect(refusedInserts).toBeGreaterThan(1);
      expect(erased.outcome).toBeInstanceOf(ClickHouseMutationRunningError);
      expect(erased.afterMs).toBeGreaterThan(HOLD_MS);
      expect(erased.afterMs).toBeLessThan(ANSWERED_WITHIN_MS);
      expect(deletes).toBe(1);
    });
  });
});
