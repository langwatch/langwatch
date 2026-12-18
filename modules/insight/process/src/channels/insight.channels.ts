/**
 * A card's click or comment, posted to Langy (not insight's) as the clicker. The live tier is a
 * stub until Langy posts as a member (langwatch/langwatch#10603), then it binds `LangyApi`.
 * @see modules/insight/specs/insight-feed-card-actions.feature
 */

import {
  type INSIGHT_LANGY_POST_STATUSES,
  InsightLangyUnavailableError,
} from "@langwatch/insight-contract";

/** One message to Langy, as the person in the session, deduplicated by its idempotency key. */
export type InsightLangyPost = Readonly<{
  projectId: string;
  conversationId: string;
  session: Readonly<{ user: Readonly<{ id: string; name: string | null; email: string | null }> }>;
  text: string;
  idempotencyKey: string;
}>;

/** `queued`: Langy was answering in the conversation and reads the message after its turn. */
export type InsightLangyPosted = Readonly<{
  status: (typeof INSIGHT_LANGY_POST_STATUSES)[number];
  turnId: string;
}>;

export interface InsightLangyChannel {
  /**
   * The same idempotency key answers the first answer and posts nothing new. A conversation that
   * is busy and does not queue refuses with `InsightLangyBusyError`.
   */
  postAsMember(input: InsightLangyPost): Promise<InsightLangyPosted>;
}

/** Every channel insight holds, as the container hands them to the module class. */
export interface InsightChannels {
  readonly langy: InsightLangyChannel;
}

/** The live tier until Langy's side lands: every post refuses, so no click claims a send. */
export class StubInsightChannels {
  static readonly requires = [] as const;

  static create(): InsightChannels {
    return {
      langy: {
        postAsMember: async () => {
          throw new InsightLangyUnavailableError();
        },
      },
    };
  }
}
