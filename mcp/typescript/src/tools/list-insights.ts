import { listInsights as apiListInsights } from "../langwatch-api-insights.ts";

/** Your own insights as a short list, newest first, each with what its card offers. */
export async function handleListInsights(): Promise<string> {
  const insights = await apiListInsights();

  if (!Array.isArray(insights) || insights.length === 0) {
    return "You have no insights in this project.\n\n> Tip: A daily insights run on a dashboard files them.";
  }

  const lines: string[] = [`# Your insights (${insights.length} total)\n`];
  for (const insight of insights) {
    lines.push(`## ${insight.title}`);
    lines.push(`**ID**: ${insight.id}`);
    lines.push(`**Tone**: ${insight.tone}`);
    if (insight.board) lines.push(`**Board**: ${insight.board.name}`);
    if (insight.archivedAt !== null) lines.push("**Done**: yes");
    if (insight.actions.length > 0) {
      lines.push(`**Actions**: ${insight.actions.map((action) => action.label).join(", ")}`);
    }
    lines.push("");
  }
  lines.push("> Tip: Use `platform_get_insight` with an ID for the full text, actions and draft.");

  return lines.join("\n");
}
