/** @see modules/trace/specs/trace-removal.feature */
import { createTenantId } from "@langwatch/eventing";
import { memoryRedisDouble } from "@langwatch/test-harness/client-doubles/redis";
import { describe, expect, it } from "vitest";

import { GatewaySpendStore } from "../../../eventing/gateway-spend.pipeline.ts";
import { GatewaySpendFoldProjection } from "../../../eventing/gateway-spend.projection.ts";
import { MemoryGatewaySpendEventsRepository } from "../../memory/memory.gateway-spend-events.repository.ts";
import { RedisGatewaySpendFoldCacheRepository } from "../redis.gateway-spend-fold-cache.repository.ts";

const contextOf = (aggregateId: string) => ({
  aggregateId,
  tenantId: createTenantId("project-1"),
});

describe("RedisGatewaySpendFoldCacheRepository", () => {
  describe("when an erasure evicts a request whose row it cleared", () => {
    /** @scenario Replaying the gateway's spend does not bring an erased end user back */
    it("reads the cleared row for the next fold, and keeps other requests cached", async () => {
      const spend = MemoryGatewaySpendEventsRepository.create();
      const cache = RedisGatewaySpendFoldCacheRepository.create({
        redis: memoryRedisDouble(),
        ttlSeconds: 300,
      });
      const store = cache.cached(GatewaySpendStore.create(spend));
      const projection = GatewaySpendFoldProjection.create({ store });
      for (const requestId of ["request-1", "request-kept"]) {
        await store.store({ ...projection.init(), endUserId: "person-1" }, contextOf(requestId));
      }
      const cleared = { tenantId: "project-1", gatewayRequestIds: ["request-1", "request-kept"] };
      await spend.clearCallerData(cleared);
      const endUserOf = async (requestId: string) => {
        const read = await store.get(requestId, contextOf(requestId));
        return read.kind === "folded" ? read.state.endUserId : read.kind;
      };
      expect(await endUserOf("request-1")).toBe("person-1");

      await cache.evict({ tenantId: "project-1", gatewayRequestIds: ["request-1"] });

      expect(await endUserOf("request-1")).toBe("");
      expect(await endUserOf("request-kept")).toBe("person-1");
    });
  });
});
