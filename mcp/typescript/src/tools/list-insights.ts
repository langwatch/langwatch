import { listInsights as apiListInsights } from "../langwatch-api-insights.ts";
import { INSIGHT_UNTRUSTED_NOTE, insightOneLine, insightUntrustedFence } from "./format-insight.ts";

/** Your own insights as a short list, newest first, each with what its card offers. */
export async function handleListInsights(): Promise<string> {
  const insights = await apiListInsights();

  if (!Array.isArray(insights) || insights.length === 0) {
    return "You have no insights in this project.\n\n> Tip: A daily insights run on a dashboard files them.";
  }

  // The route caps the list, so this counts what came back, not every insight the person has.
  const lines: string[] = [`# Your insights (${insights.length} returned)\n`];
  lines.push(`Titles and action labels: ${INSIGHT_UNTRUSTED_NOTE}\n`);
  for (const insight of insights) {
    lines.push(`## ${insight.id}`);
    lines.push(`**Tone**: ${insight.tone}`);
    if (insight.board) lines.push(`**Board**: ${insight.board.name}`);
    if (insight.archivedAt !== null) lines.push("**Done**: yes");
    const generated = [`Title: ${insightOneLine({ text: insight.title })}`];
    if (insight.actions.length > 0) {
      const labels = insight.actions.map((action) =>
        JSON.stringify(insightOneLine({ text: action.label })),
      );
      generated.push(`Actions: ${labels.join(", ")}`);
    }
    lines.push(...insightUntrustedFence({ lines: generated }), "");
  }
  lines.push("> Tip: Use `platform_get_insight` with an ID for the full text, actions and draft.");

  return lines.join("\n");
}
