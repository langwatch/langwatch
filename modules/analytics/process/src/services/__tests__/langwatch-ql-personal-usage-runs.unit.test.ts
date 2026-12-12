/**
 * Every statement a run reading gateway spend sends, the main read, its completeness read and a
 * pass, carries the reader's filter and binds the hidden lists it reads.
 * @see specs/lwql/gateway-personal-usage.feature
 */
import { LangWatchQLUnavailableError } from "@langwatch/analytics-contract";
import type { GatewayApi } from "@langwatch/gateway-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import {
  ADMIT_EVERY_PLACEMENT,
  TEST_RUN_TELEMETRY,
} from "../../app/__tests__/analytics.fixture.ts";
import {
  LangWatchQLExecutorRepository,
  type LangWatchQLExecutionRequest,
  type LangWatchQLExecutionResult,
} from "../../repositories/langwatch-ql-executor.repository.ts";
import { LangWatchQLPersonalUsageService } from "../langwatch-ql-personal-usage.service.ts";
import { LangWatchQLService } from "../langwatch-ql.service.ts";
import { EVERY_CATALOGUE_PERMISSION } from "./lwql-catalogue-access.fixture.ts";

const PROJECT = { id: "project-1", lwqlKey: "key-1" };
const PROTECTIONS = {
  catalogue: EVERY_CATALOGUE_PERMISSION,
  canSeeCosts: true,
  reader: { kind: "member", userId: "usr-carl" },
} as const;
const WINDOW = { start: "2026-02-01T00:00:00.000Z", end: "2026-02-04T00:00:00.000Z" };
const WINDOWED_SQL =
  "SELECT count() AS n FROM analytics.gateway_request_spend " +
  "WHERE OccurredAt >= {dashboard_context_period_start:DateTime} " +
  "AND OccurredAt < {dashboard_context_period_end:DateTime}";
const KEYS_OUT = "NOT has({lwql_hidden_keys:Array(String)}, VirtualKeyId)";
const HIDDEN_KEYS = ["vk-ana", "vk-ben"];

/** The completeness read: a count over the filtered view, inside its own window parameters. */
const COMPLETENESS_READ = new RegExp(
  "^SELECT .*count\\(\\) AS n.* FROM \\(SELECT \\* FROM (analytics\\.)?gateway_request_spend " +
    "WHERE NOT has\\(\\{lwql_hidden_keys:Array\\(String\\)\\}, VirtualKeyId\\)\\) AS \\w+ " +
    "WHERE .*\\{completeness_window_start:DateTime\\}.*\\{completeness_window_end:DateTime\\}",
);

/** Answers every statement with one row, and keeps each request it was sent. */
class RecordingExecutor extends LangWatchQLExecutorRepository {
  readonly requests: LangWatchQLExecutionRequest[] = [];

  execute(request: LangWatchQLExecutionRequest): Promise<LangWatchQLExecutionResult> {
    this.requests.push(request);
    return Promise.resolve({
      columns: [{ name: "n", type: "UInt64" }],
      rows: [{ n: "1" }],
      statistics: { elapsedMs: 1, rowsRead: 1, bytesRead: 1, rowsReturned: 1 },
    });
  }
}

/** The service over a gateway hiding ana's and ben's keys from carl, or failing on `outage`. */
function serviceOver({ outage }: { outage?: Error } = {}) {
  const executor = new RecordingExecutor();
  const gateway = createApiFixture<GatewayApi>({
    getHiddenPersonalUsage: async () => {
      if (outage) throw outage;
      return { seesOthers: false, virtualKeyIds: HIDDEN_KEYS, budgetIds: [] };
    },
  });
  const projects = createApiFixture<ProjectApi>({
    findOrganizationIds: async ({ projectIds }) =>
      projectIds.map((id) => ({ id, organizationId: "org-1" })),
  });
  const service = LangWatchQLService.create({
    personalUsage: LangWatchQLPersonalUsageService.create({ gateway, projects }),
    runTelemetry: TEST_RUN_TELEMETRY,
    placement: ADMIT_EVERY_PLACEMENT,
    executor,
    database: "analytics",
    limits: { maxRows: 100, maxResultBytes: 8_000_000 },
  });
  return { service, executor };
}

describe("LangWatchQLService reading gateway spend for a reader with keys hidden", () => {
  describe("given a windowed statement, so a completeness read follows it", () => {
    /** @scenario "The hidden lists are bound as parameters the caller cannot claim" */
    it("filters the main read and its completeness read, binding the hidden keys", async () => {
      const { service, executor } = serviceOver();

      await service.execute({
        project: PROJECT,
        protections: PROTECTIONS,
        sql: WINDOWED_SQL,
        timeWindow: WINDOW,
      });

      expect(executor.requests).toHaveLength(2);
      const [main, completeness] = executor.requests;
      expect(main?.sql).toContain(KEYS_OUT);
      expect(main?.parameters).toMatchObject({ lwql_hidden_keys: HIDDEN_KEYS });
      expect(completeness?.sql).toMatch(COMPLETENESS_READ);
      expect(completeness?.parameters).toEqual({
        completeness_window_start: "2026-02-01 00:00:00",
        completeness_window_end: "2026-02-04 00:00:00",
        lwql_hidden_keys: HIDDEN_KEYS,
        lwql_reader_user: "usr-carl",
      });
      for (const request of executor.requests) expect(request.sql).not.toContain("vk-ana");
    });
  });

  describe("given a pass", () => {
    /** @scenario "The hidden lists are bound as parameters the caller cannot claim" */
    it("filters the pass's statement and binds the hidden keys", async () => {
      const { service, executor } = serviceOver();

      await service.executePass({
        project: PROJECT,
        protections: PROTECTIONS,
        sql: "SELECT TraceId FROM analytics.gateway_request_spend",
        pass: { kind: "count", limit: 10_001 },
        isInstantEvalsEnabled: false,
      });

      expect(executor.requests).toHaveLength(1);
      expect(executor.requests[0]?.sql).toContain(KEYS_OUT);
      expect(executor.requests[0]?.parameters).toMatchObject({ lwql_hidden_keys: HIDDEN_KEYS });
    });

    /** @scenario "A pass over gateway spend reads only what the run may see" */
    it("refuses the pass and sends nothing when the gateway cannot answer", async () => {
      const { service, executor } = serviceOver({ outage: new Error("gateway unreachable") });

      await expect(
        service.executePass({
          project: PROJECT,
          protections: PROTECTIONS,
          sql: "SELECT TraceId FROM analytics.gateway_request_spend",
          pass: { kind: "count", limit: 10_001 },
          isInstantEvalsEnabled: false,
        }),
      ).rejects.toBeInstanceOf(LangWatchQLUnavailableError);
      expect(executor.requests).toEqual([]);
    });
  });
});
