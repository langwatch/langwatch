import type { StoredRetentionClass } from "@langwatch/data-retention-contract";

/** A table the repair covers, as every replica of the server defines it. */
export type RepairTable = Readonly<{
  table: string;
  /** Whether any replica still deletes, moves or folds this table's rows by date. */
  hasDeleteRule: boolean;
  /** The event log's id index, which holds no event type. */
  isEventLogIndex: boolean;
}>;

/** One part's rows of one project that share their days, and a kind where the table mixes kinds. */
export type RepairPartRows = Readonly<{
  projectId: string;
  /** Null for a table whose rows all follow the table's own category. */
  retentionClass: StoredRetentionClass | null;
  part: string;
  /** 0 for rows kept forever. */
  retentionDays: number;
  rows: number;
}>;

export type RepairPart = Readonly<{
  part: string;
  /** What an update writes for this part: all of a compact one, the days' column of a wide one. */
  rewriteBytes: number;
  rows: number;
  blocks: PartBlocks;
}>;

/** The inserted blocks a part holds: a merged part holds those of its sources. */
export type PartBlocks = Readonly<{ first: number; last: number }>;

/** A part one replica wrote in an update, or got finished from another. */
export type RepairUpdateEntry = Readonly<{
  replica: string;
  part: string;
  blocks: PartBlocks;
  /** The last update the part holds. */
  version: number;
  /** Written by an update on this replica. */
  isMutation: boolean;
  /** The part an update made this one from; empty for others. */
  source: string;
  readRows: number;
  rows: number;
}>;

export type RepairUpdateLog = Readonly<{
  /** What the update's own parts have as their version; 0 when the update is not listed. */
  version: number;
  replicas: number;
  entries: readonly RepairUpdateEntry[];
}>;

export type RepairDisk = Readonly<{
  /** The replica and disk, as an operator would look for them. */
  name: string;
  freeBytes: number;
  totalBytes: number;
}>;

/** The days each project's rows of one kind are raised to, 0 for forever. */
export type RepairRaise = Readonly<{
  retentionClass: StoredRetentionClass | null;
  daysByProject: ReadonlyMap<string, number>;
}>;

export type RepairUpdate = Readonly<{
  /** Done on every replica. */
  isDone: boolean;
  /** Why it cannot finish on some replica; null while it can. */
  failReason: string | null;
}>;

type Partition = Readonly<{ table: string; partitionId: string }>;

/**
 * Reads and raises the days stored rows are kept, one partition at a time and every project at
 * once, on the shared ClickHouse servers. A read of the servers' state asks every replica and
 * throws when one does not answer.
 */
export interface StoredRetentionRepairRepository {
  /** The same on the organization's own ClickHouse server; throws when it has none. */
  onServerOf(input: { organizationId: string }): StoredRetentionRepairRepository;
  findTables(): Promise<RepairTable[]>;
  findPartitionIds(input: { table: string }): Promise<string[]>;
  /**
   * The partition's rows, or one part's: none when the server asked no longer holds that part.
   * Throws `StoredRetentionReadOverLimitError` when the read stops at its limit.
   */
  countPartition(input: Partition & { part?: string }): Promise<RepairPartRows[]>;
  findParts(input: Partition): Promise<RepairPart[]>;
  /** Every disk of every replica. */
  findDisks(): Promise<RepairDisk[]>;
  hasRunningUpdate(input: { table: string }): Promise<boolean>;
  /**
   * Sends one update that raises the named projects' shorter rows, and does not wait for it.
   * `updateId` is any text no other update holds; it is how the update is found again.
   */
  startRaise(
    input: Partition & { raises: readonly RepairRaise[]; updateId: string },
  ): Promise<void>;
  /**
   * Sends one update that keeps forever the event log index's rows of never-expiring events, and
   * does not wait for it.
   */
  startKeepingIndexForever(input: { updateId: string }): Promise<void>;
  findUpdate(input: { table: string; updateId: string }): Promise<RepairUpdate>;
  /** The replicas that logged a part of any table since yesterday, and how many there are. */
  countPartLogs(): Promise<{ replicas: number; readable: number }>;
  /** Asks every replica to write its part log now; throws where the user may not. */
  flushPartLogs(): Promise<void>;
  /** What the replicas logged about the partition's parts since the update was sent. */
  findUpdateLog(input: Partition & { updateId: string }): Promise<RepairUpdateLog>;
}
