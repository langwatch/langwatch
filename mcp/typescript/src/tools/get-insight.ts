import { getInsight as apiGetInsight } from "../langwatch-api-insights.ts";

/** One of your insights in full: its text, the actions its card offers, and its draft. */
export async function handleGetInsight(params: { insightId: string }): Promise<string> {
  const insight = await apiGetInsight(params.insightId);

  const lines: string[] = [`# ${insight.title}\n`];
  lines.push(`**ID**: ${insight.id}`);
  lines.push(`**Tone**: ${insight.tone}`);
  if (insight.topic) lines.push(`**Topic**: ${insight.topic}`);
  if (insight.board) {
    const widget = insight.board.widget ? ` / ${insight.board.widget.name}` : "";
    lines.push(`**Board**: ${insight.board.name}${widget}`);
  }
  lines.push(`**Filed**: ${new Date(insight.filedAt).toISOString()}`);
  lines.push("", insight.body);

  if (insight.lwql) lines.push("", "## Evidence (LangWatchQL)", "", "```sql", insight.lwql, "```");
  if (insight.actions.length > 0) {
    lines.push("", "## Actions");
    for (const action of insight.actions) {
      lines.push(
        `- **${action.label}**: ${action.prompt === "" ? "marks it done" : action.prompt}`,
      );
    }
  }
  if (insight.draft) {
    lines.push("", `## Draft${insight.draft.header ? ` (${insight.draft.header})` : ""}`);
    lines.push("", insight.draft.body);
  }

  return lines.join("\n");
}
