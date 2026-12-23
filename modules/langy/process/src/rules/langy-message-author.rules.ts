import type { LangyMessageRow, LangyTeamMemberDto } from "@langwatch/langy-contract";

type AuthoredRow = Pick<LangyMessageRow, "role" | "userId">;

/**
 * Who wrote a person's row. A row from before rows kept their sender names its conversation's
 * owner: until team conversations opened to every member, only the owner could post in one.
 */
export function deriveLangyMessageSenderId({
  row,
  ownerUserId,
}: {
  row: AuthoredRow;
  ownerUserId: string;
}): string | undefined {
  if (row.role !== "user") return undefined;
  return row.userId ?? (ownerUserId || undefined);
}

/** Each person who wrote one of the rows, once: the ids a team conversation's read names. */
export function langyMessageAuthorIds({
  rows,
  ownerUserId,
}: {
  rows: readonly AuthoredRow[];
  ownerUserId: string;
}): string[] {
  return [
    ...new Set(
      rows.flatMap((row) => {
        const senderId = deriveLangyMessageSenderId({ row, ownerUserId });
        return senderId ? [senderId] : [];
      }),
    ),
  ];
}

/**
 * The face above a person's message in a team conversation; a sender with no account left keeps
 * their id and no name, shown as an unknown author. Spec: specs/langy/team-conversation.feature
 * (Rule: Several people talk with Langy in one team conversation)
 */
export function langyMessageAuthorOf({
  userId,
  faces,
}: {
  userId: string;
  faces: ReadonlyMap<string, LangyTeamMemberDto>;
}): LangyTeamMemberDto {
  return faces.get(userId) ?? { userId, name: null, image: null };
}
