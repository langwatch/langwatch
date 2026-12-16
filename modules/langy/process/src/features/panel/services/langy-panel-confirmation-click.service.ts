import {
  LANGY_CONVERSATION_VISIBILITY,
  type LangyPanelCall,
  type langyContinueConversationInputSchema,
  type langyPanelCreateConversationInputSchema,
} from "@langwatch/langy-contract";

import type { LangyTurnAccessRepository } from "../../../repositories/langy-live-turn.repository.ts";
import type { LangyService } from "../../../services/langy.service.ts";
import type { LangyDeleteConfirmationService } from "../../delete-confirmation/services/langy-delete-confirmation.service.ts";

type LangyPanelConfirmationClickMembers = Readonly<{
  langy: Pick<LangyService, "findByIdVisible">;
  confirmations?: Pick<LangyDeleteConfirmationService, "acceptSelection">;
  /** Who sent a turn, so a team conversation's click counts only for its turn's sender. */
  turnAccess: Pick<LangyTurnAccessRepository, "findTurnSender">;
}>;

/**
 * A click on a confirmation card that the panel sent as the next message. In a private conversation
 * the owner's click counts; in a team conversation, anyone's counts only on a turn they started.
 */
export class LangyPanelConfirmationClickService {
  static create(members: LangyPanelConfirmationClickMembers): LangyPanelConfirmationClickService {
    return new LangyPanelConfirmationClickService(members);
  }

  private constructor(private readonly members: LangyPanelConfirmationClickMembers) {}

  async accept(
    input:
      | LangyPanelCall<typeof langyContinueConversationInputSchema>
      | LangyPanelCall<typeof langyPanelCreateConversationInputSchema>,
  ): Promise<void> {
    const { confirmations } = this.members;
    // Only the person's own latest message can carry their click.
    const last = input.messages.at(-1);
    const parts = last?.role === "user" ? last.parts : undefined;
    if (!confirmations || !input.conversationId || !Array.isArray(parts)) return;
    const conversation = await this.members.langy.findByIdVisible({
      id: input.conversationId,
      projectId: input.projectId,
      userId: input.caller.userId,
    });
    if (!conversation) return;
    const isTeam = conversation.visibility === LANGY_CONVERSATION_VISIBILITY.TEAM;
    if (!conversation.isOwn && !isTeam) return;
    const { projectId } = input;
    const conversationId = input.conversationId;
    const userId = input.caller.userId;
    const mayAnswer = async ({ turnId }: { turnId: string }) =>
      (await this.members.turnAccess.findTurnSender({ projectId, conversationId, turnId })) ===
      userId;

    await confirmations.acceptSelection({
      projectId,
      conversationId,
      userId,
      parts,
      // The starter too: in a team conversation, only a turn's sender answers its cards.
      ...(isTeam ? { mayAnswer } : {}),
    });
  }
}
