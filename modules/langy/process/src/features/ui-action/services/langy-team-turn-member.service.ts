import {
  LangyApiIdentityDeniedError,
  type LangyTeamTurn,
  LangyUiTurnInactiveError,
} from "@langwatch/langy-contract";

import type { LangyDeleteConfirmationRepository } from "../../../repositories/langy-delete-confirmation.repository.ts";
import type { LangyTurnHandoffRepository } from "../../../repositories/langy-live-turn.repository.ts";

type LangyTeamTurnMemberDependencies = Readonly<{
  /** Which conversation each turn key was made for. */
  bindings: Pick<LangyDeleteConfirmationRepository, "lookupKeyBinding">;
  handoffs: Pick<LangyTurnHandoffRepository, "read">;
  conversations: {
    findCurrentTurnId(input: { projectId: string; conversationId: string }): Promise<string | null>;
  };
}>;

/**
 * Whom a team conversation's key acts for on a page: the member who sent the turn running now,
 * never who started the conversation. @see specs/langy/langy-ui-actions.feature
 */
export class LangyTeamTurnMemberService {
  static create(deps: LangyTeamTurnMemberDependencies): LangyTeamTurnMemberService {
    return new LangyTeamTurnMemberService(deps);
  }

  private constructor(private readonly deps: LangyTeamTurnMemberDependencies) {}

  /**
   * @throws {LangyApiIdentityDeniedError} when the key is bound to no conversation of this project
   * @throws {LangyUiTurnInactiveError} when no turn runs, so there is no member to act for
   */
  async getMember({
    apiKeyId,
    projectId,
  }: {
    apiKeyId: string;
    projectId: string;
  }): Promise<Readonly<{ userId: string; teamTurn: LangyTeamTurn }>> {
    const bound = await this.deps.bindings.lookupKeyBinding(apiKeyId);
    if (bound.kind !== "hit" || bound.value.projectId !== projectId) {
      throw new LangyApiIdentityDeniedError(
        "langy_api_key_unowned",
        "This team key belongs to no conversation of this project, so there is no member whose page it can act on.",
      );
    }

    const { conversationId } = bound.value;
    const turnId = await this.deps.conversations.findCurrentTurnId({ projectId, conversationId });
    if (!turnId) throw new LangyUiTurnInactiveError();

    const read = await this.deps.handoffs.read({ conversationId, turnId });
    if (read.kind !== "hit" || read.handoff.projectId !== projectId) {
      throw new LangyUiTurnInactiveError();
    }
    return { userId: read.handoff.actorUserId, teamTurn: { conversationId, turnId } };
  }
}
