/**
 * @vitest-environment node
 * Usage written again under one request id (a retry, a redelivery, a write whose answer was lost)
 * is one ledger row and one debit, through the real spend spine over memory stores.
 */
import { EventSourcing, InMemoryProcessStore } from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import {
  nanoUsdToDecimalString,
  spendUsageSchema,
  type GatewayProviderUsage,
} from "@langwatch/gateway-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import {
  memoryBudgetSeed,
  memoryProjectWithTeam,
} from "../../__tests__/support/gateway-memory-seeds.fixture.ts";
import { memoryGatewayService } from "../../__tests__/support/memory.gateway-service.ts";
import { GatewayBudgetChangeDedupeService } from "../../features/budget/services/gateway-budget-change-dedupe.service.ts";
import { GatewayBudgetCrossingService } from "../../features/budget/services/gateway-budget-crossing.service.ts";
import { GatewaySpendDebitService } from "../../features/spend/services/gateway-spend-debit.service.ts";
import { ModelCatalogGatewaySpendRatingService } from "../../features/spend/services/model-catalog-gateway-spend-rating.service.ts";
import { MemoryGatewaySpendEventsRepository } from "../../repositories/memory/memory.gateway-spend-events.repository.ts";
import { MemoryGatewayStore } from "../../repositories/memory/memory.gateway.store.ts";
import { GatewayGovernanceEventsService } from "../../services/gateway-governance-events.service.ts";
import {
  GatewayInternalProtocolService,
  type GatewayInternalProtocolMembers,
  type GatewaySpendCommandSender,
} from "../../services/gateway-internal-protocol.service.ts";
import { GATEWAY_DEBITS_PROCESS_NAME, GatewayDebitProcess } from "../gateway-debit.process.ts";
import { EventingGatewaySpendAdapter } from "../gateway-spend.pipeline.ts";

const PROJECT = memoryProjectWithTeam({
  projectId: "project_01",
  teamId: "team_01",
  organizationId: "org_01",
});

/** The project's one monthly budget, which every confirmed workflow call falls under. */
const PROJECT_BUDGET = memoryBudgetSeed({ scopeId: PROJECT.id });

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

function spine({ usage = WORKFLOW_USAGE }: { usage?: GatewayProviderUsage } = {}) {
  // ProjectApi is another module's contract and project-process has no testing entry.
  const projects = createApiFixture<ProjectApi>({
    findWithTeam: async (id) => (id === PROJECT.id ? PROJECT : null),
    listIdsByOrganization: async () => [PROJECT.id],
  });
  const store = MemoryGatewayStore.create();
  store.budgets.set(PROJECT_BUDGET.id, PROJECT_BUDGET);
  const { service: budgets, repositories } = memoryGatewayService({ store, projects });
  const rating = ModelCatalogGatewaySpendRatingService.create();
  const spendEvents = MemoryGatewaySpendEventsRepository.create();
  const processStore = InMemoryProcessStore.createForTesting();
  const eventing = new EventSourcing({
    eventStore: EventStoreMemory.createForTesting(),
    processStore,
  });
  const debits = GatewaySpendDebitService.create({
    budgets,
    spend: repositories.budgetSpend,
    dedupe: GatewayBudgetChangeDedupeService.create(repositories.budgetChangeDedupe),
    changes: repositories.changeEvents,
    crossings: GatewayBudgetCrossingService.create({
      budgets,
      spend: repositories.budgetSpend,
      facts: GatewayGovernanceEventsService.create({ projects }),
    }),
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
    suppliedMembers({ spend: { commands: { confirmSpend }, rating }, projects }),
  );
  const debitMessages = () =>
    processStore.findMessagesByRef({
      ref: {
        processName: GATEWAY_DEBITS_PROCESS_NAME,
        projectId: PROJECT.id,
        processKey: usage.requestId,
      },
    });
  const debitRows = () =>
    repositories.budgetSpend.recentEventsForBudget([PROJECT.id], PROJECT_BUDGET.id, 10);
  const expectedNanoUsd = rating.rate({
    model: usage.model,
    usage: spendUsageSchema.parse(usage.usage),
  }).costNanoUsd;
  const expectedAmountUsd = nanoUsdToDecimalString(expectedNanoUsd);
  return {
    eventing,
    service,
    spendEvents,
    debitMessages,
    debitRows,
    expectedNanoUsd,
    expectedAmountUsd,
  };
}

describe("given a platform call's usage written to the spend spine", () => {
  describe("when the same usage is written again under its request id", () => {
    /** @scenario "A studio workflow's LLM nodes on stored credentials land on the ledger" */
    it("keeps one ledger row and debits its budget once", async () => {
      const { eventing, service, spendEvents, debitMessages, debitRows, expectedAmountUsd } =
        spine();
      expect(Number(expectedAmountUsd)).toBeGreaterThan(0);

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
          budgetId: PROJECT_BUDGET.id,
          amountUsd: expectedAmountUsd,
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

/** The ids the two hand-off pipelines derive: per evaluation and model, per decision call. */
const HANDED_OFF_USAGES: readonly GatewayProviderUsage[] = [
  {
    ...WORKFLOW_USAGE,
    requestId: "evaluation:eval-1:openai/gpt-5-mini",
    requestType: "evaluation",
  },
  {
    ...WORKFLOW_USAGE,
    requestId: "instant_eval_decision_model:call-1:openai/gpt-5-mini",
    requestType: "instant_eval_decision_model",
  },
];

/** The ledger as a caller sees it when the first write stores its row and the answer is lost. */
function answerLostOnce(service: GatewayInternalProtocolService) {
  let calls = 0;
  return async (usage: GatewayProviderUsage) => {
    const result = await service.recordProviderUsage(usage);
    if (calls++ === 0) throw new Error("socket hang up after the write was stored");
    return result;
  };
}

describe("given a usage write that stored its row but answered the caller with an error", () => {
  describe.each(HANDED_OFF_USAGES)("when the hand-off replays $requestType usage", (usage) => {
    /** @scenario "A usage write stored before its answer was lost is one row when the hand-off replays it" */
    it("keeps one ledger row, counts its cost once and debits its budget once", async () => {
      const { eventing, service, spendEvents, debitMessages, debitRows, ...expected } = spine({
        usage,
      });
      const ledger = answerLostOnce(service);

      await expect(ledger(usage)).rejects.toThrow("socket hang up");
      expect(spendEvents.latestRows()).toHaveLength(1);
      for (let replay = 0; replay < 2; replay++) {
        expect(await ledger(usage)).toEqual({ status: "recorded" });
      }
      const rows = spendEvents.latestRows();
      expect(rows.map((row) => row.gatewayRequestId)).toEqual([usage.requestId]);
      const total = await spendEvents.sumCostNanoUsdByRequestType({
        tenantIds: [PROJECT.id],
        requestType: usage.requestType,
      });
      expect(total).toBe(expected.expectedNanoUsd);
      await vi.waitFor(async () => {
        const messages = await debitMessages();
        expect(messages.length).toBeGreaterThan(0);
        expect(messages.every((message) => message.status === "dispatched")).toBe(true);
      });

      expect(await debitMessages()).toHaveLength(1);
      expect((await debitRows()).map((row) => row.amountUsd)).toEqual([expected.expectedAmountUsd]);
      await eventing.close();
    });
  });
});
