import {
  isLangyConversationUpdateVisibleToUser,
  isTeamLangyConversationUpdate,
  langyConversationUpdateFrameSchema,
} from "@langwatch/langy-contract";
import { createLogger } from "@langwatch/observability";
import type { PresenceApi } from "@langwatch/presence-contract";
import type { z } from "zod";

import {
  LANGY_TEAM_READ,
  LangyTeamReadGateService,
} from "../../../services/langy-team-read-gate.service.ts";

type Frame = z.infer<typeof langyConversationUpdateFrameSchema>;

/** How long one stream trusts a membership answer: a removed member stops within this. */
export const TEAM_MEMBERSHIP_TTL_MS = 10_000;

const logger = createLogger("langwatch:langy:conversation-update-stream");

type LangyConversationUpdateStreamOptions = {
  /** Asked live for team conversations' frames (ADR-232); absent, no team row exists. */
  teamGate?: Pick<LangyTeamReadGateService, "ask">;
  /** The clock membership answers age by. */
  now?: () => number;
};

export class LangyConversationUpdateStreamService {
  static create(
    options: LangyConversationUpdateStreamOptions = {},
  ): LangyConversationUpdateStreamService {
    return new LangyConversationUpdateStreamService(options);
  }

  private constructor(private readonly options: LangyConversationUpdateStreamOptions) {}

  /** The tenant's freshness frames this user may see, until the signal aborts. */
  async *streamVisibleFrames(input: {
    emitter: ReturnType<PresenceApi["getTenantEmitter"]>;
    projectId: string;
    userId: string;
    signal: AbortSignal | undefined;
  }): AsyncGenerator<Frame> {
    const isTeamMember = this.membershipOf(input);
    for await (const payload of listen({
      emitter: input.emitter,
      event: "langy_conversation_updated",
      signal: input.signal,
    })) {
      const frame = langyConversationUpdateFrameSchema.safeParse(payload);
      if (!frame.success) continue;
      const isTeamFrame = isTeamLangyConversationUpdate(frame.data.event);
      const isMember = isTeamFrame ? await isTeamMember() : false;
      if (
        !isLangyConversationUpdateVisibleToUser({
          eventPayload: frame.data.event,
          userId: input.userId,
          isTeamMember: isMember,
        })
      ) {
        continue;
      }
      yield frame.data;
    }
  }

  /**
   * One stream's membership, re-asked once its answer is older than the TTL, so a busy team does
   * not ask per frame. A failed ask hides that frame only, and is not kept, so the next re-asks.
   */
  private membershipOf({
    projectId,
    userId,
  }: {
    projectId: string;
    userId: string;
  }): () => Promise<boolean> {
    const now = this.options.now ?? Date.now;
    let known: { isMember: boolean; askedAtMs: number } | null = null;
    return async () => {
      const askedAtMs = now();
      if (known && askedAtMs - known.askedAtMs < TEAM_MEMBERSHIP_TTL_MS) return known.isMember;
      try {
        const answer = await LangyTeamReadGateService.answerOf({
          gate: this.options.teamGate,
          projectId,
          userId,
        });
        known = { isMember: answer === LANGY_TEAM_READ.MEMBER, askedAtMs };
        return known.isMember;
      } catch (error) {
        logger.warn({ error, projectId }, "team membership ask failed; hiding the team frame");
        return false;
      }
    };
  }
}

/** Each emission's first argument, until the signal aborts; the listener is always removed. */
async function* listen(input: {
  emitter: ReturnType<PresenceApi["getTenantEmitter"]>;
  event: string;
  signal: AbortSignal | undefined;
}): AsyncGenerator<unknown> {
  const queued: unknown[] = [];
  let wake: (() => void) | null = null;
  const onEvent = (...args: unknown[]) => {
    queued.push(args[0]);
    wake?.();
  };
  const onAbort = () => wake?.();
  input.emitter.on(input.event, onEvent);
  input.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    while (!input.signal?.aborted) {
      const next = queued.shift();
      if (next !== undefined) {
        yield next;
        continue;
      }
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
      wake = null;
    }
  } finally {
    input.emitter.off(input.event, onEvent);
    input.signal?.removeEventListener("abort", onAbort);
  }
}
