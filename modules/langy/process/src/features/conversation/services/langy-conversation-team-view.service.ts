import { HandledError } from "@langwatch/handled-error";
import {
  LANGY_CONVERSATION_ACCESS,
  LANGY_CONVERSATION_VISIBILITY,
  type LangyConversationAccess,
} from "@langwatch/langy-contract";
import { createLogger } from "@langwatch/observability";

import type {
  LangyConversationRepository,
  LangyConversationRow,
} from "../../../repositories/langy-conversation-projection.repository.ts";
import { langyConversationAccessOf } from "../../../rules/langy-conversation-scope.rules.ts";
import {
  toListItem,
  type ConversationListItem,
} from "../../../rules/langy-conversation-shape.rules.ts";
import {
  type AskTeam,
  LANGY_TEAM_READ,
  type LangyTeamReadAnswer,
  type LangyTeamReadGateService,
} from "../../../services/langy-team-read-gate.service.ts";

const logger = createLogger("langwatch:langy:conversation-team-view");

/** A conversation the reader can see, and whether they may open it. */
export type ShownRow = { row: LangyConversationRow; access: LangyConversationAccess };

type LangyConversationTeamViewOptions = {
  repository: Pick<LangyConversationRepository, "getVisibleById">;
  /** Asked live whenever a team row could be in play (ADR-232); absent, no team row exists. */
  teamGate: Pick<LangyTeamReadGateService, "ask"> | null;
};

/**
 * What a reader sees of a conversation once team Langy is in play (ADR-232): the live team
 * question, the row it lets them see, and whether that row is open or closed to them.
 */
export class LangyConversationTeamViewService {
  static create(options: LangyConversationTeamViewOptions): LangyConversationTeamViewService {
    return new LangyConversationTeamViewService(options);
  }

  private constructor(private readonly deps: LangyConversationTeamViewOptions) {}

  /** The release flag, then membership only where team Langy is released. */
  askTeam({
    projectId,
    userId,
  }: {
    projectId: string;
    userId: string;
  }): Promise<LangyTeamReadAnswer> {
    if (!this.deps.teamGate) return Promise.resolve(LANGY_TEAM_READ.NO_TEAM);
    return this.deps.teamGate.ask({ projectId, userId });
  }

  /**
   * The team answer a list is drawn with. A failed ask only takes team away: the list keeps the
   * reader's private rows and leaves every team row out, as the update stream does.
   */
  async listTeam({
    projectId,
    userId,
  }: {
    projectId: string;
    userId: string;
  }): Promise<LangyTeamReadAnswer> {
    try {
      return await this.askTeam({ projectId, userId });
    } catch (error) {
      logger.warn({ error, projectId }, "team membership ask failed; listing private only");
      return LANGY_TEAM_READ.NO_TEAM;
    }
  }

  /** A memoised live team ask, so one read never asks twice. */
  teamOnce({ projectId, userId }: { projectId: string; userId: string }): AskTeam {
    let asked: Promise<LangyTeamReadAnswer> | null = null;
    return () => (asked ??= this.askTeam({ projectId, userId }));
  }

  /**
   * One read of the row the reader can see. The team is asked only when it decides the answer:
   * the row is a team one, or the reader's own and shared rows hold none with this id.
   */
  async findShown({
    id,
    projectId,
    userId,
    team,
  }: {
    id: string;
    projectId: string;
    userId: string;
    team: AskTeam;
  }): Promise<ShownRow | null> {
    const row =
      (await this.findVisibleRow({ id, projectId, userId, includeTeam: false })) ??
      ((await team()) === LANGY_TEAM_READ.MEMBER
        ? await this.findVisibleRow({ id, projectId, userId, includeTeam: true })
        : null);
    if (!row) return null;
    if (row.visibility !== LANGY_CONVERSATION_VISIBILITY.TEAM) {
      return { row, access: LANGY_CONVERSATION_ACCESS.OPEN };
    }

    const answer = await team();
    if (answer === LANGY_TEAM_READ.NO_TEAM) return null;
    return {
      row,
      access: langyConversationAccessOf({
        visibility: row.visibility,
        isTeamMember: answer === LANGY_TEAM_READ.MEMBER,
      }),
    };
  }

  /**
   * Listed rows: the reader's own team conversation lists as closed once they leave the team, one
   * they did not start was left out by the query, and none is listed where there is no team.
   */
  listItemsOf({
    rows,
    userId,
    team,
  }: {
    rows: LangyConversationRow[];
    userId: string;
    team: LangyTeamReadAnswer;
  }): ConversationListItem[] {
    return rows
      .filter(
        (row) =>
          team !== LANGY_TEAM_READ.NO_TEAM || row.visibility !== LANGY_CONVERSATION_VISIBILITY.TEAM,
      )
      .map((row) =>
        toListItem({
          row,
          userId,
          access: langyConversationAccessOf({
            visibility: row.visibility,
            isTeamMember: team === LANGY_TEAM_READ.MEMBER,
          }),
        }),
      );
  }

  private findVisibleRow(input: {
    id: string;
    projectId: string;
    userId: string;
    includeTeam: boolean;
  }): Promise<LangyConversationRow | null> {
    const { includeTeam, ...visibleTo } = input;
    return this.deps.repository
      .getVisibleById({ ...visibleTo, ...(includeTeam ? { includeTeam } : {}) })
      .catch((error: unknown) => {
        if (HandledError.isHandled(error) && error.code === "langy_conversation_not_found") {
          return null;
        }
        throw error;
      });
  }
}
