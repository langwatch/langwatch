import { langyTeamMemberDtoSchema, type LangyTeamMemberDto } from "@langwatch/langy-contract";
import type { UIMessage } from "ai";

/** Who the transcript names, in a team conversation only: the reader, for what this tab sent. */
export interface LangyTranscriptAuthors {
  self: LangyTeamMemberDto | null;
}

/** The face drawn above a person's message; a null name is an author no longer known. */
export interface LangyMessageAuthorFace {
  name: string | null;
  image: string | null;
}

const UNKNOWN_AUTHOR: LangyMessageAuthorFace = { name: null, image: null };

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
  return { name, image };
}

/** The author a message read back from the durable record carries; null for one this tab sent. */
function recordedAuthorOf(message: Pick<UIMessage, "metadata">): { author: unknown } | null {
  const metadata = message.metadata;
  if (typeof metadata !== "object" || metadata === null) return null;
  if (!("recorded" in metadata) || metadata.recorded !== true) return null;
  return { author: "author" in metadata ? metadata.author : null };
}
