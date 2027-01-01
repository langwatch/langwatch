/**
 * The flags of `monitor preview` and `monitor test`, read into the fields the REST API takes. A
 * malformed flag fails here, before any request and before any judge call.
 */
import type {
  MonitorTestJudge,
  MonitorTestSubject,
  TestMonitorBody,
} from "@/client-sdk/services/monitors";

import { readWholeNumber } from "./monitorRead";
import {
  type MonitorQueryFlags,
  readLevel,
  readOnlyWhen,
  readQuery,
  readSchedule,
  refuseFlag,
} from "./queryFlags";

const MAX_ROWS = 50;
const MAX_DAYS = 90;
const MAX_LIMIT_USD = 1000;

export interface MonitorSubjectFlags extends Pick<
  MonitorQueryFlags,
  "query" | "queryFile" | "level" | "schedule" | "timezone" | "windowDays" | "onlyWhen"
> {
  evaluatorId?: string;
  evaluatorLabel?: string;
  evaluatorVersion?: string;
  evaluatorType?: string;
  settings?: string;
}

export interface MonitorTestFlags extends MonitorSubjectFlags {
  days?: string;
  limit?: string;
  limitUsd?: string;
  traceIds?: string;
  conversationIds?: string;
  dataset?: string;
  column?: string[];
  expected?: string;
}

/** The flags that choose traces: a test on a dataset judges the dataset's rows. */
const TRACE_FLAGS = {
  query: "--query",
  queryFile: "--query-file",
  level: "--level",
  schedule: "--schedule",
  timezone: "--timezone",
  windowDays: "--window-days",
  onlyWhen: "--only-when",
  days: "--days",
  traceIds: "--trace-ids",
  conversationIds: "--conversation-ids",
} as const satisfies Partial<Record<keyof MonitorTestFlags, string>>;

/** Refuses a dataset's flags without a dataset, and a trace's flags beside one. */
export const refuseMixedFlags = (flags: MonitorTestFlags): void => {
  if (flags.dataset === undefined) {
    if (flags.column === undefined && flags.expected === undefined) return;
    refuseFlag("--column and --expected need --dataset", ["dataset"]);
  }
  const sent = (Object.keys(TRACE_FLAGS) as (keyof typeof TRACE_FLAGS)[]).filter(
    (name) => flags[name] !== undefined,
  );
  if (sent.length > 0) {
    refuseFlag(
      `${sent.map((name) => TRACE_FLAGS[name]).join(", ")} chooses traces. Leave it out with --dataset`,
      sent,
    );
  }
};

const readSettings = (settings: string | undefined): Record<string, unknown> => {
  if (settings === undefined) return {};
  try {
    const parsed: unknown = JSON.parse(settings);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // refused below, as any other value that is not an object
    void 0;
  }
  return refuseFlag("--settings must be a JSON object", ["settings"]);
};

/** The judge the flags name; empty when the saved evaluation's own runs. */
export const readJudge = (flags: MonitorSubjectFlags): MonitorTestJudge => {
  const { evaluatorId, evaluatorLabel, evaluatorType, settings } = flags;
  if (settings !== undefined && evaluatorType === undefined) {
    refuseFlag("--settings needs --evaluator-type", ["settings"]);
  }
  const evaluatorVersion = readWholeNumber({
    flag: "evaluator-version",
    value: flags.evaluatorVersion,
    max: Number.MAX_SAFE_INTEGER,
  });
  return {
    ...(evaluatorId === undefined ? {} : { evaluatorId }),
    ...(evaluatorLabel === undefined ? {} : { evaluatorLabel }),
    ...(evaluatorVersion === undefined ? {} : { evaluatorVersion }),
    ...(evaluatorType === undefined
      ? {}
      : { evaluator: { evaluatorType, settings: readSettings(settings) } }),
  };
};

/** What the flags name to run, beside a saved evaluation or alone. */
export const readSubject = (flags: MonitorSubjectFlags): Omit<MonitorTestSubject, "monitorId"> => {
  const query = readQuery(flags);
  const level = readLevel(flags.level);
  const schedule = readSchedule(flags, null);
  const preconditions = readOnlyWhen(flags);
  return {
    ...(query === undefined ? {} : { query }),
    ...(level === undefined ? {} : { level }),
    ...(schedule === undefined ? {} : { schedule }),
    ...(preconditions === undefined ? {} : { preconditions }),
    ...readJudge(flags),
  };
};

/** `--limit-usd 0.5`; left out, the platform refuses an evaluator that can cost money. */
const readLimitUsd = (value: string | undefined): number | undefined => {
  if (value === undefined) return undefined;
  const limitUsd = value.trim() === "" ? Number.NaN : Number(value);
  if (!(limitUsd > 0 && limitUsd <= MAX_LIMIT_USD)) {
    refuseFlag(
      `--limit-usd must be an amount in USD above 0 and at most ${MAX_LIMIT_USD}, not "${value}"`,
      ["limitUsd"],
    );
  }
  return limitUsd;
};

/** How many rows are judged and the most they may cost. */
export const readTestLimits = ({
  limit,
  limitUsd,
}: Pick<MonitorTestFlags, "limit" | "limitUsd">): Pick<TestMonitorBody, "limit" | "limitUsd"> => {
  const rows = readWholeNumber({ flag: "limit", value: limit, max: MAX_ROWS });
  const spending = readLimitUsd(limitUsd);
  return {
    ...(rows === undefined ? {} : { limit: rows }),
    ...(spending === undefined ? {} : { limitUsd: spending }),
  };
};

export const readWindow = (days: string | undefined): Pick<TestMonitorBody, "window"> => {
  const count = readWholeNumber({ flag: "days", value: days, max: MAX_DAYS });
  return count === undefined ? {} : { window: { days: count } };
};

/** The ids of a flag, undefined without the flag. An empty list would judge the newest matches. */
const readIds = ({
  flag,
  name,
  value,
}: {
  flag: string;
  name: keyof MonitorTestFlags;
  value: string | undefined;
}): string[] | undefined => {
  if (value === undefined) return undefined;
  const ids = value
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  return ids.length === 0 ? refuseFlag(`${flag} names no id`, [name]) : ids;
};

/** The previewed traces to judge in place of the newest matches. */
export const readPickedTraces = ({
  traceIds,
  conversationIds,
}: MonitorTestFlags): Pick<TestMonitorBody, "traceIds" | "conversationIds"> => {
  const traces = readIds({ flag: "--trace-ids", name: "traceIds", value: traceIds });
  const conversations = readIds({
    flag: "--conversation-ids",
    name: "conversationIds",
    value: conversationIds,
  });
  if (conversations !== undefined && traces === undefined) {
    refuseFlag("--conversation-ids needs --trace-ids. On its own it picks nothing", ["traceIds"]);
  }
  return {
    ...(traces === undefined ? {} : { traceIds: traces }),
    ...(conversations === undefined ? {} : { conversationIds: conversations }),
  };
};

/** `--column input=question`, once for each variable the evaluator reads. */
export const readColumns = (pairs: readonly string[] | undefined): Record<string, string> => {
  const columns = (pairs ?? []).map((pair) => {
    const at = pair.indexOf("=");
    const variable = pair.slice(0, at).trim();
    const column = pair.slice(at + 1).trim();
    if (at < 1 || !variable || !column) {
      refuseFlag(`--column must be <variable>=<dataset column>, not "${pair}"`, ["column"]);
    }
    return [variable, column] as const;
  });
  if (columns.length === 0) {
    refuseFlag(
      "--dataset needs --column <variable>=<dataset column> for each variable the evaluator reads",
      ["column"],
    );
  }
  return Object.fromEntries(columns);
};

const FLAG_NAMES = {
  query: "--query",
  queryFile: "--query-file",
  level: "--level",
  schedule: "--schedule",
  timezone: "--timezone",
  windowDays: "--window-days",
  onlyWhen: "--only-when",
  evaluatorId: "--evaluator-id",
  evaluatorLabel: "--evaluator-label",
  evaluatorVersion: "--evaluator-version",
  evaluatorType: "--evaluator-type",
  settings: "--settings",
} as const satisfies Record<keyof MonitorSubjectFlags, string>;

/** A value as a shell reads it back, for a command the answer suggests. */
export const quoted = (value: string): string =>
  /^[\w./:@-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`;

const WIDER_DAYS = 30;

/** What to run when nothing matched: the same over more days, else a look at the query itself. */
export const nextWithoutMatches = ({
  monitorId,
  flags,
  canWiden = true,
}: {
  monitorId: string | undefined;
  flags: MonitorTestFlags;
  /** False when newer matches were all read already, so older days would change nothing. */
  canWiden?: boolean;
}): string => {
  if (canWiden && Number(flags.days ?? 0) < WIDER_DAYS) {
    const subject = `${monitorId ? ` ${monitorId}` : ""}${subjectFlagsText(flags)}`;
    return `langwatch monitor preview${subject} --days ${WIDER_DAYS}`;
  }
  return monitorId ? `langwatch monitor get ${monitorId}` : "langwatch monitor check-query --help";
};

/** The subject's flags as they were typed, for the command that carries on with it. */
export const subjectFlagsText = (flags: MonitorSubjectFlags): string =>
  (Object.keys(FLAG_NAMES) as (keyof MonitorSubjectFlags)[])
    .flatMap((name) => {
      const value = flags[name];
      return value === undefined ? [] : [` ${FLAG_NAMES[name]} ${quoted(value)}`];
    })
    .join("");
