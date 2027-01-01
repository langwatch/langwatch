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

import type { EventLogErasureClient } from "../../../tables/event-log-erasure.ts";

const retention = createEventingRetentionConfiguration({ defaultRetentionDays: 49 });

function repositoryWithErasure() {
  const command = vi.fn(async (_request: Record<string, unknown>) => undefined);
  const mutate = vi.fn<EventLogErasureClient["mutate"]>(async () => undefined);
  const sendMutations = vi.fn<EventLogErasureClient["sendMutations"]>(async () => undefined);
  const query = vi.fn(async (_request: Record<string, unknown>) => ({
    rows: [{ name: "event_log_id_index" }],
  }));
  const resolveClient = vi.fn(async (_tenantId: string) => ({ query: vi.fn(), insert: vi.fn() }));
  const repository = EventingClickHouseEventRepository.create({
    resolveClient,
    retention,
    erasureClient: { command, mutate, sendMutations, query },
  });
  const mutations = () => mutate.mock.calls.flatMap(([input]) => input.mutations);
  return { repository, mutations };
}

describe("EventingClickHouseEventRepository.eraseEventRecordsOfAggregates", () => {
  describe("when a pipeline erases its own aggregates", () => {
    /** @scenario "An erase on ClickHouse deletes through the event-log erasure" */
    it("deletes the event log and its id index for that tenant, aggregate type and ids alone", async () => {
      const { repository, mutations } = repositoryWithErasure();

      await repository.eraseEventRecordsOfAggregates({
        tenantId: "project-1",
        aggregateType: "annotation",
        aggregateIds: ["annotation-1", "annotation-2"],
      });

      for (const mutation of mutations()) {
        expect(mutation).toEqual({
          tenantId: "project-1",
          table: expect.any(String),
          change: "DELETE",
          where:
            "TenantId = {tenantId:String} AND AggregateType = {aggregateType:String} " +
            "AND AggregateId IN {aggregateIds:Array(String)}",
          params: {
            tenantId: "project-1",
            aggregateType: "annotation",
            aggregateIds: ["annotation-1", "annotation-2"],
          },
        });
      }
      expect(mutations().map(({ table }) => table)).toEqual(["event_log", "event_log_id_index"]);
    });

    /** @scenario "A trace-scoped erase on ClickHouse deletes through the event-log trace erasure" */
    it("deletes only the event log rows naming the traces, leaving the id index", async () => {
      const { repository, mutations } = repositoryWithErasure();

      await repository.eraseEventRecordsOfAggregates({
        tenantId: "project-1",
        aggregateType: "coding_agent_session",
        aggregateIds: ["session-1"],
        traceIdPath: ["traceId"],
        traceIds: ["trace-1"],
      });

      expect(mutations()).toHaveLength(1);
      const [mutation] = mutations();
      expect(mutation).toMatchObject({
        table: "event_log",
        params: {
          tenantId: "project-1",
          aggregateType: "coding_agent_session",
          aggregateIds: ["session-1"],
          traceIds: ["trace-1"],
          path0: "traceId",
        },
      });
      expect(mutation?.where).toContain(
        "AND JSONExtractString(EventPayload, {path0:String}) IN {traceIds:Array(String)}",
      );
    });

    it("erases nothing for a trace scope naming no traces", async () => {
      const { repository, mutations } = repositoryWithErasure();

      await repository.eraseEventRecordsOfAggregates({
        tenantId: "project-1",
        aggregateType: "coding_agent_session",
        aggregateIds: ["session-1"],
        traceIdPath: ["traceId"],
        traceIds: [],
      });

      expect(mutations()).toEqual([]);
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
