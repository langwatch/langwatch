import chalk from "chalk";

import { resolveControlPlaneUrl } from "@/cli/utils/governance/resolveEndpoint";
import type { MonitorEndRule, MonitorQueryFields } from "@/client-sdk/services/monitors";
import { MonitorsApiService } from "@/client-sdk/services/monitors";
import { buildRequestHeaders } from "@/internal/api/request-headers";
import { scopedApiKey } from "@/internal/credentialContext";
import { langwatchFetch } from "@/internal/http/langwatchFetch";

import { resolveCredentials } from "../../utils/apiKey.ts";
import { commandValidationError } from "../../utils/errorOutput.ts";
import type { CommandResult } from "../../utils/output.ts";
import { createSpinner } from "../../utils/spinner.ts";
import { failSpinner } from "../../utils/spinnerError.ts";
import { fetchDefaults } from "./defaultQuery";
import { failMonitorResponse } from "./findMonitor";
import { levelLabel, type MonitorQueryRow, queryFieldLines } from "./monitorLines";
import {
  definedFields,
  isConversationLevel,
  type MonitorQueryFlags,
  readDailyCap,
  readEndRule,
  readEvaluatorLabel,
  readLevel,
  readQuery,
  readSchedule,
} from "./queryFlags";

type UpdatedMonitor = MonitorQueryRow & { id: string; name: string; enabled: boolean };

type UpdateMonitorFlags = MonitorQueryFlags & {
  name?: string;
  enabled?: string;
  executionMode?: string;
  sample?: string;
  evaluatorId?: string;
  evaluatorLabel?: string;
  parameters?: string;
};

/** The flags changing one field of a saved end rule or schedule, which is sent as a whole. */
const needsSaved = (options: MonitorQueryFlags): boolean =>
  options.endsWhen !== undefined ||
  options.quietMinutes !== undefined ||
  options.endedAttribute === false ||
  options.schedule !== undefined ||
  options.timezone !== undefined ||
  options.windowDays !== undefined;

/** The fields the flags name on their own, before anything saved or defaulted is read. */
const plainFields = (options: UpdateMonitorFlags): Record<string, unknown> => ({
  ...(options.name ? { name: options.name } : {}),
  ...(options.enabled === undefined ? {} : { enabled: options.enabled === "true" }),
  ...(options.executionMode ? { executionMode: options.executionMode } : {}),
  ...(options.sample ? { sample: parseFloat(options.sample) } : {}),
  ...(options.parameters
    ? { parameters: JSON.parse(options.parameters) as Record<string, unknown> }
    : {}),
  ...(options.evaluatorLabel === undefined
    ? {}
    : { evaluatorLabel: readEvaluatorLabel(options.evaluatorLabel) }),
});

/** The end rule and schedule a new level changes on its own: defaulted, or cleared if it has none. */
const levelFields = ({
  level,
  query,
  saved,
  defaultEnd,
}: {
  level: string | undefined;
  query: string | undefined;
  saved: MonitorQueryFields | null;
  defaultEnd: MonitorEndRule | null | undefined;
}): Pick<MonitorQueryFields, "endRule" | "schedule"> => {
  if (level === undefined) return {};
  const schedule = level !== "batch" && saved?.schedule ? { schedule: null } : {};
  if (!isConversationLevel(level)) {
    return { ...schedule, ...(saved?.endRule ? { endRule: null } : {}) };
  }
  const needsEnd = Boolean(query ?? saved?.query) && !saved?.endRule && defaultEnd;
  return { ...schedule, ...(needsEnd ? { endRule: defaultEnd } : {}) };
};

/** The query fields and evaluator to change, over the saved rules and the level's defaults. */
const queryFields = async (
  id: string,
  options: UpdateMonitorFlags,
  { read, service }: { read: ReturnType<typeof readUpdateFlags>; service: MonitorsApiService },
): Promise<Record<string, unknown>> => {
  const { level, query, dailyCapUsd } = read;
  const { evaluatorId } = options;
  const isConversation = isConversationLevel(level);
  const saved = level !== undefined || needsSaved(options) ? await service.get(id) : null;
  const defaults =
    evaluatorId !== undefined || isConversation
      ? await fetchDefaults(service, { level: level ?? "trace", evaluatorId })
      : null;
  const checkType = defaults?.evaluator?.checkType;
  return {
    ...(level === undefined ? {} : { level }),
    ...(evaluatorId === undefined ? {} : { evaluatorId }),
    ...(checkType === undefined ? {} : { checkType }),
    ...levelFields({ level, query, saved, defaultEnd: defaults?.endRule }),
    ...definedFields({
      query,
      endRule: readEndRule(options, saved?.endRule ?? defaults?.endRule),
      schedule: readSchedule(options, saved?.schedule),
      dailyCapUsd,
    }),
  };
};

const readUpdateFlags = (options: UpdateMonitorFlags) => ({
  level: readLevel(options.level),
  query: readQuery(options),
  dailyCapUsd: readDailyCap(options.dailyCap),
});

/**
 * Returns the updated monitor rather than printing it: the output port renders
 * it in whatever format the caller asked for (utils/output.ts).
 */
export const updateMonitorCommand = async (
  id: string,
  options: UpdateMonitorFlags,
): Promise<CommandResult | void> => {
  const read = readUpdateFlags(options);

  await resolveCredentials();

  const apiKey = scopedApiKey() ?? process.env.LANGWATCH_API_KEY ?? "";
  const endpoint = resolveControlPlaneUrl();

  const spinner = createSpinner(`Updating monitor "${id}"...`).start();

  let monitor: UpdatedMonitor;
  try {
    const service = new MonitorsApiService({ apiKey, endpoint });
    const body = {
      ...plainFields(options),
      ...(await queryFields(id, options, { read, service })),
    };

    const response = await langwatchFetch(`${endpoint}/api/v1/monitors/${id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        ...buildRequestHeaders({ apiKey }),
      },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      await failMonitorResponse({ spinner, response, action: "update monitor", reference: id });
      process.exit(1);
    }

    monitor = (await response.json()) as UpdatedMonitor;

    spinner.succeed(`Monitor "${monitor.name}" updated`);
  } catch (error) {
    // Route BOTH failure kinds through failSpinner: a direct spinner.fail()
    // prints nothing in --json/--jq/agent mode (spinners are silent there),
    // so an invalid --parameters would exit 1 with no machine-readable error.
    // No explicit `format`: see traces/search.ts — the preAction hook covers
    // every spelling; the `-f` commander default must not override it.
    failSpinner({
      spinner,
      error:
        error instanceof SyntaxError
          ? commandValidationError("--parameters must be valid JSON")
          : error,
      action: "update monitor",
    });
    process.exit(1);
  }

  return {
    data: monitor,
    table: () => {
      console.log();
      console.log(`  ${chalk.gray("ID:")}      ${chalk.green(monitor.id)}`);
      console.log(`  ${chalk.gray("Name:")}    ${chalk.cyan(monitor.name)}`);
      console.log(
        `  ${chalk.gray("Enabled:")} ${monitor.enabled ? chalk.green("yes") : chalk.gray("no")}`,
      );
      if (monitor.level) console.log(`  ${chalk.gray("Level:")}   ${levelLabel(monitor.level)}`);
      for (const line of queryFieldLines(monitor)) console.log(line);
      console.log();
    },
  };
};
