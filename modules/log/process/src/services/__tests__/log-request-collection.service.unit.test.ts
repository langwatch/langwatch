import type {
  CanonicalLogRecord,
  LogApi,
  PreparedCanonicalLogRecord,
} from "@langwatch/log-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { LogTraceContribution, TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { ErasedTraces } from "../../__tests__/support/erased-traces.fixture.ts";
import { LogErasedTraceService } from "../log-erased-trace.service.ts";
import { LogRequestCollectionService } from "../log-request-collection.service.ts";
import { preparedLog } from "./log-request-collection.fixture.ts";

function collect(options: {
  accepted: PreparedCanonicalLogRecord[];
  recordFails?: boolean;
  preparationFails?: boolean;
  contributionFails?: boolean;
  truncated?: boolean;
  outputDeclared?: boolean;
  erasedTraces?: ErasedTraces;
}) {
  const recorded: CanonicalLogRecord[][] = [];
  const contributed: LogTraceContribution[][] = [];
  const logs = createApiFixture<LogApi>({
    prepareCanonicalLogRecords: async () => {
      if (options.preparationFails) throw new Error("privacy-policy.internal refused");

      return {
        accepted: options.accepted,
        rejectedLogRecords: 1,
        errors: ["log record 2: missing body"],
      };
    },
  });
  const traces = createApiFixture<TraceApi>({
    canonicalizeLogRecord: () => ({
      attributes: { "gen_ai.system": "spring-ai" },
      appliedRules: [],
    }),
    extractLogRecordIO: () => ({
      input: "prompt",
      output: options.outputDeclared ? "posted reply" : null,
      outputDeclared: options.outputDeclared ?? false,
      truncated: options.truncated ?? false,
    }),
    recordLogContributions: async (data) => {
      if (options.contributionFails) throw new Error("trace queue down");
      contributed.push([...data]);
    },
  });
  const service = LogRequestCollectionService.create({
    traces,
    logs,
    erasedTraces: LogErasedTraceService.create({
      traces: (options.erasedTraces ?? new ErasedTraces()).api,
    }),
    recordLogRecords: async (records) => {
      if (options.recordFails) throw new Error("clickhouse-internal.example:9000 refused");
      recorded.push(records);
    },
  });
  const result = service.handleOtlpLogRequest({
    tenantId: "project-1",
    organizationId: "organization-1",
    logRequest: { resourceLogs: [] },
    piiRedactionLevel: "DISABLED",
  });
  return { result, recorded, contributed };
}

describe("LogRequestCollectionService", () => {
  describe("given a canonical log carrying no valid correlation ids", () => {
    /** @scenario "An uncorrelated log does not call Trace" */
    it("records the log and sends Trace nothing", async () => {
      const { result, recorded, contributed } = collect({
        accepted: [preparedLog({ correlationSource: "none" })],
      });

      await expect(result).resolves.toMatchObject({ outcome: "collected", acceptedLogRecords: 1 });
      expect(recorded).toHaveLength(1);
      expect(contributed).toEqual([]);
    });
  });

  describe("given a log correlated to a span", () => {
    /** @scenario "A correlated log contributes to Trace without sharing ownership" */
    it("records the canonical log then sends Trace one compact contribution batch", async () => {
      const { result, recorded, contributed } = collect({ accepted: [preparedLog({})] });

      await expect(result).resolves.toEqual({
        outcome: "collected",
        acceptedLogRecords: 1,
        rejectedLogRecords: 1,
        errorMessage: "log record 2: missing body",
      });
      expect(recorded).toHaveLength(1);
      expect(contributed).toHaveLength(1);
      expect(contributed[0]?.[0]).toMatchObject({
        tenantId: "project-1",
        traceId: "trace-1",
        spanId: "span-1",
        correlationSource: "wire",
        input: "prompt",
        liftedAttributes: { "gen_ai.system": "spring-ai" },
      });
    });

    /** @scenario "Trace contribution is best effort" */
    it("keeps the log accepted when its contribution cannot be queued", async () => {
      const { result } = collect({ accepted: [preparedLog({})], contributionFails: true });

      await expect(result).resolves.toMatchObject({ outcome: "collected", acceptedLogRecords: 1 });
    });

    it("marks the contribution when Trace cut its input or output to the preview", async () => {
      const { result, contributed } = collect({ accepted: [preparedLog({})], truncated: true });

      await result;
      expect(contributed[0]?.[0]?.liftedAttributes["langwatch.reserved.log_io_truncated"]).toBe(
        true,
      );
    });

    /** @scenario A declared output is kept over the agent's later closing text */
    it("carries a declared output to Trace as declared", async () => {
      const { result, contributed } = collect({
        accepted: [preparedLog({})],
        outputDeclared: true,
      });

      await result;
      expect(contributed[0]?.[0]).toMatchObject({ output: "posted reply", outputDeclared: true });
    });
  });

  describe("given a trace deleted forever", () => {
    const erasedTraces = new ErasedTraces();
    erasedTraces.deleteForever({ projectId: "project-1", traceId: "trace-1" });
    const named = ({ correlated, wire }: { correlated: string; wire: string }) => {
      const prepared = preparedLog({ prompt: "personal data" });
      return {
        ...prepared,
        record: { ...prepared.record, correlationTraceId: correlated, wireTraceId: wire },
      };
    };

    /** @scenario A log record that arrives after its trace was deleted is dropped */
    it.each([
      ["was correlated to it", { correlated: "trace-1", wire: "" }],
      ["names it on the wire", { correlated: "trace-2", wire: "trace-1" }],
    ])("drops a record that %s, and answers the sender as accepted", async (_, traces) => {
      const other = named({ correlated: "trace-2", wire: "trace-2" });
      const { result, recorded, contributed } = collect({
        accepted: [named(traces), other],
        erasedTraces,
      });

      await expect(result).resolves.toMatchObject({ outcome: "collected", acceptedLogRecords: 2 });
      expect(recorded).toEqual([[other.record]]);
      expect(contributed.flat().map(({ traceId }) => traceId)).toEqual(["trace-2"]);
    });
  });

  // A logs-only agent's trace has no span to name its service, so the drawer would hide Terminal.
  describe("given a coding agent's log correlated to a trace", () => {
    it("names the agent's service on the contribution", async () => {
      const { result, contributed } = collect({
        accepted: [
          preparedLog({ providerKind: "grok", resourceAttributes: { "service.name": "grok-cli" } }),
        ],
      });

      await result;
      expect(contributed[0]?.[0]?.liftedAttributes["service.name"]).toBe("grok-cli");
    });

    it("leaves an application log's service to its spans", async () => {
      const { result, contributed } = collect({
        accepted: [
          preparedLog({
            providerKind: "generic",
            resourceAttributes: { "service.name": "checkout" },
          }),
        ],
      });

      await result;
      expect(contributed[0]?.[0]?.liftedAttributes).not.toHaveProperty("service.name");
    });
  });

  describe("given a log-only coding agent's record, its origin stamped by the receiver", () => {
    /** @scenario "A Grok trace's origin is Coding Agent" */
    it("carries the resource's origin to the trace, which has no span to carry it", async () => {
      const { result, contributed } = collect({
        accepted: [
          preparedLog({
            correlationSource: "grok_synthesized",
            resourceAttributes: { "service.name": "grok-cli", "langwatch.origin": "coding_agent" },
          }),
        ],
      });

      await result;
      expect(contributed[0]?.[0]?.liftedAttributes["langwatch.origin"]).toBe("coding_agent");
    });

    it("adds no origin when the resource names none", async () => {
      const { result, contributed } = collect({ accepted: [preparedLog({})] });

      await result;
      expect(contributed[0]?.[0]?.liftedAttributes).not.toHaveProperty("langwatch.origin");
    });
  });

  describe("when the records cannot be prepared", () => {
    /** @scenario "A log request whose drop rules cannot be read is refused whole" */
    it("answers unavailable without naming the cause, and stores nothing", async () => {
      const { result, recorded, contributed } = collect({
        accepted: [preparedLog({})],
        preparationFails: true,
      });

      await expect(result).resolves.toEqual({
        outcome: "unavailable",
        errorMessage: "failed to prepare log records",
      });
      expect(recorded).toEqual([]);
      expect(contributed).toEqual([]);
    });
  });

  describe("when the canonical batch cannot be recorded", () => {
    it("answers unavailable without naming the storage, and contributes nothing", async () => {
      const { result, contributed } = collect({ accepted: [preparedLog({})], recordFails: true });

      await expect(result).resolves.toEqual({
        outcome: "unavailable",
        errorMessage: "failed to record log record",
      });
      expect(contributed).toEqual([]);
    });
  });
});
