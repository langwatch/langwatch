import {
  LANGY_CONVERSATION_VISIBILITY,
  type LangyConversationDetail,
  type LangyMessageRow,
  type LangyTeamMemberDto,
} from "@langwatch/langy-contract";
import type { UserApi } from "@langwatch/user-contract";

import {
  deriveLangyMessageSenderId,
  langyMessageAuthorIds,
  langyMessageAuthorOf,
} from "../../../rules/langy-message-author.rules.ts";

type LangyPanelMessageAuthorsMembers = Readonly<{ users: Pick<UserApi, "getProfiles"> }>;

/** Names who wrote each message of a team conversation (ADR-232 d9); a private one names nobody. */
export class LangyPanelMessageAuthorsService {
  static create(members: LangyPanelMessageAuthorsMembers): LangyPanelMessageAuthorsService {
    return new LangyPanelMessageAuthorsService(members);
  }

  private constructor(private readonly members: LangyPanelMessageAuthorsMembers) {}

  /** One profile lookup for the whole read, the owner of senderless rows included. */
  async authorsOf({
    conversation: { visibility, ownerUserId },
    rows,
  }: {
    conversation: Pick<LangyConversationDetail, "visibility" | "ownerUserId">;
    rows: readonly LangyMessageRow[];
  }): Promise<(row: LangyMessageRow) => LangyTeamMemberDto | null> {
    if (visibility !== LANGY_CONVERSATION_VISIBILITY.TEAM) return () => null;
    const userIds = langyMessageAuthorIds({ rows, ownerUserId });
    const profiles = userIds.length > 0 ? await this.members.users.getProfiles({ userIds }) : [];
    const faces = new Map(
      profiles.map(({ id, name, image }) => [id, { userId: id, name, image }] as const),
    );
    return (row) => {
      const senderId = deriveLangyMessageSenderId({ row, ownerUserId });
      if (!senderId) return null;
      const author = langyMessageAuthorOf({ userId: senderId, faces });
      // The DTO's null author is the unknown author the browser draws.
      return author.kind === "member" ? author.member : null;
    };
  }
}
