/** Shutdown closing queue staging under a running log request is a warning, not an error. */
import { QueueStagingClosedError } from "@langwatch/group-queue";
import type { LogApi } from "@langwatch/log-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { ErasedTraces } from "../../__tests__/support/erased-traces.fixture.ts";
import { LogErasedTraceService } from "../log-erased-trace.service.ts";
import { LogRequestCollectionService } from "../log-request-collection.service.ts";
import { preparedLog } from "./log-request-collection.fixture.ts";

const captured = vi.hoisted(() => ({ logger: undefined as unknown }));

vi.mock("@langwatch/observability", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createLogger: () => captured.logger,
}));

function collect({ refusal }: { refusal: Error }) {
  const { logger, lines } = createTestLogger();
  captured.logger = logger;
  const service = LogRequestCollectionService.create({
    traces: createApiFixture<TraceApi>({}),
    erasedTraces: LogErasedTraceService.create({ traces: new ErasedTraces().api }),
    logs: createApiFixture<LogApi>({
      prepareCanonicalLogRecords: async () => ({
        accepted: [preparedLog({ correlationSource: "none" })],
        rejectedLogRecords: 0,
        errors: [],
      }),
    }),
    recordLogRecords: () => Promise.reject(refusal),
  });
  const result = service.handleOtlpLogRequest({
    tenantId: "project-1",
    organizationId: "organization-1",
    logRequest: { resourceLogs: [] },
    piiRedactionLevel: "DISABLED",
  });
  return { result, lines };
}

describe("LogRequestCollectionService", () => {
  describe("when shutdown closed queue staging before the batch was sent", () => {
    /** @scenario "A log batch refused at shutdown answers unavailable with a warning" */
    it("answers unavailable so the sender retries, and warns instead of logging an error", async () => {
      const { result, lines } = collect({
        refusal: new QueueStagingClosedError({
          queueName: "{event-sourcing/jobs}",
          operation: "send",
        }),
      });

      await expect(result).resolves.toEqual({
        outcome: "unavailable",
        errorMessage: "failed to record log record",
      });
      expect(lines.filter((line) => line.level >= 50)).toEqual([]);
      expect(lines.findLine("warn", "shutdown closed queue staging")).toMatchObject({
        tenantId: "project-1",
        recordCount: 1,
      });
    });
  });

  describe("when the queue refuses the batch for any other reason", () => {
    /** @scenario "Any other refusal of a log batch stays an error" */
    it("still logs the failure at error", async () => {
      const { result, lines } = collect({ refusal: new Error("redis refused") });

      await expect(result).resolves.toMatchObject({ outcome: "unavailable" });
      expect(lines.findLine("error", "Failed to enqueue canonical log record batch")).toBeDefined();
    });
  });
});
