import { getEvaluator as apiGetEvaluator, getEvaluatorType } from "../langwatch-api-evaluators.ts";

function jsonLines(title: string, value: Record<string, unknown> | null | undefined): string[] {
  return value ? [`\n## ${title}`, "```json", JSON.stringify(value, null, 2), "```"] : [];
}

type EvaluatorField = { identifier: string; type: string; optional?: boolean };

function fieldLines(title: string, fields: EvaluatorField[] | undefined): string[] {
  if (!Array.isArray(fields) || fields.length === 0) return [];
  const rows = fields.map(
    ({ identifier, type, optional }) =>
      `- **${identifier}** (${type})${optional ? " (optional)" : ""}`,
  );
  return [`\n## ${title}`, ...rows];
}

/**
 * Handles the platform_get_evaluator MCP tool: retrieves an evaluator by
 * ID or slug and formats it as AI-readable markdown.
 */
export async function handleGetEvaluator({
  idOrSlug,
  ...selector
}: {
  idOrSlug: string;
  label?: string;
  version?: number;
}): Promise<string> {
  const evaluator = await apiGetEvaluator(idOrSlug, selector);

  const evaluatorType = getEvaluatorType(evaluator);

  const lines: string[] = [];
  lines.push(`# Evaluator: ${evaluator.name}\n`);
  lines.push(`**ID**: ${evaluator.id}`);
  if (evaluator.slug) lines.push(`**Slug**: ${evaluator.slug}`);
  lines.push(`**Kind**: ${evaluator.type}`);
  if (evaluatorType) lines.push(`**Evaluator Type**: ${evaluatorType}`);

  if (evaluator.version) lines.push(`**Version**: ${evaluator.version}`);
  if (evaluator.labels?.length) {
    const labels = evaluator.labels.map(({ label, version }) => `${label} → ${version}`);
    lines.push(`**Labels**: ${labels.join(", ")}`);
  }

  if (evaluator.failOn) lines.push(`**Fails on**: ${evaluator.failOn.join(", ")}`);

  lines.push(...jsonLines("Config", evaluator.config));
  lines.push(...jsonLines("Extra questions and reasons", evaluator.decisionAsks));

  lines.push(...fieldLines("Input Fields", evaluator.fields));
  lines.push(...fieldLines("Output Fields", evaluator.outputFields));

  if (evaluator.workflowName) {
    lines.push(`\n**Workflow**: ${evaluator.workflowName}`);
  }

  return lines.join("\n");
}
