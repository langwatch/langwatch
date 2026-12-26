import { getInsight as apiGetInsight, type InsightResponse } from "../langwatch-api-insights.ts";
import { INSIGHT_UNTRUSTED_NOTE, insightOneLine, insightUntrustedFence } from "./format-insight.ts";

/** One of your insights, or a team insight, in full: text, card actions and draft. */
export async function handleGetInsight(params: { insightId: string }): Promise<string> {
  const insight = await apiGetInsight(params.insightId);

  const lines: string[] = [`# Insight ${insight.id}\n`];
  if (insight.audience) lines.push(`**Audience**: ${insight.audience}`);
  lines.push(`**Tone**: ${insight.tone}`);
  if (insight.board) {
    const widget = insight.board.widget ? ` / ${insight.board.widget.name}` : "";
    lines.push(`**Board**: ${insight.board.name}${widget}`);
  }
  lines.push(`**Filed**: ${new Date(insight.filedAt).toISOString()}`);
  const generated = generatedLines({ insight });
  lines.push("", INSIGHT_UNTRUSTED_NOTE, "", ...insightUntrustedFence({ lines: generated }));

  return lines.join("\n");
}

/** Everything Langy wrote for the card: title, topic, text, evidence, actions, then the draft. */
function generatedLines({ insight }: { insight: InsightResponse }): string[] {
  const lines: string[] = [`Title: ${insightOneLine({ text: insight.title })}`];
  if (insight.topic) lines.push(`Topic: ${insightOneLine({ text: insight.topic })}`);
  lines.push("", insight.body);
  if (insight.lwql) lines.push("", "Evidence (LangWatchQL):", insight.lwql);
  if (insight.actions.length > 0) {
    lines.push("", "Actions:");
    for (const action of insight.actions) {
      lines.push(`- ${action.label}: ${action.prompt === "" ? "marks it done" : action.prompt}`);
    }
  }
  if (insight.draft) {
    const header = insight.draft.header ? ` (${insight.draft.header})` : "";
    lines.push("", `Draft${header}:`, insight.draft.body);
  }
  return lines;
}
