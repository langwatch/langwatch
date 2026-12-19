/**
 * Gateway's priced calls reach the Langy turn that made them (ADR-232 decision 20).
 * @see modules/langy/specs/langy-turn-cost.feature
 */
import { gatewaySpendConfirmedEventDataSchema } from "@langwatch/gateway-contract";
import type { LangyApi, LangyTurnCostRecordedEventData } from "@langwatch/langy-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import type { LangyConversationCommands } from "../../../../eventing/langy-conversation.commands.ts";
import type { LangyPricedSpend } from "../../../../rules/langy-turn-cost.rules.ts";
import { LangyTurnCostService } from "../langy-turn-cost.service.ts";

const TURN = { projectId: "project-1", conversationId: "conversation-1", turnId: "turn-1" };

function spend(metadata: string): LangyPricedSpend {
  return gatewaySpendConfirmedEventDataSchema.parse({
    gateway_request_id: "req-1",
    tenantId: TURN.projectId,
    occurred_at: 1_765_000_000_000,
    metadata,
    cost_nano_usd: 1_500_000,
    usage: { input_tokens: 120, output_tokens: 30 },
  });
}

const NAMING_TURN = JSON.stringify({
  call_site: "plan",
  langy_conversation_id: TURN.conversationId,
  langy_turn_id: TURN.turnId,
});

function serviceHolding({ turns }: { turns: (typeof TURN)[] }) {
  const sent: LangyTurnCostRecordedEventData[] = [];
  const service = LangyTurnCostService.create({
    turns: createApiFixture<LangyApi>({
      turnExists: async (input) =>
        turns.some(
          (t) =>
            t.projectId === input.projectId &&
            t.conversationId === input.conversationId &&
            t.turnId === input.turnId,
        ),
    }),
    commands: createApiFixture<LangyConversationCommands>({
      recordTurnCost: async (data) => {
        sent.push(data);
      },
    }),
  });
  return { service, sent };
}

describe("LangyTurnCostService", () => {
  describe("given a priced call whose metadata names a turn of the project", () => {
    /** @scenario "A priced call of the turn records its cost on the turn" */
    it("records the call's cost on that turn", async () => {
      const { service, sent } = serviceHolding({ turns: [TURN] });

      await service.recordSpend(spend(NAMING_TURN));

      expect(sent).toEqual([
        expect.objectContaining({
          tenantId: TURN.projectId,
          conversationId: TURN.conversationId,
          turnId: TURN.turnId,
          gatewayRequestId: "req-1",
          costNanoUsd: 1_500_000,
          costUsd: 0.0015,
          tokens: { input: 120, output: 30 },
        }),
      ]);
    });
  });

  describe("given a priced call that names no turn of the project", () => {
    /** @scenario "A spend that names no Langy turn records nothing" */
    it("records nothing for metadata without a Langy turn", async () => {
      const { service, sent } = serviceHolding({ turns: [TURN] });

      await service.recordSpend(spend(""));
      await service.recordSpend(spend(`{"call_site":"plan"}`));
      await service.recordSpend(spend("not json"));

      expect(sent).toEqual([]);
    });

    /** @scenario "A spend that names no Langy turn records nothing" */
    it("records nothing for a turn this project does not hold", async () => {
      const { service, sent } = serviceHolding({ turns: [] });

      await service.recordSpend(spend(NAMING_TURN));

      expect(sent).toEqual([]);
    });
  });
});
