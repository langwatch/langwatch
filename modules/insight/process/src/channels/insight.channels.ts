/**
 * A card's click or comment, posted to Langy (not insight's) as the clicker. The live tier is a
 * stub until Langy posts as a member (langwatch/langwatch#10603), then it binds `LangyApi`.
 * @see modules/insight/specs/insight-feed-card-actions.feature
 */

import {
  type INSIGHT_LANGY_POST_STATUSES,
  InsightLangyBusyError,
  InsightLangyUnavailableError,
} from "@langwatch/insight-contract";

/**
 * Where a post's words came from. An action's prompt is Langy's own proposal the person approved:
 * untrusted, as it was written after reading customer data. A comment is the person's own words.
 */
export type InsightLangyPostProvenance =
  | Readonly<{ origin: "insight-action"; proposedBy: "langy" }>
  | Readonly<{ origin: "insight-comment"; proposedBy: "person" }>;

/**
 * One message to Langy, as the person in the session, deduplicated by its idempotency key.
 * Langy's post input field for field, plus an optional provenance its adapter may forward.
 */
export type InsightLangyPost = Readonly<{
  projectId: string;
  conversationId: string;
  session: Readonly<{ user: Readonly<{ id: string; name: string | null; email: string | null }> }>;
  text: string;
  idempotencyKey: string;
  provenance?: InsightLangyPostProvenance;
}>;

/** `queued`: Langy was answering in the conversation and reads the message after its turn. */
export type InsightLangyPosted = Readonly<{
  status: (typeof INSIGHT_LANGY_POST_STATUSES)[number];
  turnId: string;
}>;

export interface InsightLangyChannel {
  /**
   * The same idempotency key answers the first answer and posts nothing new. A conversation that
   * is busy and does not queue refuses with `InsightLangyBusyError`. The adapter dedupes on the
   * key across every conversation and checks the clicker may post in `conversationId`.
   */
  postAsMember(input: InsightLangyPost): Promise<InsightLangyPosted>;
}

/** Every channel insight holds, as the container hands them to the module class. */
export interface InsightChannels {
  readonly langy: InsightLangyChannel;
}

/**
 * Langy's refusal of a post, as insight answers it: a turn in progress (by its `code`, as a
 * HandledError or after crossing a transport) is busy; anything else is answered unchanged.
 */
export function insightLangyPostRefusalOf({ error }: { error: unknown }): unknown {
  const code = typeof error === "object" && error !== null && "code" in error ? error.code : null;
  return code === "langy_turn_in_progress" ? new InsightLangyBusyError() : error;
}

/** Runs one post to Langy, answering its refusal in insight's words. */
async function postToLangy({
  post,
}: {
  post: () => Promise<InsightLangyPosted>;
}): Promise<InsightLangyPosted> {
  try {
    return await post();
  } catch (error) {
    throw insightLangyPostRefusalOf({ error });
  }
}

/** The live tier until Langy's side lands: every post refuses, so no click claims a send. */
export class StubInsightChannels {
  static readonly requires = [] as const;

  static create(): InsightChannels {
    return {
      langy: {
        postAsMember: () =>
          postToLangy({
            post: async () => {
              throw new InsightLangyUnavailableError();
            },
          }),
      },
    };
  }
}
