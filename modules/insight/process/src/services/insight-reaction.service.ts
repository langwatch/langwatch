/**
 * The team's reactions to its team insights, one entry per insight and one per member who did
 * something on it. A personal insight, or another project's, is left out like an unknown id.
 * @see modules/insight/adrs/006-team-feed.md decision 14
 */

import {
  type GetInsightReactionsInput,
  InsightNotFoundError,
  type InsightReactions,
} from "@langwatch/insight-contract";

import type { InsightRepository } from "../repositories/insight.repository.ts";
import { insightReactionOf } from "../rules/insight-reaction.rules.ts";

/** As many team insights as one team feed read carries. */
const REACTIONS_READ_LIMIT = 500;

type InsightReactionMembers = Readonly<{
  insights: Pick<InsightRepository, "findTeamReaders">;
}>;

export class InsightReactionService {
  private constructor(private readonly members: InsightReactionMembers) {}

  static create(members: InsightReactionMembers): InsightReactionService {
    return new InsightReactionService(members);
  }

  async find({
    projectId,
    insightIds,
    source,
  }: GetInsightReactionsInput): Promise<InsightReactions[]> {
    const teamReaders = await this.members.insights.findTeamReaders({
      projectId,
      ...(insightIds === undefined ? {} : { insightIds }),
      ...(source === undefined ? {} : { turnSource: source }),
      limit: REACTIONS_READ_LIMIT,
    });
    return teamReaders.map(({ insightId, members }) => ({
      insightId,
      members: members.map((member) => insightReactionOf(member)),
    }));
  }

  /** One team insight's; a personal insight is not told to the team, so it answers as unknown. */
  async get({
    projectId,
    insightId,
  }: {
    projectId: string;
    insightId: string;
  }): Promise<InsightReactions> {
    const [reactions] = await this.find({ projectId, insightIds: [insightId] });
    if (!reactions) throw new InsightNotFoundError(insightId);
    return reactions;
  }
}
