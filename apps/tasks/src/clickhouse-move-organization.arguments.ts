import { parseArgs } from "node:util";

import type { MoveDirection } from "@langwatch/clickhouse-migrations";
import { type Instant, Temporal } from "@langwatch/time";

import {
  limitOf,
  READ_LIMIT_DEFAULTS,
  type ReadLimits,
} from "./clickhouse-copy-organization.arguments.ts";

const USAGE =
  "clickhouse-move-organization --org <organizationId> --label <label> [--to staged|shared] " +
  "[--dry-run=false | --undo] [--copy-began-at <time>] [--gone-after-minutes <n>] [--max-threads <n>] " +
  "[--max-read-mib-per-second <n>] [--max-memory-mib <n>] " +
  "[--max-server-memory-percent <n>] [--min-free-disk-percent <n>]";

/** Past a process's liveness kill and past the longest statement, which may run for 10 minutes. */
const LEAST_GONE_AFTER_MINUTES = 11;

export function goneAfterMsOf(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const minutes = limitOf({ value, flag: "--gone-after-minutes", fallback: 0 });
  if (minutes < LEAST_GONE_AFTER_MINUTES) {
    throw new Error(
      `--gone-after-minutes takes ${LEAST_GONE_AFTER_MINUTES} or more: a process that is silent for less can still write`,
    );
  }
  return minutes * 60_000;
}

function copyBeganAtOf(value: string | undefined): Instant | undefined {
  if (value === undefined) return undefined;
  try {
    return Temporal.Instant.from(value);
  } catch {
    throw new Error("--copy-began-at takes a time with its zone, such as 2027-01-31T09:00:00Z");
  }
}

export interface MoveOrganizationArguments extends ReadLimits {
  readonly organizationId: string;
  readonly label: string;
  readonly direction: MoveDirection;
  /** `plan` writes nothing: it reports the move and how long writes would wait. */
  readonly action: "plan" | "run" | "undo";
  /** How long a process must be silent to have died; undefined takes the driver's own. */
  readonly goneAfterMs: number | undefined;
  /** When a first copy began that failed: what it brought over is kept where it is the same. */
  readonly copyBeganAt: Instant | undefined;
}

/** The flags of the read limits, which every task that moves rows takes. */
export const READ_LIMIT_FLAGS = {
  "max-threads": { type: "string" },
  "max-read-mib-per-second": { type: "string" },
  "max-memory-mib": { type: "string" },
  "max-server-memory-percent": { type: "string" },
  "min-free-disk-percent": { type: "string" },
} as const;

export function readLimitsOf(
  values: Readonly<Partial<Record<keyof typeof READ_LIMIT_FLAGS, string | undefined>>>,
): ReadLimits {
  return {
    maxThreads: limitOf({
      value: values["max-threads"],
      flag: "--max-threads",
      fallback: READ_LIMIT_DEFAULTS.maxThreads,
    }),
    maxReadMibPerSecond: limitOf({
      value: values["max-read-mib-per-second"],
      flag: "--max-read-mib-per-second",
      fallback: READ_LIMIT_DEFAULTS.maxReadMibPerSecond,
    }),
    maxMemoryMib: limitOf({
      value: values["max-memory-mib"],
      flag: "--max-memory-mib",
      fallback: READ_LIMIT_DEFAULTS.maxMemoryMib,
    }),
    maxServerMemoryPercent: limitOf({
      value: values["max-server-memory-percent"],
      flag: "--max-server-memory-percent",
      fallback: READ_LIMIT_DEFAULTS.maxServerMemoryPercent,
    }),
    minFreeDiskPercent: limitOf({
      value: values["min-free-disk-percent"],
      flag: "--min-free-disk-percent",
      fallback: READ_LIMIT_DEFAULTS.minFreeDiskPercent,
    }),
  };
}

/** The move task's flags. Spec: specs/private-dataplane/clickhouse-live-switch.feature */
export function parseMoveOrganizationArguments(args: readonly string[]): MoveOrganizationArguments {
  const { values } = parseArgs({
    args: [...args],
    options: {
      org: { type: "string" },
      label: { type: "string" },
      to: { type: "string", default: "staged" },
      "dry-run": { type: "string" },
      undo: { type: "boolean", default: false },
      "copy-began-at": { type: "string" },
      "gone-after-minutes": { type: "string" },
      ...READ_LIMIT_FLAGS,
    },
    strict: true,
  });
  const { org, label, to } = values;
  const { "dry-run": dryRun = "true", undo } = values;
  if (org === undefined || label === undefined || !["staged", "shared"].includes(to)) {
    throw new Error(`Usage: ${USAGE}`);
  }
  if (dryRun !== "true" && dryRun !== "false") {
    throw new Error(`--dry-run takes true or false. Usage: ${USAGE}`);
  }
  if (undo && values["dry-run"] !== undefined) {
    throw new Error(`--undo has no dry run: leave --dry-run out. Usage: ${USAGE}`);
  }
  const run = dryRun === "false" ? "run" : "plan";
  return {
    organizationId: org,
    label,
    direction: to === "staged" ? "out" : "back",
    action: undo ? "undo" : run,
    goneAfterMs: goneAfterMsOf(values["gone-after-minutes"]),
    copyBeganAt: copyBeganAtOf(values["copy-began-at"]),
    ...readLimitsOf(values),
  };
}
