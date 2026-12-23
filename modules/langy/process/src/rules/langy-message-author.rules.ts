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

/** Who a person's message names: a member's face, or an account gone (an unknown author). */
export type LangyMessageAuthor =
  | { kind: "member"; member: LangyTeamMemberDto }
  | { kind: "accountGone" };

/**
 * The author above a person's message in a team conversation. A living account with no name is
 * still a member, so it is not taken for a deleted one. Spec: specs/langy/team-conversation.feature
 */
export function langyMessageAuthorOf({
  userId,
  faces,
}: {
  userId: string;
  faces: ReadonlyMap<string, LangyTeamMemberDto>;
}): LangyMessageAuthor {
  const member = faces.get(userId);
  return member ? { kind: "member", member } : { kind: "accountGone" };
}
