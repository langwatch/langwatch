import { parseArgs } from "node:util";

import type { MoveDirection } from "@langwatch/clickhouse-migrations";

import {
  limitOf,
  READ_LIMIT_DEFAULTS,
  type ReadLimits,
} from "./clickhouse-copy-organization.arguments.ts";

const USAGE =
  "clickhouse-move-organization --org <organizationId> --label <label> [--to staged|shared] " +
  "[--dry-run=false | --undo] [--gone-after-minutes <n>] [--max-threads <n>] " +
  "[--max-read-mib-per-second <n>]";

export interface MoveOrganizationArguments extends ReadLimits {
  readonly organizationId: string;
  readonly label: string;
  readonly direction: MoveDirection;
  /** `plan` writes nothing: it reports the move, who follows it and how long writes would wait. */
  readonly action: "plan" | "run" | "undo";
  /** How long a process must be silent to have died; undefined takes the driver's own. */
  readonly goneAfterMs: number | undefined;
}

/** The move task's flags. Spec: specs/private-dataplane/clickhouse-live-switch.feature */
export function parseMoveOrganizationArguments(args: readonly string[]): MoveOrganizationArguments {
  const { values } = parseArgs({
    args: [...args],
    options: {
      org: { type: "string" },
      label: { type: "string" },
      to: { type: "string", default: "staged" },
      "dry-run": { type: "string", default: "true" },
      undo: { type: "boolean", default: false },
      "gone-after-minutes": { type: "string" },
      "max-threads": { type: "string" },
      "max-read-mib-per-second": { type: "string" },
    },
    strict: true,
  });
  const { org, label, to } = values;
  const dryRun = values["dry-run"];
  if (org === undefined || label === undefined || !["staged", "shared"].includes(to)) {
    throw new Error(`Usage: ${USAGE}`);
  }
  if (dryRun !== "true" && dryRun !== "false") {
    throw new Error(`--dry-run takes true or false. Usage: ${USAGE}`);
  }
  const minutes = values["gone-after-minutes"];
  const run = dryRun === "false" ? "run" : "plan";
  return {
    organizationId: org,
    label,
    direction: to === "staged" ? "out" : "back",
    action: values.undo ? "undo" : run,
    goneAfterMs:
      minutes === undefined
        ? undefined
        : limitOf({ value: minutes, flag: "--gone-after-minutes", fallback: 0 }) * 60_000,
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
  };
}
