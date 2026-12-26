/**
 * The query flags of `monitor create`, `monitor update` and `monitor check-query`, read into the
 * fields the REST API takes. A malformed flag fails here, before any network call.
 */
import { readFileSync } from "node:fs";

import type {
  MonitorEndRule,
  MonitorPrecondition,
  MonitorQueryFields,
  MonitorSchedule,
} from "@/client-sdk/services/monitors";

import { commandValidationError, reportCommandError } from "../../utils/errorOutput";
import { parsePositiveIntOrNull } from "../../utils/positiveInt";

/** `thread` is the older name of `conversation`; both are accepted. */
export const MONITOR_LEVELS = ["trace", "conversation", "thread", "batch"] as const;

export interface MonitorQueryFlags {
  query?: string;
  queryFile?: string;
  level?: string;
  schedule?: string;
  timezone?: string;
  windowDays?: string;
  endsWhen?: string;
  quietMinutes?: string;
  /** False with `--no-ended-attribute`; commander defaults the negated flag to true. */
  endedAttribute?: boolean;
  dailyCap?: string;
  onlyWhen?: string;
}

export const refuseFlag = (message: string, fields: string[]): never => {
  reportCommandError({ error: commandValidationError(message, { fields }) });
  process.exit(1);
};

/** A refusal to throw once a spinner runs, which `refuseFlag` would leave running. */
export const refusal = (message: string, fields: string[]): Error =>
  Object.assign(new Error(message), commandValidationError(message, { fields }));

export const isConversationLevel = (level: string | undefined): boolean =>
  level === "conversation" || level === "thread";

export const readLevel = (level: string | undefined): string | undefined => {
  if (level !== undefined && !(MONITOR_LEVELS as readonly string[]).includes(level)) {
    refuseFlag(
      `--level must be trace, conversation (or thread, its older name) or batch, not "${level}"`,
      ["level"],
    );
  }
  return level;
};

/** The statement from the flag or the file, never from both. */
export const readQuery = ({ query, queryFile }: MonitorQueryFlags): string | undefined => {
  if (query !== undefined && queryFile !== undefined) {
    refuseFlag("Pass --query or --query-file, not both", ["query", "queryFile"]);
  }
  let statement = query;
  if (queryFile !== undefined) {
    try {
      statement = readFileSync(queryFile, "utf8");
    } catch {
      refuseFlag(`Could not read the query file "${queryFile}"`, ["queryFile"]);
    }
  }
  if (statement !== undefined && !statement.trim()) {
    refuseFlag("The query is empty. Write a LangWatchQL statement selecting TraceId", ["query"]);
  }
  return statement?.trim();
};

const readWholeNumber = (value: string, flag: string, field: string): number =>
  parsePositiveIntOrNull(value) ??
  refuseFlag(`${flag} must be a whole number above 0, not "${value}"`, [field]);

const readQuietMinutes = (value: string): number | null =>
  value === "none" ? null : readWholeNumber(value, "--quiet-minutes", "quietMinutes");

/** The end rule the flags describe over the one it starts from; none when no flag names it. */
export const readEndRule = (
  flags: MonitorQueryFlags,
  base: MonitorEndRule | null | undefined,
): MonitorEndRule | undefined => {
  const isTouched =
    flags.endsWhen !== undefined ||
    flags.quietMinutes !== undefined ||
    flags.endedAttribute === false;
  if (!isTouched) return undefined;
  const start = base ?? { onEndedAttribute: true, alsoEndsWhen: null, quietMinutes: null };
  return {
    onEndedAttribute: flags.endedAttribute === false ? false : start.onEndedAttribute,
    alsoEndsWhen: flags.endsWhen ?? start.alsoEndsWhen,
    quietMinutes:
      flags.quietMinutes === undefined ? start.quietMinutes : readQuietMinutes(flags.quietMinutes),
  };
};

/** The schedule the flags describe over the saved one; none when no flag names it. */
export const readSchedule = (
  flags: MonitorQueryFlags,
  base: MonitorSchedule | null | undefined,
): MonitorSchedule | undefined => {
  if (
    flags.schedule === undefined &&
    flags.timezone === undefined &&
    flags.windowDays === undefined
  ) {
    return undefined;
  }
  const cron = flags.schedule ?? base?.cron;
  if (cron === undefined) {
    return refuseFlag(
      '--timezone and --window-days need --schedule, a five-field cron such as "0 9 * * 1"',
      ["schedule"],
    );
  }
  const windowDays =
    flags.windowDays === undefined
      ? base?.windowDays
      : readWholeNumber(flags.windowDays, "--window-days", "windowDays");
  return {
    cron,
    timezone: flags.timezone ?? base?.timezone ?? "UTC",
    ...(windowDays === undefined ? {} : { windowDays }),
  };
};

/** `--daily-cap 5`, or `none` for no cap. */
export const readDailyCap = (value: string | undefined): number | null | undefined => {
  if (value === undefined) return undefined;
  if (value === "none") return null;
  const cap = Number(value);
  if (!Number.isFinite(cap) || cap <= 0) {
    refuseFlag(`--daily-cap must be an amount in USD above 0, or none, not "${value}"`, [
      "dailyCap",
    ]);
  }
  return cap;
};

const ONLY_WHEN_SHAPE =
  '--only-when must be a JSON list of conditions, such as [{"field":"metadata.labels","rule":"contains","value":"vip"}], or none';

export const ONLY_WHEN_AT_BATCH =
  "--only-when is not read at batch level. Put the condition in the query instead";

const isCondition = (value: unknown): value is MonitorPrecondition =>
  typeof value === "object" &&
  value !== null &&
  ["field", "rule", "value"].every(
    (name) => typeof (value as Record<string, unknown>)[name] === "string",
  );

/** `--only-when`: the conditions a match must also meet, or `none` for no condition. */
export const readOnlyWhen = ({
  onlyWhen,
  level,
}: MonitorQueryFlags): MonitorPrecondition[] | undefined => {
  if (onlyWhen === undefined) return undefined;
  if (onlyWhen === "none") return [];
  let conditions: unknown;
  try {
    conditions = JSON.parse(onlyWhen);
  } catch {
    conditions = null;
  }
  if (!Array.isArray(conditions) || !conditions.every(isCondition)) {
    return refuseFlag(ONLY_WHEN_SHAPE, ["onlyWhen"]);
  }
  if (level === "batch" && conditions.length > 0) {
    refuseFlag(ONLY_WHEN_AT_BATCH, ["onlyWhen"]);
  }
  return conditions;
};

/** `--evaluator-label production`, or `latest` to run the latest version. */
export const readEvaluatorLabel = (value: string | undefined): string | null | undefined =>
  value === "latest" ? null : value;

/** The query fields with only the ones a flag named. */
export const definedFields = (fields: {
  [Field in keyof MonitorQueryFields]: MonitorQueryFields[Field] | undefined;
}): MonitorQueryFields =>
  Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
