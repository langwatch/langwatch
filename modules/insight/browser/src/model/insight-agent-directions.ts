/**
 * What a person pastes into their own agent so it reads their insights: the REST calls, the MCP
 * tools and the key they need. Pure, so the card menu and the page header copy the same words.
 * @see modules/insight/specs/insight-feed-card-actions.feature
 */

import type { InsightAudience } from "@langwatch/insight-contract";

/** The MCP tool that lists the key owner's insights in the key's project. */
export const INSIGHT_LIST_MCP_TOOL = "platform_list_insights";

/** The MCP tool that reads one of them by id. */
export const INSIGHT_GET_MCP_TOOL = "platform_get_insight";

/** Where an agent learns to connect the LangWatch MCP server. */
export const INSIGHT_AGENT_DOCS_URL = "https://langwatch.ai/docs/integration/mcp";

const KEY_RULE =
  "Use an API key I created for myself: insights belong to one person, so a project key " +
  "with no person behind it is refused.";

const TEAM_KEY_RULE =
  "This insight belongs to the project's team, not to one person. Reading it still needs an API " +
  "key I created for myself: a project key with no person behind it is refused.";

/** Directions for one insight when `insightId` is given, else for all of the person's own. */
export function insightAgentDirections({
  endpoint,
  projectId,
  insightId,
  audience = "person",
}: {
  /** Where this LangWatch answers, such as "https://app.langwatch.ai". */
  endpoint: string;
  /** Sent as a header: a personal key that reaches several projects has to name one. */
  projectId: string;
  insightId?: string;
  /** Whose the one insight is; the list is always the person's own. */
  audience?: InsightAudience;
}): string {
  const headers = `my API key in the X-Auth-Token header and "${projectId}" in the X-Project-Id header`;
  if (insightId !== undefined) {
    const isTeam = audience === "team";
    return [
      isTeam
        ? `Read my project team's LangWatch insight ${insightId}.`
        : `Read my LangWatch insight ${insightId}.`,
      `Over the API: GET ${endpoint}/api/insights/${insightId}, with ${headers}.`,
      `Over the LangWatch MCP server: ${INSIGHT_GET_MCP_TOOL} with insightId "${insightId}".`,
      isTeam ? TEAM_KEY_RULE : KEY_RULE,
    ].join("\n\n");
  }
  return [
    "Read my LangWatch insights: what Langy found worth acting on in this project.",
    `Over the API: GET ${endpoint}/api/insights lists them and ` +
      `GET ${endpoint}/api/insights/{insightId} reads one, with ${headers}.`,
    `Over the LangWatch MCP server: ${INSIGHT_LIST_MCP_TOOL} lists them and ` +
      `${INSIGHT_GET_MCP_TOOL} with an insightId reads one.`,
    KEY_RULE,
  ].join("\n\n");
}
