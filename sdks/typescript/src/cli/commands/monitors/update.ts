import chalk from "chalk";

import { resolveControlPlaneUrl } from "@/cli/utils/governance/resolveEndpoint";
import type {
  MonitorEndRule,
  MonitorQueryFields,
  MonitorResponse,
} from "@/client-sdk/services/monitors";
import { MonitorsApiService } from "@/client-sdk/services/monitors";
import { isLangWatchHandledError } from "@/internal/api/errors";
import { buildRequestHeaders } from "@/internal/api/request-headers";
import { scopedApiKey } from "@/internal/credentialContext";
import { langwatchFetch } from "@/internal/http/langwatchFetch";

import { resolveCredentials } from "../../utils/apiKey.ts";
import { commandValidationError } from "../../utils/errorOutput.ts";
import type { CommandResult } from "../../utils/output.ts";
import { createSpinner } from "../../utils/spinner.ts";
import { failSpinner } from "../../utils/spinnerError.ts";
import { fetchDefaults, refusedStatusOf } from "./defaultQuery";
import { failMonitorResponse } from "./findMonitor";
import { levelLabel, type MonitorQueryRow, queryFieldLines } from "./monitorLines";
import {
  definedFields,
  ONLY_WHEN_AT_BATCH,
  isConversationLevel,
  type MonitorQueryFlags,
  readDailyCap,
  readEndRule,
  readEvaluatorLabel,
  readLevel,
  readOnlyWhen,
  readQuery,
  readSchedule,
  refusal,
} from "./queryFlags";

type UpdatedMonitor = MonitorQueryRow & {
  id: string;
  name: string;
  enabled: boolean;
  sample?: number;
};

type UpdateMonitorFlags = MonitorQueryFlags & {
  name?: string;
  enabled?: string;
  executionMode?: string;
  sample?: string;
  evaluatorId?: string;
  /** Read from the evaluator when left out. */
  checkType?: string;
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

/** Whether the flags give every part of an end rule, so no default fills one in. */
const givesWholeEndRule = (options: MonitorQueryFlags): boolean =>
  options.endedAttribute === false &&
  options.endsWhen !== undefined &&
  options.quietMinutes !== undefined;

const PERMISSION_CODES = ["permission_denied", "project_permission_denied", "forbidden"];

const VIEW_NEEDED =
  "This update reads the saved monitor first, so the API key needs evaluations:view as well as " +
  "evaluations:update. Nothing was changed";

/** The saved monitor. A key that may not read it is told which permission the update needs. */
const readSaved = async (service: MonitorsApiService, id: string): Promise<MonitorResponse> => {
  try {
    return await service.get(id);
  } catch (error) {
    const code = isLangWatchHandledError(error) ? error.code : "permission_denied";
    if (refusedStatusOf(error) !== 403 || !PERMISSION_CODES.includes(code)) throw error;
    throw Object.assign(new Error(VIEW_NEEDED), {
      ...commandValidationError(VIEW_NEEDED, { permission: "evaluations:view" }),
      code,
      kind: code,
      httpStatus: 403,
    });
  }
};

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

/** Whether a conversation evaluation would be saved with a query and no end, so never judged. */
const needsEndRule = ({
  level,
  query,
  saved,
}: {
  level: string | undefined;
  query: string | undefined;
  saved: MonitorResponse | null;
}): boolean => {
  if (level === undefined && query === undefined) return false;
  if (!isConversationLevel(level ?? saved?.level) || saved?.endRule) return false;
  // A new level drops the saved idle timeout; a new query alone keeps it.
  if (level === undefined && saved?.threadIdleTimeout) return false;
  return Boolean(query ?? saved?.query);
};

/** What a new level or query changes: the end rule defaulted, or what the level takes none of. */
const levelFields = ({
  level,
  saved,
  endRule,
}: {
  level: string | undefined;
  saved: MonitorQueryFields | null;
  endRule: MonitorEndRule | null | undefined;
}): Pick<MonitorQueryFields, "endRule" | "schedule"> => {
  const defaulted = endRule ? { endRule } : {};
  if (level === undefined) return defaulted;
  const schedule = level !== "batch" && saved?.schedule ? { schedule: null } : {};
  const cleared = !isConversationLevel(level) && saved?.endRule ? { endRule: null } : {};
  return { ...schedule, ...cleared, ...defaulted };
};

/** The query fields and evaluator to change, over the saved rules and the level's defaults. */
const queryFields = async (
  id: string,
  options: UpdateMonitorFlags,
  { read, service }: { read: ReturnType<typeof readUpdateFlags>; service: MonitorsApiService },
): Promise<Record<string, unknown>> => {
  const { level, query, dailyCapUsd, onlyWhen } = read;
  const { evaluatorId } = options;
  const readsSaved =
    level !== undefined || query !== undefined || needsSaved(options) || Boolean(onlyWhen?.length);
  const saved = readsSaved ? await readSaved(service, id) : null;
  if (onlyWhen?.length && (level ?? saved?.level) === "batch") {
    throw refusal(ONLY_WHEN_AT_BATCH, ["onlyWhen"]);
  }
  const needsEnd = !givesWholeEndRule(options) && needsEndRule({ level, query, saved });
  const defaults =
    evaluatorId !== undefined || needsEnd
      ? await fetchDefaults(service, { level: level ?? saved?.level ?? "trace", evaluatorId })
      : null;
  const checkType = options.checkType ?? defaults?.evaluator?.checkType;
  if (evaluatorId !== undefined && checkType === undefined) {
    throw refusal(
      "--check-type is required on this LangWatch: it could not be read from the evaluator",
      ["checkType"],
    );
  }
  return {
    ...(level === undefined ? {} : { level }),
    ...(evaluatorId === undefined ? {} : { evaluatorId }),
    ...(checkType === undefined ? {} : { checkType }),
    ...levelFields({ level, saved, endRule: needsEnd ? defaults?.endRule : undefined }),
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
  onlyWhen: readOnlyWhen(options),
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
      ...(read.onlyWhen === undefined ? {} : { preconditions: read.onlyWhen }),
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
      console.log(`  ${chalk.gray("ID:")}        ${chalk.green(monitor.id)}`);
      console.log(`  ${chalk.gray("Name:")}      ${chalk.cyan(monitor.name)}`);
      console.log(
        `  ${chalk.gray("Enabled:")}   ${monitor.enabled ? chalk.green("yes") : chalk.gray("no")}`,
      );
      if (monitor.level) console.log(`  ${chalk.gray("Level:")}     ${levelLabel(monitor.level)}`);
      if (monitor.sample !== undefined) {
        console.log(`  ${chalk.gray("Sample:")}    ${Math.round(monitor.sample * 100)}%`);
      }
      for (const line of queryFieldLines(monitor)) console.log(line);
      console.log();
    },
  };
};
