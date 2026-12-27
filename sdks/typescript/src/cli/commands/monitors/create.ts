import chalk from "chalk";

import { resolveControlPlaneUrl } from "@/cli/utils/governance/resolveEndpoint";
import { MonitorsApiService } from "@/client-sdk/services/monitors";
import { buildRequestHeaders } from "@/internal/api/request-headers";
import { scopedApiKey } from "@/internal/credentialContext";
import { langwatchFetch } from "@/internal/http/langwatchFetch";

import { resolveCredentials } from "../../utils/apiKey.ts";
import { commandValidationError, reportCommandError } from "../../utils/errorOutput.ts";
import { failSpinnerFromResponse } from "../../utils/failFromResponse.ts";
import type { CommandResult } from "../../utils/output.ts";
import { createSpinner } from "../../utils/spinner.ts";
import { failSpinner } from "../../utils/spinnerError.ts";
import { fetchDefaults, type MonitorScope, planMonitorQuery } from "./defaultQuery";
import { levelLabel, type MonitorQueryRow, queryFieldLines } from "./monitorLines";
import {
  definedFields,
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

type CreatedMonitor = MonitorQueryRow & {
  id: string;
  name: string;
  checkType: string;
  executionMode: string;
  enabled?: boolean;
  sample?: number;
  platformUrl?: string;
  /** What else to know about how it was saved. */
  note?: string;
};

type CreateMonitorFlags = MonitorQueryFlags & {
  /** Read from the evaluator when left out. */
  checkType?: string;
  executionMode?: string;
  sample?: string;
  evaluatorId?: string;
  evaluatorLabel?: string;
  parameters?: string;
  /** Save it switched off, to look at it before it runs. */
  disabled?: boolean;
};

const VALID_MODES = ["ON_MESSAGE", "AS_GUARDRAIL", "MANUALLY"];

/** The flags as the fields of the new monitor, refused before any request is sent. */
const readCreateFlags = (options: CreateMonitorFlags) => {
  // A monitor without an evaluator would be created broken: it sits enabled
  // but evaluates nothing. Fail before calling the API with the way out.
  if (!options.evaluatorId) {
    reportCommandError({
      error: commandValidationError(
        "--evaluator-id is required: a monitor runs a saved evaluator.\n" +
          "  Create one first: langwatch evaluator create <name> --type <type>\n" +
          "  Or pick an existing one: langwatch evaluator list",
      ),
    });
    process.exit(1);
  }
  if (options.executionMode && !VALID_MODES.includes(options.executionMode)) {
    reportCommandError({
      error: commandValidationError(`--execution-mode must be one of: ${VALID_MODES.join(", ")}`),
    });
    process.exit(1);
  }
  return {
    evaluatorId: options.evaluatorId,
    level: readLevel(options.level),
    query: readQuery(options),
    onlyWhen: readOnlyWhen(options),
    schedule: readSchedule(options, null),
    dailyCapUsd: readDailyCap(options.dailyCap),
    executionMode: options.executionMode ?? "ON_MESSAGE",
  };
};

/** The create body, with the query and end rule it is saved with and what that judges. */
const planCreate = async (
  name: string,
  options: CreateMonitorFlags,
  { flags, service }: { flags: ReturnType<typeof readCreateFlags>; service: MonitorsApiService },
): Promise<{ body: Record<string, unknown>; scope: MonitorScope }> => {
  const { evaluatorId, level, query, onlyWhen, schedule, dailyCapUsd, executionMode } = flags;
  const parameters = options.parameters
    ? (JSON.parse(options.parameters) as Record<string, unknown>)
    : {};
  const defaults = await fetchDefaults(service, { level: level ?? "trace", evaluatorId });
  const checkType = options.checkType ?? defaults?.evaluator?.checkType;
  if (checkType === undefined) {
    throw refusal(
      "--check-type is required on this LangWatch: it could not be read from the evaluator",
      ["checkType"],
    );
  }
  const plan = planMonitorQuery({
    level,
    executionMode,
    query,
    endRule: readEndRule(options, defaults?.endRule),
    hasSchedule: schedule !== undefined,
    defaults,
  });
  if ("refused" in plan) throw refusal(plan.refused, plan.fields);
  const body = {
    name,
    checkType,
    executionMode,
    sample: options.sample ? parseFloat(options.sample) : 1.0,
    evaluatorId,
    level: level ?? "trace",
    parameters,
    preconditions: onlyWhen ?? [],
    ...(options.disabled ? { enabled: false } : {}),
    ...definedFields({ query: plan.query, endRule: plan.endRule, schedule, dailyCapUsd }),
    ...(options.evaluatorLabel === undefined
      ? {}
      : { evaluatorLabel: readEvaluatorLabel(options.evaluatorLabel) }),
  };
  return { body, scope: plan.scope };
};

const RAN_BRIEFLY =
  "This LangWatch started it before it could be switched off, so it may have judged a few items";

/**
 * An older LangWatch reads no `enabled` on a create and starts the monitor, so it is switched off
 * after. When that fails, the error keeps the id: the monitor exists and may be running.
 */
const switchOff = async (
  created: CreatedMonitor,
  service: MonitorsApiService,
): Promise<CreatedMonitor> => {
  try {
    await service.toggle(created.id, false);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const next = `langwatch monitor update ${created.id} --enabled false`;
    const message = `"${created.name}" was created (${created.id}) but could not be switched off, so it may be running. Do not create it again. Switch it off: ${next}\n${reason}`;
    throw Object.assign(
      new Error(message),
      commandValidationError(message, { monitorId: created.id, next }),
    );
  }
  return { ...created, enabled: false, note: RAN_BRIEFLY };
};

/** The table of a created monitor, and how to switch on one saved switched off. */
const printCreated = (
  monitor: CreatedMonitor & { scope: MonitorScope },
  { level, isDisabled }: { level: string | undefined; isDisabled: boolean },
): void => {
  console.log();
  console.log(`  ${chalk.gray("ID:")}        ${chalk.green(monitor.id)}`);
  console.log(`  ${chalk.gray("Type:")}      ${monitor.checkType}`);
  console.log(`  ${chalk.gray("Mode:")}      ${monitor.executionMode}`);
  console.log(`  ${chalk.gray("Level:")}     ${levelLabel(monitor.level ?? level ?? "trace")}`);
  console.log(`  ${chalk.gray("Judges:")}    ${monitor.scope.description}`);
  if (monitor.enabled !== undefined) {
    console.log(`  ${chalk.gray("Status:")}    ${monitor.enabled ? "enabled" : "disabled"}`);
  }
  if (monitor.sample !== undefined) {
    console.log(`  ${chalk.gray("Sample:")}    ${Math.round(monitor.sample * 100)}%`);
  }
  for (const line of queryFieldLines(monitor)) console.log(line);
  if (monitor.platformUrl) {
    console.log(`  ${chalk.bold("View:")}      ${chalk.underline(monitor.platformUrl)}`);
  }
  if (monitor.note) console.log(`  ${chalk.yellow("Note:")}      ${monitor.note}`);
  if (isDisabled) {
    const next = `langwatch monitor update ${monitor.id} --enabled true`;
    console.log(`  ${chalk.gray("Switch on:")} ${chalk.cyan(next)}`);
  }
  console.log();
};

/**
 * Returns the created monitor rather than printing it: the output port renders
 * it in whatever format the caller asked for (utils/output.ts).
 */
export const createMonitorCommand = async (
  name: string,
  options: CreateMonitorFlags,
): Promise<CommandResult | void> => {
  await resolveCredentials();

  const flags = readCreateFlags(options);
  const apiKey = scopedApiKey() ?? process.env.LANGWATCH_API_KEY ?? "";
  const endpoint = resolveControlPlaneUrl();

  const spinner = createSpinner(`Creating monitor "${name}"...`).start();

  let monitor: CreatedMonitor & { scope: MonitorScope };
  try {
    const service = new MonitorsApiService({ apiKey, endpoint });
    const { body, scope } = await planCreate(name, options, { flags, service });

    const response = await langwatchFetch(`${endpoint}/api/v1/monitors`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...buildRequestHeaders({ apiKey }),
      },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      await failSpinnerFromResponse({ spinner, response, action: "create monitor" });
      process.exit(1);
    }

    const created = (await response.json()) as CreatedMonitor;
    const isStarted = options.disabled === true && created.enabled !== false;
    monitor = { ...(isStarted ? await switchOff(created, service) : created), scope };

    spinner.succeed(`Monitor "${monitor.name}" created (${monitor.id})`);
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
      action: "create monitor",
    });
    process.exit(1);
  }

  return {
    data: monitor,
    table: () =>
      printCreated(monitor, { level: flags.level, isDisabled: options.disabled === true }),
  };
};
