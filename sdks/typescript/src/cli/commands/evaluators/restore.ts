import chalk from "chalk";

import {
  type EvaluatorRestoreResponse,
  EvaluatorsApiError,
  EvaluatorsApiService,
} from "@/client-sdk/services/evaluators";
import { isLangWatchHandledError } from "@/internal/api/errors";

import { resolveCredentials } from "../../utils/apiKey";
import type { CommandResult } from "../../utils/output";
import { refuse } from "./evaluatorFlags";
import { findEvaluator } from "./findEvaluator";

const versionNumber = (value: string): number => {
  if (!/^[1-9]\d*$/.test(value)) {
    refuse(`"${value}" is not a version number. List them: langwatch evaluator versions <id>`, [
      "version",
    ]);
  }
  return Number(value);
};

/** Whether an older LangWatch answered, which has no restore: the refusals of ours are named. */
const isRestoreUnknown = (error: unknown): boolean => {
  if (isLangWatchHandledError(error)) {
    return error.httpStatus === 404 && !/^(evaluator|workflow)_/.test(error.code);
  }
  return error instanceof EvaluatorsApiError && error.status === 404;
};

/** Brings a whole older version back as the newest one, and says so only when one was saved. */
export const evaluatorRestoreCommand = async (
  reference: string,
  version: string,
  { commitMessage }: { commitMessage?: string } = {},
): Promise<CommandResult> => {
  const number = versionNumber(version);
  await resolveCredentials();
  const service = new EvaluatorsApiService();
  const { id } = await findEvaluator({ service, reference });
  let answer: EvaluatorRestoreResponse;
  try {
    answer = await service.restoreVersion(id, number, commitMessage ? { commitMessage } : {});
  } catch (error) {
    if (!isRestoreUnknown(error)) throw error;
    return refuse(
      `This LangWatch cannot restore evaluator versions yet, so nothing was saved. Update it, or read v${number} with: langwatch evaluator get ${id} --version ${number}`,
      ["version"],
    );
  }
  if (answer.restoredVersion !== number) {
    refuse(
      `Asked for v${number}, but LangWatch restored v${answer.restoredVersion}. See what is saved now: langwatch evaluator versions ${id}`,
      ["version"],
    );
  }
  return { data: answer, table: () => printRestored(answer) };
};

const printRestored = ({ saved, restoredVersion, evaluator }: EvaluatorRestoreResponse): void => {
  if (!saved) {
    console.log(
      `${evaluator.name} is already the same as v${restoredVersion}, so nothing was saved`,
    );
    return;
  }
  const now = evaluator.version ? ` as v${evaluator.version}, now the latest` : "";
  console.log(chalk.green(`✓ ${evaluator.name}: v${restoredVersion} is saved${now}`));
  const label = evaluator.labels?.[0]?.label;
  if (!label) return;
  console.log(chalk.gray("  Deploy labels still point where they did. To move one:"));
  console.log(chalk.cyan(`  langwatch evaluator deploy ${evaluator.id} ${label}`));
};
