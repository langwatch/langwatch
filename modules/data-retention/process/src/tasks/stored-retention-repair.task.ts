import { parseArgs } from "node:util";

import { createLogger } from "@langwatch/observability";
import { Task } from "@langwatch/task";

import type { DataRetentionModule } from "../app/data-retention.app.ts";
import type { StoredRetentionRepairInput } from "../services/stored-retention-repair.service.ts";

const logger = createLogger("langwatch:data-retention:stored-repair");

type Repairs = Pick<DataRetentionModule, "repairStoredRetention">;

/**
 * Raises stored rows on fewer days than their project's setting, on the shared ClickHouse servers.
 * Spec: modules/data-retention/specs/stored-retention-repair.feature
 */
export class StoredRetentionRepairTask extends Task {
  readonly name = "stored-retention-repair";
  readonly description =
    "Raises stored rows to their project's retention. Shows its plan only, unless --apply is given. " +
    "Flags: --apply, --table <name> (repeatable), --partition <id>, --minutes <n> (240).";

  private constructor(private readonly repairs: Repairs) {
    super();
  }

  static create({ repairs }: { repairs: Repairs }): StoredRetentionRepairTask {
    return new StoredRetentionRepairTask(repairs);
  }

  async run({ args, signal }: { args: readonly string[]; signal: AbortSignal }): Promise<void> {
    const report = await this.repairs.repairStoredRetention({ ...repairArguments(args), signal });
    const { partitions, ...summary } = report;
    logger.info(
      {
        ...summary,
        partitions: partitions.length,
        shortRows: totalOf(partitions.map((each) => each.shortRows)),
        leftRows: totalOf(partitions.map((each) => each.leftRows)),
        rewriteBytes: totalOf(partitions.map((each) => each.rewriteBytes)),
      },
      report.applied ? "Stored retention repaired" : "Stored retention repair planned",
    );
    if (report.unread.length > 0) {
      const named = report.unread.map(({ table, partitionId }) => `${table} ${partitionId}`);
      throw new Error(
        `${named.length} partitions were not read, run the repair again for them: ${named.join(", ")}`,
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
      table: { type: "string", multiple: true },
      partition: { type: "string" },
      minutes: { type: "string" },
    },
  });
  if (values.partition !== undefined && values.table?.length !== 1) {
    throw new Error("--partition needs exactly one --table");
  }
  const maxMinutes = Number(values.minutes ?? Number.NaN);
  if (values.minutes !== undefined && !(maxMinutes > 0)) {
    throw new Error("--minutes needs a number above 0");
  }
  return {
    apply: values.apply,
    ...(values.minutes === undefined ? {} : { maxMinutes }),
    ...(values.table === undefined ? {} : { tables: values.table }),
    ...(values.partition === undefined ? {} : { partitionId: values.partition }),
  };
}

const totalOf = (values: readonly number[]): number =>
  values.reduce((total, value) => total + value, 0);
