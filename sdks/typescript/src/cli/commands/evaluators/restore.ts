import chalk from "chalk";

import {
  type EvaluatorResponse,
  EvaluatorsApiService,
  type UpdateEvaluatorBody,
} from "@/client-sdk/services/evaluators";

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

/** Saves an older version's content as a new version, which becomes the latest. */
export const evaluatorRestoreCommand = async (
  reference: string,
  version: string,
  options: { commitMessage?: string } = {},
): Promise<CommandResult> => {
  const number = versionNumber(version);
  await resolveCredentials();
  const service = new EvaluatorsApiService();
  const { id } = await findEvaluator({ service, reference });
  const old = await service.get(id, { version: number });
  const body: UpdateEvaluatorBody = {
    config: old.config as UpdateEvaluatorBody["config"],
    commitMessage: options.commitMessage ?? `Restored version ${number}`,
    ...(old.failOn === undefined ? {} : { failOn: old.failOn }),
    ...(old.decisionAsks === undefined ? {} : { decisionAsks: old.decisionAsks }),
  };
  const restored: EvaluatorResponse = await service.update(id, body);
  return {
    data: restored,
    table: () => {
      const saved = restored.version ? ` as v${restored.version}, now the latest` : "";
      console.log(chalk.green(`✓ ${restored.name}: v${number} is saved${saved}`));
      const label = restored.labels?.[0]?.label;
      if (!label) return;
      console.log(chalk.gray("  Deploy labels still point where they did. To move one:"));
      console.log(chalk.cyan(`  langwatch evaluator deploy ${id} ${label}`));
    },
  };
};
