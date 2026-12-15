/**
 * The declarations copy's erase sweep: the shape of the deletes a replicated copy accepts.
 * @see modules/coding-agent/specs/session-declarations.feature
 */
import type { QueryRequest } from "@langwatch/clickhouse-client";
import { clickHouseQueryClientDouble } from "@langwatch/test-harness/client-doubles/clickhouse";
import { describe, expect, it } from "vitest";

import { CodingAgentSessionDeclarationsClickHouseRepository } from "../clickhouse.coding-agent-session-declarations.repository.ts";

const BATCH_SIZE = 1000;

type DeletedPair = { TenantId: string; TraceId: string };

function deletedPairs({ tenantId, count }: { tenantId: string; count: number }): DeletedPair[] {
  return Array.from({ length: count }, (_, index) => ({
    TenantId: tenantId,
    TraceId: `${tenantId}-trace-${index}`,
  }));
}

/** A client whose reads answer with the given deleted pairs, recording every command. */
function sweep({ pairs }: { pairs: DeletedPair[] }): {
  repository: CodingAgentSessionDeclarationsClickHouseRepository;
  commands: QueryRequest[];
} {
  const commands: QueryRequest[] = [];
  const clickhouse = clickHouseQueryClientDouble({
    query: async () => ({ rows: pairs }),
    command: async (request: QueryRequest) => {
      commands.push(request);
    },
  });
  return {
    repository: CodingAgentSessionDeclarationsClickHouseRepository.create({ clickhouse }),
    commands,
  };
}

describe("given traces deleted forever in two tenants", () => {
  const pairs = [
    ...deletedPairs({ tenantId: "project-a", count: 2 * BATCH_SIZE + 500 }),
    ...deletedPairs({ tenantId: "project-b", count: 3 }),
  ];

  /** @scenario "The erase sweep deletes by named trace ids, so a replicated copy accepts it" */
  it("deletes each tenant's traces by named ids, with no subquery a replica refuses", async () => {
    const { repository, commands } = sweep({ pairs });

    await repository.eraseDeletedTraces({ target: { key: "shared" } });

    expect(commands.length).toBeGreaterThan(0);
    for (const command of commands) {
      expect(command.sql).toMatch(/^ALTER TABLE coding_agent_session_declarations DELETE /);
      expect(command.sql).not.toMatch(/SELECT/i);
      expect(command.sql).toContain("TenantId = {tenantId:String}");
      expect(command.params?.tenantId).toEqual(expect.any(String));
      expect(command.params?.traceIds).toEqual(expect.any(Array));
    }
  });

  /** @scenario "The erase sweep deletes by named trace ids, so a replicated copy accepts it" */
  it("covers exactly the deleted traces in batches no larger than the batch size", async () => {
    const { repository, commands } = sweep({ pairs });

    await repository.eraseDeletedTraces({ target: { key: "shared" } });

    const erased = commands.flatMap((command) => {
      const traceIds = (command.params?.traceIds ?? []) as string[];
      return traceIds.map((traceId) => ({
        TenantId: command.params?.tenantId as string,
        TraceId: traceId,
      }));
    });
    const byKey = (pair: DeletedPair) => `${pair.TenantId}/${pair.TraceId}`;
    expect(erased.map(byKey).toSorted()).toEqual(pairs.map(byKey).toSorted());
    for (const command of commands) {
      const traceIds = (command.params?.traceIds ?? []) as string[];
      expect(traceIds.length).toBeLessThanOrEqual(BATCH_SIZE);
    }
    expect(commands.filter((command) => command.params?.tenantId === "project-a")).toHaveLength(3);
  });
});

describe("given no traces deleted forever", () => {
  /** @scenario "The erase sweep deletes by named trace ids, so a replicated copy accepts it" */
  it("sends no delete", async () => {
    const { repository, commands } = sweep({ pairs: [] });

    await repository.eraseDeletedTraces({ target: { key: "shared" } });

    expect(commands).toEqual([]);
  });
});
