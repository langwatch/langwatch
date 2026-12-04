/**
 * @vitest-environment node
 * Usage written again under one request id (a retry, a redelivery, a write whose answer was lost)
 * is one ledger row and one debit, through the real spend spine over memory stores.
 */
import { EventSourcing, InMemoryProcessStore } from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import type { GatewayProviderUsage } from "@langwatch/gateway-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { MemoryGatewaySpendEventsRepository } from "../../repositories/memory/memory.gateway-spend-events.repository.ts";
import {
  GatewayInternalProtocolService,
  type GatewayInternalProtocolMembers,
  type GatewaySpendCommandSender,
} from "../../services/gateway-internal-protocol.service.ts";
import type { WriteGatewayDebitsPayload } from "../gateway-debit.intent.ts";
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
  occurredAt: Date.UTC(2026, 0, 15, 10, 0, 0),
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

function spine() {
  const spendEvents = MemoryGatewaySpendEventsRepository.create();
  const debits: WriteGatewayDebitsPayload[] = [];
  const eventing = new EventSourcing({
    eventStore: EventStoreMemory.createForTesting(),
    processStore: InMemoryProcessStore.createForTesting(),
  });
  const adapter = EventingGatewaySpendAdapter.create({
    spendEvents,
    gatewayDebits: {
      name: GATEWAY_DEBITS_PROCESS_NAME,
      applier: GatewayDebitProcess.create({
        debits: {
          write: (payload) => {
            debits.push(payload);
            return Promise.resolve();
          },
        },
      }).processManager(),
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
  return { eventing, service, spendEvents, debits };
}

describe("given a platform call's usage written to the spend spine", () => {
  describe("when the same usage is written again under its request id", () => {
    /** @scenario "A studio workflow's LLM nodes on stored credentials land on the ledger" */
    it("keeps one ledger row and debits its budgets once", async () => {
      const { eventing, service, spendEvents, debits } = spine();

      expect(await service.recordProviderUsage(WORKFLOW_USAGE)).toEqual({ status: "recorded" });
      await vi.waitFor(() => expect(debits).toHaveLength(1));
      expect(await service.recordProviderUsage(WORKFLOW_USAGE)).toEqual({ status: "recorded" });
      expect(await service.recordProviderUsage(WORKFLOW_USAGE)).toEqual({ status: "recorded" });
      await new Promise((settled) => setTimeout(settled, 250));

      expect(debits).toHaveLength(1);
      expect(debits[0]).toMatchObject({
        gateway_request_id: WORKFLOW_USAGE.requestId,
        project_id: PROJECT.id,
        organization_id: "org-1",
        team_id: "team-1",
        cost_nano_usd: 2_500_000,
        status: "confirmed",
      });
      const rows = spendEvents.latestRows();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ gatewayRequestId: WORKFLOW_USAGE.requestId });
      await eventing.close();
    });
  });
});
