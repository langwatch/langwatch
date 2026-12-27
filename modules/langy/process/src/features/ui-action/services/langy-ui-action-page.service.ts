import type {
  LangyUiActionRepository,
  PendingUiAction,
} from "../../../repositories/langy-ui-action.repository.ts";
import { UI_ACTION_CLAIM_TTL_SECONDS, type UiActionCompletion } from "./langy-ui-action.service.ts";

const RESULT_TTL_SECONDS = 30;
/** A page result bigger than this is a bug, not a payload. */
const MAX_RESULT_BYTES = 64 * 1024;

/**
 * The page half of the agent-to-page action channel: a tab claiming a published action and
 * reporting its outcome. Spec: specs/langy/langy-ui-actions.feature
 */
export class LangyUiActionPageService {
  static create(deps: { uiActions: LangyUiActionRepository }): LangyUiActionPageService {
    return new LangyUiActionPageService(deps.uiActions);
  }

  private constructor(private readonly uiActions: LangyUiActionRepository) {}

  /**
   * The page asking to execute `actionId`. Only the turn's own user may claim; among their tabs the
   * first caller wins (SET NX), and every other tab, every stream replay, and a tab racing the
   * dispatch's own handover to the backend gets `isClaimed: false` and drops. The winner asking again
   * with the same `attemptId` is told it won, as its first answer can get lost on the way.
   */
  async claim({
    projectId,
    userId,
    conversationId,
    actionId,
    attemptId,
  }: {
    projectId: string;
    userId: string;
    conversationId: string;
    actionId: string;
    attemptId?: string | undefined;
  }): Promise<{ isClaimed: boolean }> {
    if (!(await this.isPinnedTo({ actionId, projectId, conversationId, userId }))) {
      return { isClaimed: false };
    }

    return this.uiActions.claim({
      actionId,
      claimant: userId,
      attemptId,
      ttlSeconds: UI_ACTION_CLAIM_TTL_SECONDS,
    });
  }

  /** The page reporting the claimed action's outcome; refused unless the turn's user claimed it. */
  async complete({
    projectId,
    userId,
    conversationId,
    actionId,
    completion,
  }: {
    projectId: string;
    userId: string;
    conversationId: string;
    actionId: string;
    completion: UiActionCompletion;
  }): Promise<{ isAccepted: boolean }> {
    if (!(await this.isPinnedTo({ actionId, projectId, conversationId, userId }))) {
      return { isAccepted: false };
    }

    if (!(await this.uiActions.isClaimedBy({ actionId, claimant: userId }))) {
      return { isAccepted: false };
    }

    const raw = JSON.stringify(completion);
    // Measure what Redis stores: a string's length counts UTF-16 code units,
    // so a result of multi-byte characters passes a length check at up to
    // three times the ceiling.
    const stored =
      Buffer.byteLength(raw, "utf8") > MAX_RESULT_BYTES
        ? JSON.stringify({ ok: false, errorCode: "result_too_large" } satisfies UiActionCompletion)
        : raw;
    await this.uiActions.pushResult({ actionId, raw: stored, ttlSeconds: RESULT_TTL_SECONDS });
    await this.uiActions.dropPending(actionId);

    return { isAccepted: true };
  }

  /**
   * Whether the pending action belongs to this project, conversation and user. A teammate's tab
   * can follow a shared conversation's turn, but the page actions stay with the turn's own user.
   */
  private async isPinnedTo({
    actionId,
    ...caller
  }: Pick<PendingUiAction, "projectId" | "conversationId" | "userId"> & {
    actionId: string;
  }): Promise<boolean> {
    const read = await this.uiActions.readPending(actionId);
    if (read.kind !== "hit") return false;
    const { pending } = read;
    return (
      pending.projectId === caller.projectId &&
      pending.conversationId === caller.conversationId &&
      pending.userId === caller.userId
    );
  }
}
