/**
 * A card's click or comment, posted to Langy (not insight's) as the clicker, and the source of
 * the team turn that files an insight. The live tier is a stub until Langy posts as a member and
 * exposes a turn's source (langwatch/langwatch#10603), then it binds `LangyApi`.
 * @see modules/insight/specs/insight-feed-card-actions.feature
 */

import {
  type INSIGHT_LANGY_POST_STATUSES,
  InsightLangyBusyError,
  InsightLangyUnavailableError,
  InsightTeamTurnUnavailableError,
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

/**
 * The receipt of an accepted post, kept under its idempotency key. `conversationId` is where the
 * post went, which a retry answers even once insight would pick another conversation.
 * `queued`: Langy was answering in the conversation and reads the message after its turn.
 */
export type InsightLangyPosted = Readonly<{
  status: (typeof INSIGHT_LANGY_POST_STATUSES)[number];
  turnId: string;
  conversationId: string;
}>;

export interface InsightLangyChannel {
  /**
   * The same idempotency key answers the first answer and posts nothing new. A conversation that
   * is busy and does not queue refuses with `InsightLangyBusyError`. The adapter dedupes on the
   * key across every conversation and checks the clicker may post in `conversationId`.
   */
  postAsMember(input: InsightLangyPost): Promise<InsightLangyPosted>;

  /** The receipt a post under this idempotency key was accepted with; null when none was. */
  findPosted(input: {
    projectId: string;
    idempotencyKey: string;
  }): Promise<InsightLangyPosted | null>;

  /** Whether Langy runs the team turn that answers a press or comment on a team card. */
  isTeamTurnAvailable(input: { projectId: string }): Promise<boolean>;
}

/** A turn's source as Langy stores it: any kind, a string-to-string ref; insight checks it. */
export type InsightLangyTurnSource = Readonly<{
  kind: string;
  ref: Readonly<Record<string, string>>;
}>;

/** The source a team Langy turn was started with, read server-side, never from the model. */
export interface InsightTurnSourceChannel {
  /** `LangyApi.findTurnSource`'s shape: one source, or none for a turn started without one. */
  findTurnSource(input: {
    projectId: string;
    conversationId: string;
    turnId: string;
  }): Promise<InsightLangyTurnSource[]>;
}

/** Every channel insight holds, as the container hands them to the module class. */
export interface InsightChannels {
  readonly langy: InsightLangyChannel;
  readonly turnSources: InsightTurnSourceChannel;
}

/**
 * Langy's refusal of a post, as insight answers it, by its `code` (a HandledError or after
 * crossing a transport): a turn in progress is busy, no team turn is the team turn unavailable,
 * and anything else is answered unchanged.
 */
export function insightLangyPostRefusalOf({ error }: { error: unknown }): unknown {
  const code = typeof error === "object" && error !== null && "code" in error ? error.code : null;
  if (code === "langy_turn_in_progress") return new InsightLangyBusyError();
  if (code === "langy_unattended_team_unavailable") return new InsightTeamTurnUnavailableError();
  return error;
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

/**
 * The live tier until Langy's side lands: every post refuses, so no click claims a send and no
 * receipt is ever kept; no team turn answers, and no turn has a source, so a filing has none.
 */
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
        findPosted: async () => null,
        isTeamTurnAvailable: async () => false,
      },
      turnSources: { findTurnSource: async () => [] },
    };
  }
}
