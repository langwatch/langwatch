import { createTenantId } from "@langwatch/eventing";
import { describe, expect, it } from "vitest";

import { MarkErasureTracesCommand, RetryTraceErasureCommand } from "../trace-removal.commands.ts";

const ORGANIZATION = "organization-1";
const REQUEST = "traceerasure_1";
const request = {
  tenantId: ORGANIZATION,
  requestId: REQUEST,
  organizationId: ORGANIZATION,
  requestedByUserId: "user-ana",
};

/** One chunk's marking as the request recorded it. */
function markingOf(chunk: { projectId: string; index: number; tracesFromMs?: number }) {
  const { index, ...rest } = chunk;
  const [event] = new MarkErasureTracesCommand().handle({
    type: MarkErasureTracesCommand.schema.type,
    tenantId: createTenantId(ORGANIZATION),
    aggregateId: REQUEST,
    data: { ...request, ...rest, traceIds: ["trace-1"], chunk: { index } },
  });
  return event;
}

/** The start dates a retry of support-agent's first chunk marks it with. */
async function datesAfterRetry(markings: unknown[]) {
  const command = new RetryTraceErasureCommand({
    priorEvents: async ({ accepts }) => markings.filter((event) => accepts(event)),
  });
  const events = await command.handle({
    type: RetryTraceErasureCommand.schema.type,
    tenantId: createTenantId(ORGANIZATION),
    aggregateId: REQUEST,
    data: {
      ...request,
      retriedByUserId: "user-ana",
      retry: 2,
      chunks: [
        {
          projectId: "support-agent",
          traceIds: ["trace-1"],
          chunk: { index: 0 },
          owners: ["evaluation"],
        },
      ],
    },
  });
  return events
    .filter((event) => event.type === "lw.trace_erasure.traces_marked")
    .map((event) => ("tracesFromMs" in event.data ? event.data.tracesFromMs : undefined));
}

describe("RetryTraceErasureCommand", () => {
  describe("when the chunk was marked without a start date", () => {
    /** @scenario A retry of traces marked without a start date names none */
    it("names none, whatever other chunks and projects were marked with", async () => {
      const dates = await datesAfterRetry([
        markingOf({ projectId: "support-agent", index: 0 }),
        markingOf({ projectId: "support-agent", index: 1, tracesFromMs: 10 }),
        markingOf({ projectId: "triage", index: 0, tracesFromMs: 20 }),
      ]);

      expect(dates).toEqual([undefined]);
    });
  });

  describe("when an earlier retry left the date out", () => {
    it("takes it from the first marking", async () => {
      const dates = await datesAfterRetry([
        markingOf({ projectId: "support-agent", index: 0, tracesFromMs: 30 }),
        markingOf({ projectId: "support-agent", index: 0 }),
      ]);

      expect(dates).toEqual([30]);
    });
  });
});
