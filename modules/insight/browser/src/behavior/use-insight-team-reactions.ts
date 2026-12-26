/** How many members acted on each team card the page shows, from the team's reactions read. */

import { actedMemberCount } from "../model/insight-team-feed.ts";
import { insightApi } from "./insight-api.ts";

/** The read takes at most this many ids; a folder holds far fewer. */
const MOST_IDS_PER_READ = 200;

/** Keyed by insight id; an insight nobody reacted to is absent until the read answers for it. */
export function useInsightTeamReactions({
  projectId,
  insightIds,
  enabled,
}: {
  projectId: string;
  insightIds: readonly string[];
  enabled: boolean;
}): ReadonlyMap<string, number> {
  const asked = insightIds.slice(0, MOST_IDS_PER_READ);
  const query = insightApi.insights.getReactions.useQuery(
    { projectId, insightIds: asked },
    {
      enabled: enabled && asked.length > 0,
      // A changed list is a new read: the cards that stay keep their line until it answers.
      // Insight ids are unique across projects, so an old answer never counts for another's card.
      placeholderData: (previous) => previous,
    },
  );
  return new Map(
    (query.data ?? []).map((reactions) => [reactions.insightId, actedMemberCount(reactions)]),
  );
}
