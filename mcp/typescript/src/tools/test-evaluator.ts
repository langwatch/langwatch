import { type EvaluatorTestBody, testEvaluator } from "../langwatch-api-evaluators.ts";
import { verdictOf } from "./get-monitor-results.ts";
import { agreementLine, detailsOf, spendingLines, valueText } from "./test-monitor.ts";

/** Handles platform_test_evaluator: an evaluator on the rows sent, storing no result. */
export async function handleTestEvaluator(
  body: EvaluatorTestBody,
  signal?: AbortSignal,
): Promise<string> {
  const result = await testEvaluator(body, signal);
  return [
    "Judged the rows, and stored no result:",
    ...result.rows.map((row) => {
      const expected = row.expected === null ? "" : ` (expected: ${valueText(row.expected)})`;
      return `- ${verdictOf(row)}${expected}, row ${row.rowId}${detailsOf(row.details)}`;
    }),
    agreementLine(result.agreement, "expected answers"),
    ...spendingLines(result),
  ].join("\n");
}
