import { getInsight as apiGetInsight, type InsightResponse } from "../langwatch-api-insights.ts";
import { insightOneLine, insightUntrustedFence } from "./format-insight.ts";

/** One of your insights in full: its text, the actions its card offers, and its draft. */
export async function handleGetInsight(params: { insightId: string }): Promise<string> {
  const insight = await apiGetInsight(params.insightId);

  const lines: string[] = [`# ${insightOneLine({ text: insight.title })}\n`];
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
  const proposed = proposedLines({ insight });
  if (proposed.length > 0) {
    lines.push("", "## Actions and draft", "", ...insightUntrustedFence({ lines: proposed }));
  }

  return lines.join("\n");
}

/** What Langy proposed with the insight: each action's prompt, then the draft under its header. */
function proposedLines({ insight }: { insight: InsightResponse }): string[] {
  const lines: string[] = [];
  if (insight.actions.length > 0) {
    lines.push("Actions:");
    for (const action of insight.actions) {
      lines.push(`- ${action.label}: ${action.prompt === "" ? "marks it done" : action.prompt}`);
    }
  }
  if (insight.draft) {
    if (lines.length > 0) lines.push("");
    const header = insight.draft.header ? ` (${insight.draft.header})` : "";
    lines.push(`Draft${header}:`, insight.draft.body);
  }
  return lines;
}
