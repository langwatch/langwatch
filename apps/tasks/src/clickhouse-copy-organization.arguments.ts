import { parseArgs } from "node:util";

import { Temporal } from "@langwatch/time";

/** Which way the rows go: from shared to the organization's own server, or back to shared. */
export type CopyDirection = "out" | "back";

/** One statement runs at a time, so these are what a copy takes from the shared server. */
const DEFAULT_MAX_THREADS = 2;
const DEFAULT_MAX_READ_MIB_PER_SECOND = 50;
const DEFAULT_MAX_MEMORY_MIB = 1024;
/** What is left has to hold what the copy takes and what customers' statements add beside it. */
const DEFAULT_MAX_SERVER_MEMORY_PERCENT = 80;
const DEFAULT_MIN_FREE_DISK_PERCENT = 10;

const COMMON_USAGE =
  "[--since <ISO time>] [--until <ISO time>] [--exclude <table,table>] " +
  `[--max-threads <n, ${DEFAULT_MAX_THREADS} unless given>] ` +
  `[--max-read-mib-per-second <n, ${DEFAULT_MAX_READ_MIB_PER_SECOND} unless given>] ` +
  `[--max-memory-mib <n, ${DEFAULT_MAX_MEMORY_MIB} unless given>] ` +
  `[--max-server-memory-percent <n, ${DEFAULT_MAX_SERVER_MEMORY_PERCENT} unless given>] ` +
  `[--min-free-disk-percent <n, ${DEFAULT_MIN_FREE_DISK_PERCENT} unless given>] (0 lifts a limit)`;

const USAGE: Record<CopyDirection, string> = {
  out: `clickhouse-copy-organization --org <organizationId> --label <label> [--dry-run=false] ${COMMON_USAGE}`,
  back: `clickhouse-copy-organization-back --org <organizationId> --label <label> [--dry-run=false] [--replace-existing] ${COMMON_USAGE}`,
};

/** What each statement of a copy may take from either server. */
export interface ReadLimits {
  /** Threads each statement reads with; 0 for the server's own number. */
  readonly maxThreads: number;
  /** Disk read speed of each statement; 0 for no limit. */
  readonly maxReadMibPerSecond: number;
  /** Memory of each statement; 0 for the server's own limit. */
  readonly maxMemoryMib: number;
  /** The copy waits while a server uses more of its memory than this; 0 never waits. */
  readonly maxServerMemoryPercent: number;
  /** What a full copy must leave free on each disk of the target; 0 does not ask. */
  readonly minFreeDiskPercent: number;
}

export const READ_LIMIT_DEFAULTS: ReadLimits = {
  maxThreads: DEFAULT_MAX_THREADS,
  maxReadMibPerSecond: DEFAULT_MAX_READ_MIB_PER_SECOND,
  maxMemoryMib: DEFAULT_MAX_MEMORY_MIB,
  maxServerMemoryPercent: DEFAULT_MAX_SERVER_MEMORY_PERCENT,
  minFreeDiskPercent: DEFAULT_MIN_FREE_DISK_PERCENT,
};

export interface CopyOrganizationArguments extends ReadLimits {
  organizationId: string;
  label: string;
  dryRun: boolean;
  since: string | undefined;
  until: string | undefined;
  excluded: string[];
  /** Back only: delete the organization's rows on shared before a full copy. */
  replaceExisting: boolean;
}

/** A flag combination the copy refuses, named by a stable code. */
class CopyOrganizationArgumentError extends Error {
  constructor(
    readonly code: "replace_existing_with_window" | "limit_not_a_whole_number",
    message: string,
  ) {
    super(message);
    this.name = "CopyOrganizationArgumentError";
  }
}

function isoOrUndefined({ value, flag }: { value: string | undefined; flag: string }) {
  if (value === undefined) return undefined;
  try {
    return Temporal.Instant.from(value).toString();
  } catch {
    throw new Error(`${flag} is not an ISO time with a zone: ${value}`);
  }
}

export function limitOf({
  value,
  flag,
  fallback,
}: {
  value: string | undefined;
  flag: string;
  fallback: number;
}): number {
  if (value === undefined) return fallback;
  if (/^\d{1,6}$/.test(value)) return Number(value);
  throw new CopyOrganizationArgumentError(
    "limit_not_a_whole_number",
    `${flag} takes a whole number, and 0 for no limit: ${value}`,
  );
}

/**
 * The copy task's flags. `--dry-run` is on unless it is given as `false`. `--replace-existing`
 * belongs to the copy back and takes no window, since it deletes the organization's rows first.
 * Spec: specs/private-dataplane/clickhouse-organization-copy.feature
 */
export function parseCopyOrganizationArguments(
  args: readonly string[],
  { direction = "out" }: { direction?: CopyDirection } = {},
): CopyOrganizationArguments {
  const usage = USAGE[direction];
  const { values } = parseArgs({
    args: [...args],
    options: {
      org: { type: "string" },
      label: { type: "string" },
      "dry-run": { type: "string", default: "true" },
      since: { type: "string" },
      until: { type: "string" },
      exclude: { type: "string" },
      "max-threads": { type: "string" },
      "max-read-mib-per-second": { type: "string" },
      "max-memory-mib": { type: "string" },
      "max-server-memory-percent": { type: "string" },
      "min-free-disk-percent": { type: "string" },
      ...(direction === "back" ? { "replace-existing": { type: "boolean" as const } } : {}),
    },
    strict: true,
  });
  if (values.org === undefined || values.label === undefined) throw new Error(`Usage: ${usage}`);
  if (values["dry-run"] !== "true" && values["dry-run"] !== "false") {
    throw new Error(`--dry-run takes true or false. Usage: ${usage}`);
  }
  const replaceExisting = values["replace-existing"] === true;
  if (replaceExisting && (values.since !== undefined || values.until !== undefined)) {
    throw new CopyOrganizationArgumentError(
      "replace_existing_with_window",
      `--replace-existing deletes every row of the organization first, so it takes no --since or --until. Usage: ${usage}`,
    );
  }
  return {
    organizationId: values.org,
    label: values.label,
    dryRun: values["dry-run"] !== "false",
    since: isoOrUndefined({ value: values.since, flag: "--since" }),
    until: isoOrUndefined({ value: values.until, flag: "--until" }),
    excluded: (values.exclude ?? "")
      .split(",")
      .map((name) => name.trim())
      .filter((name) => name !== ""),
    replaceExisting,
    maxThreads: limitOf({
      value: values["max-threads"],
      flag: "--max-threads",
      fallback: DEFAULT_MAX_THREADS,
    }),
    maxReadMibPerSecond: limitOf({
      value: values["max-read-mib-per-second"],
      flag: "--max-read-mib-per-second",
      fallback: DEFAULT_MAX_READ_MIB_PER_SECOND,
    }),
    maxMemoryMib: limitOf({
      value: values["max-memory-mib"],
      flag: "--max-memory-mib",
      fallback: DEFAULT_MAX_MEMORY_MIB,
    }),
    maxServerMemoryPercent: limitOf({
      value: values["max-server-memory-percent"],
      flag: "--max-server-memory-percent",
      fallback: DEFAULT_MAX_SERVER_MEMORY_PERCENT,
    }),
    minFreeDiskPercent: limitOf({
      value: values["min-free-disk-percent"],
      flag: "--min-free-disk-percent",
      fallback: DEFAULT_MIN_FREE_DISK_PERCENT,
    }),
  };
}

/** What every statement of the copy carries, on either server, counts included. */
export function readLimitSettingsOf({
  maxThreads,
  maxReadMibPerSecond,
  maxMemoryMib,
}: ReadLimits): {
  max_threads?: number;
  max_local_read_bandwidth?: string;
  max_memory_usage?: string;
} {
  return {
    ...(maxThreads > 0 ? { max_threads: maxThreads } : {}),
    ...(maxReadMibPerSecond > 0
      ? { max_local_read_bandwidth: String(maxReadMibPerSecond * 1024 * 1024) }
      : {}),
    ...(maxMemoryMib > 0 ? { max_memory_usage: String(maxMemoryMib * 1024 * 1024) } : {}),
  };
}
