import { parseArgs } from "node:util";

import { createLogger } from "@langwatch/observability";
import { Task } from "@langwatch/task";

import type { DataRetentionModule } from "../app/data-retention.app.ts";
import type { StoredRetentionRepairInput } from "../services/stored-retention-repair.service.ts";

const logger = createLogger("langwatch:data-retention:stored-repair");
/** The longest a timer can wait: 2^31 - 1 ms. */
const MOST_MINUTES = 35_791;
const RULES_NOTE =
  "Don't put the delete rule back with a plain ALTER. The script for it follows separately.";

type Repairs = Pick<DataRetentionModule, "repairStoredRetention">;
type Partition = Readonly<{ table: string; partitionId: string }>;

/**
 * Raises stored rows on fewer days than their project's setting, on one ClickHouse server.
 * Spec: modules/data-retention/specs/stored-retention-repair.feature
 */
export class StoredRetentionRepairTask extends Task {
  readonly name = "stored-retention-repair";
  readonly description =
    "Raises stored rows to their project's retention. Shows its plan only, unless --apply is given. " +
    "Flags: --apply, --organization <id> (its own ClickHouse server), --table <name> (repeatable), " +
    "--partition <id>, --minutes <n> (240).";

  private constructor(private readonly repairs: Repairs) {
    super();
  }

  static create({ repairs }: { repairs: Repairs }): StoredRetentionRepairTask {
    return new StoredRetentionRepairTask(repairs);
  }

  async run({ args, signal }: { args: readonly string[]; signal: AbortSignal }): Promise<void> {
    const input = repairArguments(args);
    const report = await this.repairs.repairStoredRetention({ ...input, signal });
    const { partitions, ...summary } = report;
    logger.info(
      {
        ...summary,
        clickhouseServer: input.organizationId ?? "shared",
        partitions: partitions.length,
        shortRows: totalOf(partitions.map((each) => each.shortRows)),
        leftRows: totalOf(partitions.map((each) => each.leftRows)),
        rewriteBytes: totalOf(partitions.map((each) => each.rewriteBytes)),
      },
      report.applied ? "Stored retention repaired" : "Stored retention repair planned",
    );
    if (report.applied) logger.warn(RULES_NOTE);
    const short = report.applied ? partitions.filter(({ leftRows }) => leftRows > 0) : [];
    const unfinished = [
      ...named({ partitions: report.unread, what: "were not read" }),
      ...named({ partitions: short, what: "still hold short rows" }),
    ];
    if (unfinished.length > 0) {
      throw new Error(
        `Keep the delete rules off and run the repair again: ${unfinished.join("; ")}`,
      );
    }
  }
}

export function repairArguments(
  args: readonly string[],
): Omit<StoredRetentionRepairInput, "signal"> {
  const { values } = parseArgs({
    args: [...args],
    options: {
      apply: { type: "boolean", default: false },
      organization: { type: "string" },
      table: { type: "string", multiple: true },
      partition: { type: "string" },
      minutes: { type: "string" },
    },
  });
  if (values.partition !== undefined && values.table?.length !== 1) {
    throw new Error("--partition needs exactly one --table");
  }
  const maxMinutes = Number(values.minutes ?? Number.NaN);
  if (values.minutes !== undefined && !(maxMinutes > 0 && maxMinutes <= MOST_MINUTES)) {
    throw new Error(`--minutes needs a number above 0 and up to ${MOST_MINUTES}`);
  }
  if (values.organization === "") throw new Error("--organization needs an id");
  return {
    apply: values.apply,
    ...(values.organization === undefined ? {} : { organizationId: values.organization }),
    ...(values.minutes === undefined ? {} : { maxMinutes }),
    ...(values.table === undefined ? {} : { tables: values.table }),
    ...(values.partition === undefined ? {} : { partitionId: values.partition }),
  };
}

function named({ partitions, what }: { partitions: readonly Partition[]; what: string }): string[] {
  if (partitions.length === 0) return [];
  const names = partitions.map(({ table, partitionId }) => `${table} ${partitionId}`);
  return [`${names.length} partitions ${what}: ${names.join(", ")}`];
}

const totalOf = (values: readonly number[]): number =>
  values.reduce((total, value) => total + value, 0);
