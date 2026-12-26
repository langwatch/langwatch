import chalk from "chalk";

import { resolveControlPlaneUrl } from "@/cli/utils/governance/resolveEndpoint";
import { EvaluatorsApiService, type EvaluatorTemplate } from "@/client-sdk/services/evaluators";
import { MonitorsApiService, type MonitorTemplateSpanName } from "@/client-sdk/services/monitors";

import { resolveCredentials } from "../../utils/apiKey";
import { formatTable } from "../../utils/formatting";
import type { CommandResult } from "../../utils/output";
import { createSpinner } from "../../utils/spinner";
import { failSpinner } from "../../utils/spinnerError";
import { levelLabel } from "./monitorLines";

/** The templates that judge one named tool span need one of the project's own span names. */
const printSpanNames = (names: MonitorTemplateSpanName[]): void => {
  console.log(
    names.length === 0
      ? chalk.gray("  No tool spans in the last 7 days for the templates that need --span.")
      : `  ${chalk.gray("Tool spans for --span:")} ${names.map(({ name }) => name).join(", ")}`,
  );
};

/** The evaluator templates, and the tool span names the ones judging a span can be given. */
export const listMonitorTemplatesCommand = async (): Promise<CommandResult> => {
  await resolveCredentials();
  const spinner = createSpinner("Fetching templates...").start();

  let templates: EvaluatorTemplate[];
  let spanNames: MonitorTemplateSpanName[];
  try {
    const monitors = new MonitorsApiService({ endpoint: resolveControlPlaneUrl() });
    const [listed, spans] = await Promise.all([
      new EvaluatorsApiService().listTemplates(),
      monitors.listTemplateSpanNames(),
    ]);
    templates = listed;
    spanNames = spans.names;
    spinner.succeed(`Found ${templates.length} template${templates.length === 1 ? "" : "s"}`);
  } catch (error) {
    failSpinner({ spinner, error, action: "fetch templates" });
    process.exit(1);
  }

  return {
    data: { templates, spanNames },
    table: () => {
      console.log();
      formatTable({
        data: templates.map((template) => ({
          ID: template.id,
          Name: template.name,
          Level: levelLabel(template.level),
          Needs: template.span ? "--span" : "",
          Asks: template.question,
        })),
        headers: ["ID", "Name", "Level", "Needs", "Asks"],
        colorMap: { ID: chalk.green, Name: chalk.cyan },
      });
      console.log();
      printSpanNames(spanNames);
      console.log(
        `  ${chalk.gray("Turn one on:")} ${chalk.cyan("langwatch monitor apply-template <id>")}`,
      );
      console.log();
    },
  };
};
