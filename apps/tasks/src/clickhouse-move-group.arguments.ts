import { parseArgs } from "node:util";

import type { MoveDirection } from "@langwatch/clickhouse-migrations";

import { limitOf, type ReadLimits } from "./clickhouse-copy-organization.arguments.ts";
import {
  goneAfterMsOf,
  READ_LIMIT_FLAGS,
  readLimitsOf,
} from "./clickhouse-move-organization.arguments.ts";

const USAGE =
  "clickhouse-move-group --placement <placement id> [--to placement|shared] [--orgs <id,id>] " +
  "[--group-size <n>] [--groups <n>] [--most-failures <n>] [--dry-run=false | --prepare | --check | --undo] " +
  "[--gone-after-minutes <n>] [--max-threads <n>] [--max-read-mib-per-second <n>] " +
  "[--max-memory-mib <n>] [--max-server-memory-percent <n>] [--min-free-disk-percent <n>]";

/** Their ids go into each statement of a move, whose length a server bounds. */
const MOST_IN_A_GROUP = 500;
const DEFAULT_GROUP_SIZE = 200;
const DEFAULT_MOST_FAILURES = 5;

export interface MoveGroupArguments extends ReadLimits {
  readonly placementId: string;
  readonly direction: MoveDirection;
  /**
   * `plan` writes nothing: it names the next group and how long its writes would wait. `prepare`
   * gives the placement's empty tables the shared server's shape, and moves nobody. `check` reads
   * whether the server a group left has rows that the new one lacks.
   */
  readonly action: "plan" | "prepare" | "check" | "run" | "undo";
  /** The one group to move; empty, and each group is read from Postgres. */
  readonly organizationIds: readonly string[];
  readonly groupSize: number;
  /** How many groups to begin; the parts of a group that failed are not counted. */
  readonly groups: number;
  /** The task stops once this many organizations could not move. */
  readonly mostFailures: number;
  readonly goneAfterMs: number | undefined;
}

function countOf({
  value,
  flag,
  fallback,
}: {
  value: string | undefined;
  flag: string;
  fallback: number;
}): number {
  const count = limitOf({ value, flag, fallback });
  if (count < 1) throw new Error(`${flag} takes 1 or more. Usage: ${USAGE}`);
  return count;
}

const OWN_RUNS = ["prepare", "check", "undo"] as const;

function actionOf(
  values: Record<(typeof OWN_RUNS)[number], boolean> & { "dry-run"?: string | undefined },
) {
  const dryRun = values["dry-run"];
  const [action, another] = OWN_RUNS.filter((each) => values[each]);
  if (another !== undefined) {
    throw new Error(`--${action} and --${another} are two runs. Usage: ${USAGE}`);
  }
  if (action !== undefined) {
    if (dryRun === undefined) return action;
    throw new Error(`--${action} has no dry run: leave --dry-run out. Usage: ${USAGE}`);
  }
  if (dryRun === "false") return "run" as const;
  if (dryRun === undefined || dryRun === "true") return "plan" as const;
  throw new Error(`--dry-run takes true or false. Usage: ${USAGE}`);
}

/** The group task's flags. Spec: specs/private-dataplane/clickhouse-placement-moves.feature */
export function parseMoveGroupArguments(args: readonly string[]): MoveGroupArguments {
  const { values } = parseArgs({
    args: [...args],
    options: {
      placement: { type: "string" },
      to: { type: "string" },
      orgs: { type: "string" },
      "group-size": { type: "string" },
      groups: { type: "string" },
      "most-failures": { type: "string" },
      "dry-run": { type: "string" },
      prepare: { type: "boolean", default: false },
      check: { type: "boolean", default: false },
      undo: { type: "boolean", default: false },
      "gone-after-minutes": { type: "string" },
      ...READ_LIMIT_FLAGS,
    },
    strict: true,
  });
  const { placement, to = "placement", orgs } = values;
  if (placement === undefined || !["placement", "shared"].includes(to)) {
    throw new Error(`Usage: ${USAGE}`);
  }
  if (values.check && values.to !== undefined) {
    throw new Error(`--check knows which way a group moved: leave --to out. Usage: ${USAGE}`);
  }
  const named = (orgs ?? "").split(",").map((id) => id.trim());
  const organizationIds = [...new Set(named.filter((id) => id !== ""))];
  if (orgs !== undefined && organizationIds.length === 0) {
    throw new Error(`--orgs names no organization. Usage: ${USAGE}`);
  }
  const groupSize = countOf({
    value: values["group-size"],
    flag: "--group-size",
    fallback: DEFAULT_GROUP_SIZE,
  });
  const action = actionOf(values);
  // A check looks at each switch by itself, and one switch never had more.
  const atOnce = action === "check" ? 0 : organizationIds.length;
  if (Math.max(groupSize, atOnce) > MOST_IN_A_GROUP) {
    throw new Error(`One group takes ${MOST_IN_A_GROUP} organizations or fewer. Usage: ${USAGE}`);
  }
  return {
    placementId: placement,
    direction: to === "placement" ? "out" : "back",
    action,
    organizationIds,
    groupSize,
    groups: countOf({ value: values.groups, flag: "--groups", fallback: 1 }),
    mostFailures: countOf({
      value: values["most-failures"],
      flag: "--most-failures",
      fallback: DEFAULT_MOST_FAILURES,
    }),
    goneAfterMs: goneAfterMsOf(values["gone-after-minutes"]),
    ...readLimitsOf(values),
  };
}
