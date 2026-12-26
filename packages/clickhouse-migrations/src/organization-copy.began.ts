/**
 * When a full copy to a staged server began, kept there beside its rows until the copy is recorded:
 * a run after one that failed keeps what is there, and must bring over what was written since.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { type Instant, Temporal } from "@langwatch/time";

import { mergeTreeEngineOf } from "./merge-tree-engine.ts";
import { copyBeganTable } from "./organization-copy.base.ts";
import { rowsOf } from "./organization-copy.replicas.ts";
import { literal, quoted } from "./organization-copy.sql.ts";

export class CopyBeginning {
  constructor(
    private readonly server: {
      readonly client: ClickHouseClient;
      readonly database: string;
      readonly organizationId: string;
    },
  ) {}

  /** Undefined where no copy began, or the last one is recorded. */
  async read(): Promise<Instant | undefined> {
    const { client, database } = this.server;
    const [row] = await rowsOf<{ comment: string }>({
      client,
      query:
        "SELECT comment FROM system.tables WHERE database = {database:String} AND name = {table:String}",
      params: { database, table: this.table() },
    });
    return row === undefined ? undefined : Temporal.Instant.from(row.comment);
  }

  /** The table's comment holds the time, so one statement stores it, and no later one moves it. */
  async save({ at }: { at: Instant }): Promise<void> {
    const { client, database } = this.server;
    const [row] = await rowsOf<{ engine: string }>({
      client,
      query: "SELECT engine FROM system.databases WHERE name = {database:String}",
      params: { database },
    });
    const engine = mergeTreeEngineOf({ replicated: row?.engine === "Replicated" });
    await client.command({
      query: `CREATE TABLE IF NOT EXISTS ${this.named()} (nothing UInt8) ENGINE = ${engine}
        ORDER BY tuple() COMMENT ${literal({ value: at.toString() })}`,
    });
  }

  async drop(): Promise<void> {
    await this.server.client.command({ query: `DROP TABLE IF EXISTS ${this.named()} SYNC` });
  }

  private table(): string {
    return copyBeganTable({ organizationId: this.server.organizationId });
  }

  private named(): string {
    const { database } = this.server;
    return `${quoted({ identifier: database })}.${quoted({ identifier: this.table() })}`;
  }
}
