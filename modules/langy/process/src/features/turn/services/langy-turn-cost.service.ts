/**
 * Adds a priced model call to the Langy turn that made it (ADR-232 decision 20): one
 * turn_cost_recorded per gateway request, summed by the turn fold.
 * @see modules/langy/specs/langy-turn-cost.feature
 */
import { createLogger } from "@langwatch/observability";

import type { LangyConversationCommands } from "../../../eventing/langy-conversation.commands.ts";
import {
  type LangyPricedSpend,
  langyTurnOfSpend,
  turnCostFactOf,
} from "../../../rules/langy-turn-cost.rules.ts";

const logger = createLogger("langwatch:langy:turn-cost");

type LangyTurnCostMembers = Readonly<{
  turns: {
    turnExists(input: {
      projectId: string;
      conversationId: string;
      turnId: string;
    }): Promise<boolean>;
  };
  commands: Pick<LangyConversationCommands, "recordTurnCost">;
}>;

export class LangyTurnCostService {
  static create(members: LangyTurnCostMembers): LangyTurnCostService {
    return new LangyTurnCostService(members);
  }

  private constructor(private readonly members: LangyTurnCostMembers) {}

  /** Only a turn of the spend's own project is charged, so a forged echo appends nothing. */
  async recordSpend(spend: LangyPricedSpend): Promise<void> {
    for (const turn of langyTurnOfSpend({ spend })) {
      const exists = await this.members.turns.turnExists({ projectId: spend.tenantId, ...turn });
      if (!exists) {
        logger.warn(
          { projectId: spend.tenantId, gatewayRequestId: spend.gateway_request_id },
          "priced call names a Langy turn this project does not hold; its cost is not recorded",
        );
        continue;
      }
      await this.members.commands.recordTurnCost(turnCostFactOf({ spend, turn }));
    }
  }
}
