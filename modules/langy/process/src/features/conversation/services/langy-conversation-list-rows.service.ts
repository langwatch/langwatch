import type {
  LangyConversationCreatedBefore,
  LangyConversationListCursor,
  LangyConversationRepository,
  LangyConversationRow,
} from "../../../repositories/langy-conversation-projection.repository.ts";
import { mergeLangyListRows } from "../../../rules/langy-conversation-shape.rules.ts";
import {
  LANGY_TEAM_READ,
  type LangyTeamReadAnswer,
} from "../../../services/langy-team-read-gate.service.ts";

type LangyConversationListRowsOptions = {
  repository: Pick<
    LangyConversationRepository,
    "findAllForUser" | "findVisibleTeamRowsByCreation" | "findOwnership"
  >;
};

/** Reads a reader's listed rows in list order, own and team rows together (ADR-232 d7). */
export class LangyConversationListRowsService {
  static create(options: LangyConversationListRowsOptions): LangyConversationListRowsService {
    return new LangyConversationListRowsService(options);
  }

  private constructor(private readonly deps: LangyConversationListRowsOptions) {}

  /**
   * The reader's listed rows in list order. A team row is listed only to a member, by activity,
   * or closed to a former member, by creation time: never by the team's activity (ADR-232 d7).
   */
  async find({
    projectId,
    userId,
    team,
    take,
    cursor,
    query,
  }: {
    projectId: string;
    userId: string;
    team: LangyTeamReadAnswer;
    take: number;
    cursor?: LangyConversationListCursor;
    query?: string;
  }): Promise<LangyConversationRow[]> {
    const page = { projectId, userId, limit: take, ...(query ? { query } : {}) };
    if (team !== LANGY_TEAM_READ.NOT_MEMBER) {
      const teamRows = team === LANGY_TEAM_READ.MEMBER ? "all" : "none";
      return this.deps.repository.findAllForUser({
        ...page,
        teamRows,
        ...(cursor ? { cursor } : {}),
      });
    }

    const start = await this.listStartOf({ projectId, userId, cursor });
    const [open, closed] = await Promise.all([
      this.deps.repository.findAllForUser({
        ...page,
        teamRows: "none",
        ...(start.open ? { cursor: start.open } : {}),
      }),
      start.closed === "done"
        ? Promise.resolve([])
        : this.deps.repository.findVisibleTeamRowsByCreation({
            ...page,
            ...(start.closed ? { before: start.closed } : {}),
          }),
    ]);
    return mergeLangyListRows({ open, closed, take });
  }

  /**
   * Where each half of a former member's list resumes after the cursor's row. On a tie their own
   * rows list first, so the cursor row's half decides which ties are already shown.
   */
  private async listStartOf({
    projectId,
    userId,
    cursor,
  }: {
    projectId: string;
    userId: string;
    cursor?: LangyConversationListCursor;
  }): Promise<{
    open?: LangyConversationListCursor;
    closed?: LangyConversationCreatedBefore | "done";
  }> {
    if (!cursor) return {};
    const at = cursor.lastActivityAtMs;
    // Past every timed row: only own rows with no activity are left, and no closed one.
    if (at === null) return { open: cursor, closed: "done" };
    const ownership = await this.deps.repository.findOwnership({
      id: cursor.id,
      projectId,
      userId,
    });
    // Only the reader's own rows steer the cursor: any other id resumes as an unknown one does.
    if (ownership === "owned_team") {
      // No id sorts below "": every own row at this time was listed before the closed one.
      return { open: { lastActivityAtMs: at, id: "" }, closed: { createdAtMs: at, id: cursor.id } };
    }
    return { open: cursor, closed: { createdAtMs: at, id: null } };
  }
}
