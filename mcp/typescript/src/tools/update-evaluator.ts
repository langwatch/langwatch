import {
  type DecisionAsks,
  updateEvaluator as apiUpdateEvaluator,
  getEvaluatorType,
} from "../langwatch-api-evaluators.ts";
import { modelWarningLines } from "../model-warnings.ts";

/**
 * Handles the platform_update_evaluator MCP tool: updates an evaluator
 * and returns a confirmation with the updated details.
 */
export async function handleUpdateEvaluator(params: {
  evaluatorId: string;
  name?: string;
  config?: Record<string, unknown>;
  failOn?: string[] | null;
  decisionAsks?: DecisionAsks | null;
  commitMessage?: string;
}): Promise<string> {
  const { evaluatorId, ...data } = params;
  const result = await apiUpdateEvaluator({ id: evaluatorId, ...data });

  const evaluatorType = getEvaluatorType(result);

  const lines: string[] = [];
  lines.push("Evaluator updated successfully!\n");
  lines.push(`**ID**: ${result.id}`);
  if (result.slug) lines.push(`**Slug**: ${result.slug}`);
  lines.push(`**Name**: ${result.name}`);
  if (evaluatorType) lines.push(`**Evaluator Type**: ${evaluatorType}`);

  if (result.version) lines.push(`**Version**: ${result.version}`);

  lines.push(...modelWarningLines(result));

  return lines.join("\n");
}
