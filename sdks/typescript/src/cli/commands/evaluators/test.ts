import chalk from "chalk";

import {
  type EvaluatorResponse,
  EvaluatorsApiService,
  type EvaluatorTestResult,
  type TestEvaluatorBody,
} from "@/client-sdk/services/evaluators";

import { resolveCredentials } from "../../utils/apiKey";
import { formatTable, sanitizeTerminalText } from "../../utils/formatting";
import type { CommandResult } from "../../utils/output";
import { createSpinner } from "../../utils/spinner";
import { failSpinner } from "../../utils/spinnerError";
import { verdictLabel } from "../monitors/resultLines";
import { agreesLabel, spendingLines, usdLabel, valueLine } from "../monitors/testLines";
import { withPaidRetryAdvice } from "../monitors/testRun";
import { findEvaluator, refusalFromReference } from "./findEvaluator";
import { type EvaluatorTestFlags, readEvaluatorTest } from "./testFlags";

const costOf = ({
  row: { costUsd, status },
  limitUsd,
}: {
  row: EvaluatorTestResult["rows"][number];
  limitUsd: number | null;
}): string => {
  if (costUsd !== null) return usdLabel(costUsd);
  if (status === "skipped") return "-";
  return limitUsd === null ? usdLabel(0) : "unknown";
};

/** The version or label of `my-evaluator:2`, which the lookup reads and the id alone would lose. */
const namedVersionOf = ({
  reference = "",
  evaluator: { id, slug, name },
}: {
  reference: string | undefined;
  evaluator: Pick<EvaluatorResponse, "id" | "slug" | "name">;
}): Pick<TestEvaluatorBody, "evaluatorVersion" | "evaluatorLabel"> => {
  const own = [id, slug].find((key) => key && reference.startsWith(`${key}:`));
  if (!own || reference === name) return {};
  const named = reference.slice(own.length + 1);
  return /^\d+$/.test(named) ? { evaluatorVersion: Number(named) } : { evaluatorLabel: named };
};

const printTest = (answer: EvaluatorTestResult): void => {
  const { matched, compared } = answer.agreement;
  console.log();
  formatTable({
    data: answer.rows.map((row) => ({
      Row: sanitizeTerminalText(row.rowId),
      Result: verdictLabel(row),
      Expected: valueLine(row.expected ?? "-"),
      Same: agreesLabel(row.agrees),
      Cost: costOf({ row, limitUsd: answer.limitUsd }),
      Details: valueLine(row.details ?? ""),
    })),
    headers: ["Row", "Result", "Expected", "Same", "Cost", "Details"],
    colorMap: { Row: chalk.green },
    emptyMessage: "  No row was judged.",
  });
  if (compared > 0) {
    console.log(
      `  ${chalk.gray("Agreement:")} ${matched} of ${compared} match the expected answers`,
    );
  }
  for (const line of spendingLines(answer, { rowCap: "the number of rows" })) console.log(line);
  console.log();
};

/**
 * Judges the rows sent and stores no result. The calls are paid, so the request is sent once and
 * never repeated, and the spending limit is the caller's to choose.
 */
export const testEvaluatorCommand = async (
  reference: string | undefined,
  flags: EvaluatorTestFlags,
): Promise<CommandResult | void> => {
  const body = readEvaluatorTest({ reference, flags });
  await resolveCredentials();
  const service = new EvaluatorsApiService();
  const spinner = createSpinner("Judging the rows...").start();

  let evaluator: EvaluatorResponse | undefined;
  let answer: EvaluatorTestResult;
  try {
    evaluator = reference === undefined ? undefined : await findEvaluator({ service, reference });
    const saved =
      evaluator === undefined
        ? {}
        : { evaluatorId: evaluator.id, ...namedVersionOf({ reference, evaluator }) };
    answer = await service.test({ ...saved, ...body }).catch((error: unknown) => {
      throw withPaidRetryAdvice(error);
    });
    spinner.succeed("Done");
  } catch (error) {
    failSpinner({ spinner, error: refusalFromReference(error), action: "test the evaluator" });
    process.exit(1);
  }

  return {
    data: {
      ...(evaluator ? { evaluator: { id: evaluator.id, name: evaluator.name } } : {}),
      ...answer,
    },
    table: () => printTest(answer),
  };
};
