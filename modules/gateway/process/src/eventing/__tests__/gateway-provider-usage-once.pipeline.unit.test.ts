/**
 * @vitest-environment node
 * Usage written again under one request id (a retry, a redelivery, a write whose answer was lost)
 * is one ledger row and one debit, through the real spend spine over memory stores.
 */
import { EventSourcing, InMemoryProcessStore } from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import type {
  GatewayBudgetResolutionTarget,
  GatewayProviderUsage,
  GatewayResolvedBudget,
} from "@langwatch/gateway-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import { GatewayBudgetChangeDedupeService } from "../../features/budget/services/gateway-budget-change-dedupe.service.ts";
import type { GatewayBudgetCrossingService } from "../../features/budget/services/gateway-budget-crossing.service.ts";
import { GatewaySpendDebitService } from "../../features/spend/services/gateway-spend-debit.service.ts";
import { MemoryGatewayBudgetSpendRepository } from "../../repositories/memory/memory.gateway-budget-spend.repository.ts";
import { MemoryGatewayChangeEventsRepository } from "../../repositories/memory/memory.gateway-change-event.repository.ts";
import { MemoryGatewaySpendEventsRepository } from "../../repositories/memory/memory.gateway-spend-events.repository.ts";
import {
  GatewayInternalProtocolService,
  type GatewayInternalProtocolMembers,
  type GatewaySpendCommandSender,
} from "../../services/gateway-internal-protocol.service.ts";
import type { GatewayService } from "../../services/gateway.service.ts";
import { GATEWAY_DEBITS_PROCESS_NAME, GatewayDebitProcess } from "../gateway-debit.process.ts";
import { EventingGatewaySpendAdapter } from "../gateway-spend.pipeline.ts";

const PROJECT = { id: "project-1", team: { id: "team-1", organizationId: "org-1" } };

/** A studio workflow node's usage, under the request id workflow derives from the run. */
const WORKFLOW_USAGE: GatewayProviderUsage = {
  requestId: "workflow:trace-1:wf-1:llm_call:openai/gpt-5-mini",
  projectId: PROJECT.id,
  model: "openai/gpt-5-mini",
  modelProviderId: "mp_openai",
  requestType: "workflow",
  usage: { input_tokens: 1000, output_tokens: 300 },
  durationMs: 450,
  occurredAt: Date.now(),
};

const epoch = Temporal.Instant.fromEpochMilliseconds(0);

/** The project's one monthly budget, which every confirmed workflow call falls under. */
const PROJECT_BUDGET: GatewayResolvedBudget = {
  budget: {
    id: "budget-1",
    organizationId: "org-1",
    scopeType: "PROJECT",
    scopeId: PROJECT.id,
    providerKey: null,
    name: "Project budget",
    description: null,
    window: "MONTH",
    limitUsd: { toString: () => "1000", toFixed: () => "1000.00" },
    onBreach: "WARN",
    timezone: null,
    externalId: null,
    metadata: null,
    spentUsd: { toString: () => "0", toFixed: () => "0.00" },
    currentPeriodStartedAt: epoch,
    resetsAt: epoch,
    lastResetAt: null,
    cycleAnchorAt: null,
    archivedAt: null,
    createdAt: epoch,
    updatedAt: epoch,
    createdById: "usr-1",
    managedByVirtualKeyId: null,
  },
  bucketScopeId: PROJECT.id,
  principalUserId: null,
  groupId: null,
  endUserId: null,
};

/** Budget resolution is gateway's read over its budget rows; one budget stands for them here. */
class OneProjectBudget implements Pick<GatewayService, "resolveApplicableBudgets"> {
  async resolveApplicableBudgets(
    _target: GatewayBudgetResolutionTarget,
  ): Promise<GatewayResolvedBudget[]> {
    return [PROJECT_BUDGET];
  }
}

/** Crossing alerts read and record after the debit; they do not decide how often it lands. */
class NoCrossings implements Pick<GatewayBudgetCrossingService, "detect"> {
  async detect(): Promise<void> {}
}

/** Fails on any member the provider-usage path was not meant to reach. */
function suppliedMembers(
  members: Partial<GatewayInternalProtocolMembers>,
): GatewayInternalProtocolMembers {
  return new Proxy(members as GatewayInternalProtocolMembers, {
    get(target, property) {
      if (property in target) return Reflect.get(target, property);
      throw new Error(`recordProviderUsage reached "${String(property)}", not supplied`);
    },
  });
}

function spine() {
  const spendEvents = MemoryGatewaySpendEventsRepository.create();
  const ledger = MemoryGatewayBudgetSpendRepository.create();
  const processStore = InMemoryProcessStore.createForTesting();
  const eventing = new EventSourcing({
    eventStore: EventStoreMemory.createForTesting(),
    processStore,
  });
  const debits = GatewaySpendDebitService.create({
    budgets: new OneProjectBudget(),
    spend: ledger,
    dedupe: GatewayBudgetChangeDedupeService.create(null),
    changes: MemoryGatewayChangeEventsRepository.create(),
    crossings: new NoCrossings(),
  });
  const adapter = EventingGatewaySpendAdapter.create({
    spendEvents,
    gatewayDebits: {
      name: GATEWAY_DEBITS_PROCESS_NAME,
      applier: GatewayDebitProcess.create({ debits }).processManager(),
    },
  });
  const sender = eventing.register(adapter.buildProcessing()).commands.confirmSpend;
  if (!sender) throw new Error("the spend pipeline registered no confirmSpend command");
  const confirmSpend: GatewaySpendCommandSender = {
    send: (payload) => sender.send(payload as never),
  };
  const service = GatewayInternalProtocolService.create(
    suppliedMembers({
      spend: {
        commands: { confirmSpend },
        rating: { rate: () => ({ costNanoUsd: 2_500_000, rateVersion: "registry@test" }) },
      },
      projects: createApiFixture<ProjectApi>({
        findWithTeam: async () => PROJECT as Awaited<ReturnType<ProjectApi["findWithTeam"]>>,
      }),
    }),
  );
  const debitMessages = () =>
    processStore.findMessagesByRef({
      ref: {
        processName: GATEWAY_DEBITS_PROCESS_NAME,
        projectId: PROJECT.id,
        processKey: WORKFLOW_USAGE.requestId,
      },
    });
  const debitRows = () => ledger.recentEventsForBudget([PROJECT.id], PROJECT_BUDGET.budget.id);
  return { eventing, service, spendEvents, debitMessages, debitRows };
}

describe("given a platform call's usage written to the spend spine", () => {
  describe("when the same usage is written again under its request id", () => {
    /** @scenario "A studio workflow's LLM nodes on stored credentials land on the ledger" */
    it("keeps one ledger row and debits its budget once", async () => {
      const { eventing, service, spendEvents, debitMessages, debitRows } = spine();

      for (let write = 0; write < 3; write++) {
        expect(await service.recordProviderUsage(WORKFLOW_USAGE)).toEqual({ status: "recorded" });
      }
      // Every write has been handled once its send returns; wait for the debit outbox to settle.
      await vi.waitFor(async () => {
        const messages = await debitMessages();
        expect(messages.length).toBeGreaterThan(0);
        expect(messages.every((message) => message.status === "dispatched")).toBe(true);
      });

      expect(await debitMessages()).toHaveLength(1);
      expect(await debitRows()).toEqual([
        expect.objectContaining({
          id: WORKFLOW_USAGE.requestId,
          budgetId: PROJECT_BUDGET.budget.id,
          amountUsd: "0.0025",
          model: WORKFLOW_USAGE.model,
        }),
      ]);
      const rows = spendEvents.latestRows();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ gatewayRequestId: WORKFLOW_USAGE.requestId });
      await eventing.close();
    });
  });
});
