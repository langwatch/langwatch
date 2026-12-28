/** @see modules/gateway/specs/gateway-realtime-session-metering.feature */
import type { GatewayBudgetResource } from "@langwatch/gateway-contract";
import { nowInstant } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { GatewayBudgetUnreportedSessionsService } from "../../features/budget/services/gateway-budget-unreported-sessions.service.ts";
import type { NewGatewayRealtimeSession } from "../../repositories/gateway-realtime-session.repository.ts";
import { MemoryGatewayRealtimeSessionRepository } from "../../repositories/memory/memory.gateway-realtime-session.repository.ts";

const created = nowInstant().subtract({ hours: 24 * 90 });

function budget(fields: Partial<GatewayBudgetResource>): GatewayBudgetResource {
  return {
    id: "budget-1",
    organizationId: "org-1",
    scopeType: "ORGANIZATION",
    scopeId: "org-1",
    window: "TOTAL",
    onBreach: "BLOCK",
    providerKey: null,
    timezone: null,
    cycleAnchorAt: null,
    lastResetAt: null,
    archivedAt: null,
    createdAt: created,
    currentPeriodStartedAt: created,
    resetsAt: created,
    ...fields,
  } as GatewayBudgetResource;
}

/** Three sessions of the organization on two keys and projects, and one of another's. */
async function countOver() {
  const sessions = MemoryGatewayRealtimeSessionRepository.create();
  const book = (id: string, fields: Partial<NewGatewayRealtimeSession>) =>
    sessions.reserve({
      session: {
        id,
        projectId: "project-1",
        organizationId: "org-1",
        virtualKeyId: "key-1",
        modelProviderId: "openai-1",
        vendor: "openai",
        agentId: null,
        model: "gpt-realtime-1.5",
        traceId: null,
        requestedModel: null,
        kind: "realtime",
        metering: "client",
        transcriptionModel: null,
        endUserId: null,
        credentialExpiresAt: null,
        ...fields,
      },
      staleBefore: created,
      closeReason: "expired",
    });
  await book("a", { endUserId: "alice" });
  await book("b", { modelProviderId: "openai-2" });
  await book("c", { projectId: "project-2", virtualKeyId: "key-2" });
  await book("other", { projectId: "project-9", virtualKeyId: "key-9", organizationId: "org-9" });
  const service = GatewayBudgetUnreportedSessionsService.create({
    sessions,
    scopes: {
      listSpendTenantIds: async () => ["project-1", "project-2"],
      listKeyIdsInScope: async ({ scope }) => (scope.scopeId === "team-2" ? ["key-2"] : ["key-1"]),
    },
  });

  return async (fields: Partial<GatewayBudgetResource>) =>
    (await service.findForBudget({ budget: budget(fields) }))?.count ?? null;
}

describe("the unreported voice sessions of a budget", () => {
  /** @scenario "A budget counts the unreported sessions of its own scope" */
  it("counts the sessions its scope covers", async () => {
    const count = await countOver();

    expect(await count({})).toBe(3);
    expect(await count({ scopeType: "PROJECT", scopeId: "project-1" })).toBe(2);
    expect(await count({ scopeType: "VIRTUAL_KEY", scopeId: "key-2" })).toBe(1);
    expect(await count({ scopeType: "TEAM", scopeId: "team-2" })).toBe(1);
    expect(await count({ scopeType: "GROUP", scopeId: "group-1" })).toBe(2);
    expect(await count({ scopeType: "PRINCIPAL", scopeId: "user-1" })).toBe(2);
    expect(await count({ scopeType: "ATTRIBUTED_USER", scopeId: "project-1" })).toBe(1);
  });

  it("counts only the provider it filters on", async () => {
    const count = await countOver();

    expect(await count({ providerKey: "openai-2" })).toBe(1);
  });

  it("states none for an archived budget, or when there are none", async () => {
    const count = await countOver();

    expect(await count({ archivedAt: nowInstant() })).toBeNull();
    expect(await count({ scopeType: "VIRTUAL_KEY", scopeId: "key-3" })).toBeNull();
  });

  it("states none when they cannot be counted", async () => {
    const service = GatewayBudgetUnreportedSessionsService.create({
      sessions: {
        countUnreported: async () => {
          throw new Error("the database is unreachable");
        },
      },
      scopes: { listSpendTenantIds: async () => [], listKeyIdsInScope: async () => [] },
    });

    expect(await service.findForBudget({ budget: budget({}) })).toBeNull();
  });
});
