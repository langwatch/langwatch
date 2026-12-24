/**
 * @vitest-environment node
 *
 * Spec: packages/eventing/specs/own-event-store.feature
 */
import {
  createEventingRetentionConfiguration,
  EventingClickHouseEventRepository,
} from "@langwatch/eventing/server";
import { describe, expect, it, vi } from "vitest";

const retention = createEventingRetentionConfiguration({ defaultRetentionDays: 49 });

function repositoryWithErasure() {
  const command = vi.fn(async (_request: Record<string, unknown>) => undefined);
  const query = vi.fn(async (_request: Record<string, unknown>) => ({
    rows: [{ name: "event_log_id_index" }],
  }));
  const resolveClient = vi.fn(async (_tenantId: string) => ({ query: vi.fn(), insert: vi.fn() }));
  const repository = EventingClickHouseEventRepository.create({
    resolveClient,
    retention,
    erasureClient: { command, query },
  });
  return { repository, command };
}

describe("EventingClickHouseEventRepository.eraseEventRecordsOfAggregates", () => {
  describe("when a pipeline erases its own aggregates", () => {
    /** @scenario "An erase on ClickHouse deletes through the event-log erasure" */
    it("deletes the event log and its id index for that tenant, aggregate type and ids alone", async () => {
      const { repository, command } = repositoryWithErasure();

      await repository.eraseEventRecordsOfAggregates({
        tenantId: "project-1",
        aggregateType: "annotation",
        aggregateIds: ["annotation-1", "annotation-2"],
      });

      expect(command).toHaveBeenCalledTimes(2);
      for (const [request] of command.mock.calls) {
        expect(String(request.sql)).toContain(
          "DELETE WHERE TenantId = {tenantId:String} AND AggregateType = {aggregateType:String} " +
            "AND AggregateId IN {aggregateIds:Array(String)}",
        );
        expect(request).toMatchObject({
          tenantId: "project-1",
          params: {
            tenantId: "project-1",
            aggregateType: "annotation",
            aggregateIds: ["annotation-1", "annotation-2"],
          },
        });
      }
      expect(command.mock.calls.map(([request]) => request.table)).toEqual([
        "event_log",
        "event_log_id_index",
      ]);
    });

    /** @scenario "A trace-scoped erase on ClickHouse deletes through the event-log trace erasure" */
    it("deletes only the event log rows naming the traces, leaving the id index", async () => {
      const { repository, command } = repositoryWithErasure();

      await repository.eraseEventRecordsOfAggregates({
        tenantId: "project-1",
        aggregateType: "coding_agent_session",
        aggregateIds: ["session-1"],
        traceIdPath: ["traceId"],
        traceIds: ["trace-1"],
      });

      expect(command).toHaveBeenCalledTimes(1);
      const request = command.mock.calls[0]?.[0];
      expect(request).toMatchObject({
        table: "event_log",
        params: {
          tenantId: "project-1",
          aggregateType: "coding_agent_session",
          aggregateIds: ["session-1"],
          traceIds: ["trace-1"],
          path0: "traceId",
        },
      });
      expect(String(request?.sql)).toContain(
        "AND JSONExtractString(EventPayload, {path0:String}) IN {traceIds:Array(String)}",
      );
    });

    it("erases nothing for a trace scope naming no traces", async () => {
      const { repository, command } = repositoryWithErasure();

      await repository.eraseEventRecordsOfAggregates({
        tenantId: "project-1",
        aggregateType: "coding_agent_session",
        aggregateIds: ["session-1"],
        traceIdPath: ["traceId"],
        traceIds: [],
      });

      expect(command).not.toHaveBeenCalled();
    });

    it("refuses by name when composed without an erasure client", async () => {
      const repository = EventingClickHouseEventRepository.create({
        resolveClient: async () => ({ query: vi.fn(), insert: vi.fn() }),
        retention,
      });

      await expect(
        repository.eraseEventRecordsOfAggregates({
          tenantId: "project-1",
          aggregateType: "annotation",
          aggregateIds: ["annotation-1"],
        }),
      ).rejects.toMatchObject({ name: "ConfigurationError" });
    });
  });
});
