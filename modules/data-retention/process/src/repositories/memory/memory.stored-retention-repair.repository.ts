import { keepsLonger } from "../../rules/retention-period.rules.ts";
import type {
  RepairDisk,
  RepairPart,
  RepairPartRows,
  RepairTable,
  RepairUpdate,
  RepairUpdateLog,
  StoredRetentionRepairRepository,
} from "../stored-retention-repair.repository.ts";
import { StoredRetentionReadOverLimitError } from "../stored-retention.repository.ts";

const GIB = 1024 ** 3;
const ONE_BLOCK = { first: 1, last: 1 };

/** Rows a test stores in one part, which share a project, a kind and their days. */
export type MemoryRepairRows = RepairPartRows & Readonly<{ table: string; partitionId: string }>;

/** Stored rows a test put there, raised as the live store raises them. */
export class MemoryStoredRetentionRepairRepository implements StoredRetentionRepairRepository {
  static create({
    rows = [],
  }: {
    rows?: readonly MemoryRepairRows[];
  } = {}): MemoryStoredRetentionRepairRepository {
    return new MemoryStoredRetentionRepairRepository([...rows]);
  }

  private constructor(public rows: MemoryRepairRows[]) {}

  /** What the servers answer; tests set them. */
  readonly tablesWithDeleteRule = new Set<string>();
  readonly runningOn = new Set<string>();
  disks: RepairDisk[] = [{ name: "replica-1/default", freeBytes: 80 * GIB, totalBytes: 100 * GIB }];
  partBytes = GIB;
  /** A read of more rows than this stops at its limit. */
  rowLimit = Number.POSITIVE_INFINITY;
  isUpdateDone = true;
  failReason: string | null = null;
  unreachable: string | null = null;
  /** Runs when an update is sent, before it changes a row. */
  onRaise: (input: { table: string; partitionId: string }) => void = () => undefined;
  indexKeptForever = 0;
  isPartLogReadable = true;
  mayFlushPartLogs = true;
  isUpdateLogged = true;
  /** Rows every update drops. */
  lostRows = 0;
  readonly raised: { table: string; partitionId: string }[] = [];
  /** Organizations with a server of their own; tests add them. */
  readonly ownServers = new Map<string, MemoryStoredRetentionRepairRepository>();

  onServerOf({
    organizationId,
  }: {
    organizationId: string;
  }): MemoryStoredRetentionRepairRepository {
    const own = this.ownServers.get(organizationId);
    if (!own)
      throw new Error(`The organization ${organizationId} has no ClickHouse server of its own`);
    return own;
  }

  async findTables(): Promise<RepairTable[]> {
    if (this.unreachable !== null) throw new Error(this.unreachable);
    return distinct(this.rows.map(({ table }) => table)).map((table) => ({
      table,
      hasDeleteRule: this.tablesWithDeleteRule.has(table),
      isEventLogIndex: table === "event_log_id_index",
    }));
  }

  async findPartitionIds({ table }: { table: string }): Promise<string[]> {
    return distinct(
      this.rows.filter((row) => row.table === table).map(({ partitionId }) => partitionId),
    );
  }

  async countPartition({
    part,
    ...partition
  }: Parameters<StoredRetentionRepairRepository["countPartition"]>[0]): Promise<RepairPartRows[]> {
    const read = this.#rowsOf(partition).filter((row) => part === undefined || row.part === part);
    if (read.reduce((total, { rows }) => total + rows, 0) > this.rowLimit) {
      throw new StoredRetentionReadOverLimitError({ table: partition.table, cause: undefined });
    }
    return read.map(({ table: _table, partitionId: _partition, ...row }) => row);
  }

  async findParts(input: { table: string; partitionId: string }): Promise<RepairPart[]> {
    return distinct(this.#rowsOf(input).map(({ part }) => part)).map((part) => ({
      part,
      rewriteBytes: this.partBytes,
      rows: this.#rowsOf(input)
        .filter((row) => row.part === part)
        .reduce((total, { rows }) => total + rows, 0),
      blocks: ONE_BLOCK,
    }));
  }

  async findDisks(): Promise<RepairDisk[]> {
    return this.disks;
  }

  async hasRunningUpdate({ table }: { table: string }): Promise<boolean> {
    return this.runningOn.has(table);
  }

  async startRaise({
    raises,
    ...partition
  }: Parameters<StoredRetentionRepairRepository["startRaise"]>[0]): Promise<void> {
    const { table, partitionId } = partition;
    this.raised.push({ table, partitionId });
    this.onRaise(partition);
    if (this.failReason !== null) return;
    const reached = new Set(this.#rowsOf(partition));
    this.rows = this.rows.map((row) => {
      const days = raises
        .find(({ retentionClass }) => retentionClass === row.retentionClass)
        ?.daysByProject.get(row.projectId);
      const isRaised =
        reached.has(row) &&
        days !== undefined &&
        keepsLonger({ days, thanDays: row.retentionDays });
      return isRaised ? { ...row, retentionDays: days } : row;
    });
  }

  async startKeepingIndexForever(): Promise<void> {
    this.indexKeptForever += 1;
  }

  async findUpdate(): Promise<RepairUpdate> {
    return { isDone: this.isUpdateDone && this.failReason === null, failReason: this.failReason };
  }

  async countPartLogs(): Promise<{ replicas: number; readable: number }> {
    return { replicas: 1, readable: this.isPartLogReadable ? 1 : 0 };
  }

  async flushPartLogs(): Promise<void> {
    if (!this.mayFlushPartLogs) throw new Error("Not enough privileges");
  }

  async findUpdateLog(partition: { table: string; partitionId: string }): Promise<RepairUpdateLog> {
    const entries = (await this.findParts(partition)).flatMap(({ part, rows, blocks }) => {
      const stored = { replica: "replica-1", part, source: "", blocks, readRows: 0, rows };
      const written = { ...stored, part: `${part}_1`, source: part, readRows: rows };
      return [
        { ...stored, version: 0, isMutation: false },
        { ...written, version: 1, isMutation: true, rows: rows - this.lostRows },
      ];
    });
    return { version: 1, replicas: 1, entries: this.isUpdateLogged ? entries : [] };
  }

  #rowsOf({ table, partitionId }: { table: string; partitionId: string }): MemoryRepairRows[] {
    return this.rows.filter((row) => row.table === table && row.partitionId === partitionId);
  }
}

function distinct(names: readonly string[]): string[] {
  return [...new Set(names)].toSorted((left, right) => left.localeCompare(right));
}
