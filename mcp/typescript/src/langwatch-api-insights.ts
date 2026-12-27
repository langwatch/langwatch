import { makeRequest } from "./langwatch-api.ts";

/** One action a card offers; an empty prompt only marks the insight done. */
export interface InsightActionResponse {
  id: string;
  label: string;
  prompt: string;
}

/** One of the key owner's insights, or a team insight, as `/api/v1/insights` answers it. */
export interface InsightResponse {
  id: string;
  title: string;
  body: string;
  tone: string;
  topic: string | null;
  validDays: number;
  lwql: string | null;
  board: { id: string; name: string; widget: { id: string; name: string } | null } | null;
  filedVia: string;
  /** "person" is the key owner's own; a server from before the team feed leaves it out. */
  audience?: "person" | "team";
  actions: InsightActionResponse[];
  draft: { body: string; header: string | null } | null;
  filedAt: number;
  renewedAt: number | null;
  seenAt: number | null;
  archivedAt: number | null;
  keptAt: number | null;
  postponedUntil: number | null;
}

/** The key owner's own insights in the key's project; a key with no person is refused. */
export async function listInsights(): Promise<InsightResponse[]> {
  return makeRequest("GET", "/api/v1/insights") as Promise<InsightResponse[]>;
}

export async function getInsight(insightId: string): Promise<InsightResponse> {
  return makeRequest(
    "GET",
    `/api/v1/insights/${encodeURIComponent(insightId)}`,
  ) as Promise<InsightResponse>;
}

/** One member's opened, reacted and acted on a team insight; null until they did each. */
export interface InsightReactionResponse {
  userId: string;
  openedAt: number | null;
  reaction: "kept" | "done" | "postponed" | null;
  reactedAt: number | null;
  postponedUntil: number | null;
  actedAt: number | null;
  actionKind: "action" | "comment" | null;
  actionId: string | null;
}

/** A team insight's reactions; a member who did nothing on it is not listed. */
export interface InsightReactionsResponse {
  insightId: string;
  members: InsightReactionResponse[];
}

/** Any key with analytics:view reads them; a personal or another project's insight is a 404. */
export async function getInsightReactions(insightId: string): Promise<InsightReactionsResponse> {
  return makeRequest(
    "GET",
    `/api/v1/insights/${encodeURIComponent(insightId)}/reactions`,
  ) as Promise<InsightReactionsResponse>;
}
