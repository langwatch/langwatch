import { getInsightReactions } from "../langwatch-api-insights.ts";

/** Each member's reactions to one team insight, as the REST read answers them. */
export async function handleGetInsightReactions(params: { insightId: string }): Promise<string> {
  return JSON.stringify(await getInsightReactions(params.insightId), null, 2);
}
