import chalk from "chalk";

import { resolveControlPlaneUrl } from "@/cli/utils/governance/resolveEndpoint";
import { type AppliedMonitorTemplates, MonitorsApiService } from "@/client-sdk/services/monitors";
import { isLangWatchHandledError } from "@/internal/api/errors";

import { resolveCredentials } from "../../utils/apiKey";
import type { CommandResult } from "../../utils/output";
import { createSpinner } from "../../utils/spinner";
import { failSpinner } from "../../utils/spinnerError";
import { refusal } from "./queryFlags";

interface ApplyTemplateFlags {
  span?: string;
  llmJudgeModel?: string;
  decisionModel?: string;
}

/** What to run next for the refusals this command can answer. */
const HINTS: Record<string, string> = {
  monitor_template_needs_span:
    "Pass --span <name>. The names are listed by: langwatch monitor templates",
  evaluator_template_not_found: "See the ids: langwatch monitor templates",
};

const withHint = (error: unknown): unknown => {
  const hint = isLangWatchHandledError(error) ? HINTS[error.code] : undefined;
  if (!hint || !isLangWatchHandledError(error)) return error;
  return Object.assign(error, { suggestions: [hint, ...(error.suggestions ?? [])] });
};

/**
 * Turns a template on: an evaluator and a running monitor. One that calls a model gets a daily cap
 * of 1 USD.
 */
export const applyMonitorTemplateCommand = async (
  templateId: string,
  { span, llmJudgeModel, decisionModel }: ApplyTemplateFlags,
): Promise<CommandResult> => {
  await resolveCredentials();
  const spinner = createSpinner(`Turning on "${templateId}"...`).start();

  let created: AppliedMonitorTemplates["created"][number] &
    Pick<AppliedMonitorTemplates, "warnings">;
  try {
    const service = new MonitorsApiService({ endpoint: resolveControlPlaneUrl() });
    const models = {
      ...(llmJudgeModel ? { llmJudge: llmJudgeModel } : {}),
      ...(decisionModel ? { decision: decisionModel } : {}),
    };
    const answer = await service.applyTemplates({
      templates: [{ templateId, ...(span ? { span } : {}) }],
      ...(Object.keys(models).length > 0 ? { models } : {}),
    });
    const [first] = answer.created;
    if (!first) throw refusal(`"${templateId}" created nothing`, ["templateId"]);
    created = { ...first, ...(answer.warnings ? { warnings: answer.warnings } : {}) };
    spinner.succeed(`"${created.name}" is on (${created.monitorId})`);
  } catch (error) {
    failSpinner({ spinner, error: withHint(error), action: "turn the template on" });
    process.exit(1);
  }

  return {
    data: created,
    table: () => {
      const { monitorId } = created;
      console.log();
      console.log(`  ${chalk.gray("Monitor:")}    ${chalk.green(monitorId)}`);
      console.log(`  ${chalk.gray("Evaluator:")}  ${created.evaluatorId}`);
      console.log(
        `  ${chalk.gray("Look:")}       ${chalk.cyan(`langwatch monitor get ${monitorId}`)}`,
      );
      console.log(
        `  ${chalk.gray("Switch off:")} ${chalk.cyan(`langwatch monitor update ${monitorId} --enabled false`)}`,
      );
      console.log();
    },
  };
};
