import { langyTeamMemberDtoSchema, type LangyTeamMemberDto } from "@langwatch/langy-contract";
import type { UIMessage } from "ai";

/** Who the transcript names, in a team conversation only: the reader, for what this tab sent. */
export interface LangyTranscriptAuthors {
  self: LangyTeamMemberDto | null;
}

/** The face drawn above a person's message; `known` is false for an author no longer known. */
export interface LangyMessageAuthorFace {
  name: string | null;
  image: string | null;
  known: boolean;
}

const UNKNOWN_AUTHOR: LangyMessageAuthorFace = { name: null, image: null, known: false };

/**
 * The author above a person's message in a team conversation, null anywhere else. A message read
 * back from the record names its author, or none it knows; one this tab sent and has not read
 * back yet is the reader's own. Spec: specs/langy/team-conversation.feature
 */
export function langyMessageAuthorFace({
  message,
  authors,
}: {
  message: Pick<UIMessage, "role" | "metadata">;
  authors: LangyTranscriptAuthors | null;
}): LangyMessageAuthorFace | null {
  if (!authors || message.role !== "user") return null;
  const recorded = recordedAuthorOf(message);
  if (!recorded) return authors.self ? faceOf(authors.self) : null;
  const author = langyTeamMemberDtoSchema.safeParse(recorded.author);
  return author.success ? faceOf(author.data) : UNKNOWN_AUTHOR;
}

function faceOf({ name, image }: LangyTeamMemberDto): LangyMessageAuthorFace {
  return { name, image, known: true };
}

/**
 * The metadata a message read back from the durable record carries: `recorded`, and its author in
 * a team conversation. Live history and the time-travel replay both stamp it, so neither falls
 * back to the reader's own face.
 */
export function langyRecordedMessageMetadata({ author }: { author: LangyTeamMemberDto | null }): {
  recorded: true;
  author?: LangyTeamMemberDto;
} {
  return author ? { recorded: true, author } : { recorded: true };
}

/**
 * Whether a message read back from the record names an author other than the reader. A private
 * conversation's messages name nobody, and one this tab sent is the reader's own.
 * Spec: specs/langy/langy-ui-actions.feature
 */
export function isWrittenByAnotherPerson({
  message,
  readerUserId,
}: {
  message: Pick<UIMessage, "metadata"> | undefined;
  readerUserId: string | null;
}): boolean {
  if (!message || !readerUserId) return false;
  const recorded = recordedAuthorOf(message);
  if (!recorded || recorded.author == null) return false;
  const author = langyTeamMemberDtoSchema.safeParse(recorded.author);
  return !author.success || author.data.userId !== readerUserId;
}

/** The author a message read back from the durable record carries; null for one this tab sent. */
function recordedAuthorOf(message: Pick<UIMessage, "metadata">): { author: unknown } | null {
  const metadata = message.metadata;
  if (typeof metadata !== "object" || metadata === null) return null;
  if (!("recorded" in metadata) || metadata.recorded !== true) return null;
  return { author: "author" in metadata ? metadata.author : null };
}
