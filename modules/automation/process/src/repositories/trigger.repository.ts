import type {
  CreateTriggerCommand,
  Trigger,
  TriggerMatchPlan,
  TriggerQueryMigration,
  TriggerSummary,
  UpdateTriggerCommand,
  AutomationUsageCount,
} from "@langwatch/automation-contract";
export type ReportScheduleTarget = {
  id: string;
  projectId: string;
  actionParams: Record<string, unknown>;
};
/** The two jsonb columns an earlier release could store as JSON text. */
export type TriggerJsonColumn = "filters" | "actionParams";

/**
 * A trigger whose `filters` or `actionParams` an earlier release stored as a JSON string
 * (jsonb `"{...}"`) instead of an object: the text as stored, or null where the column is not text.
 */
export type TriggerJsonText = {
  id: string;
  projectId: string;
  filters: string | null;
  actionParams: string | null;
};

/**
 * What one unwrap did: stored the object, found the column changed since it was read, or found
 * text the database will not store as jsonb (a NUL escape, say), left as it is.
 */
export type TriggerJsonTextOutcome = "unwrapped" | "changed" | "unparseable";

/** The condition a migration decision was read with; the write lands only while it holds. */
export type TriggerQueryMigrationExpected = {
  filterQuery: string | null;
  filters: Record<string, unknown>;
  query: string | null;
};

/** What a migration decision writes: the statement and plan (null clears them), the decision. */
export type TriggerQueryMigrationWrite = {
  query: string | null;
  matchPlan: TriggerMatchPlan | null;
  queryMigration: TriggerQueryMigration;
};

/** The deployment's cipher; the live repository seals and opens `actionParams` secrets with it. */
export abstract class TriggerSecretCipher {
  abstract encrypt(value: string): string;
  abstract decrypt(value: string): string;
}

/** The stored query a caller checked before its write, null for none. */
export type CheckedTriggerQuery = Readonly<{ query: string | null }>;

export abstract class TriggerRepository {
  abstract findActiveForProject(projectId: string): Promise<TriggerSummary[]>;
  /** The usage report's count, deleted included; the caller never passes an empty project list. */
  abstract countUsage(input: {
    projectIds: readonly string[];
    since?: number;
  }): Promise<AutomationUsageCount>;
  abstract findActiveReportTargets(): Promise<ReportScheduleTarget[]>;
  /** Every report that is not deleted, paused ones included, across projects. */
  abstract findAllReportTargets(): Promise<ReportScheduleTarget[]>;
  abstract claimSend(input: {
    triggerId: string;
    traceId: string;
    projectId: string;
  }): Promise<boolean>;
  abstract isSendClaimed(input: {
    triggerId: string;
    traceId: string;
    projectId: string;
  }): Promise<boolean>;
  abstract findClaimedTraceIds(input: {
    triggerId: string;
    traceIds: string[];
    projectId: string;
  }): Promise<Set<string>>;
  /** When each of these traces last fired, for fires older than the reuse window only. */
  abstract findLapsedSends(input: {
    triggerId: string;
    traceIds: string[];
    projectId: string;
  }): Promise<Map<string, number>>;
  /** Deletes the project's sent-alert records of traces deleted forever (ADR-217); repeat-safe. */
  abstract eraseSendsOfTraces(input: {
    projectId: string;
    traceIds: readonly string[];
  }): Promise<number>;
  abstract updateLastRunAt(input: { triggerId: string; projectId: string }): Promise<void>;
  abstract findByIdOrThrow(input: { triggerId: string; projectId: string }): Promise<Trigger>;
  abstract findById(input: { triggerId: string; projectId: string }): Promise<Trigger | null>;
  abstract findAllByProjectId(input: { projectId: string }): Promise<Trigger[]>;
  abstract findByCustomGraphId(input: {
    projectId: string;
    customGraphId: string;
  }): Promise<Trigger | null>;
  abstract findByCustomGraphIds(input: {
    projectId: string;
    customGraphIds: string[];
  }): Promise<Trigger[]>;
  /** The project's undeleted triggers that follow up on this online evaluation. */
  abstract findByMonitorId(input: { projectId: string; monitorId: string }): Promise<Trigger[]>;
  /** Every undeleted Slack automation of these projects, oldest first. */
  abstract findSlackTriggers(input: { projectIds: readonly string[] }): Promise<Trigger[]>;
  /** Active, undeleted Slack automations across every project, by id, after `after`. */
  abstract findActiveSlackTriggerPage(input: { after?: string; limit: number }): Promise<Trigger[]>;
  /** Replaces `actionParams` only while they still equal `expected`; false when the row changed. */
  abstract replaceActionParamsIfUnchanged(input: {
    triggerId: string;
    projectId: string;
    expected: unknown;
    actionParams: Record<string, unknown>;
  }): Promise<boolean>;
  /** Every project's triggers after `after`, by id, whose filters or actionParams are text. */
  abstract findJsonTextPage(input: { after?: string; limit: number }): Promise<TriggerJsonText[]>;
  /**
   * Replaces `column`'s JSON text with the object it encodes, only while the column still holds
   * `text`. Leaves `updatedAt` alone: the value a reader gets is the same.
   */
  abstract unwrapJsonText(input: {
    triggerId: string;
    projectId: string;
    column: TriggerJsonColumn;
    text: string;
  }): Promise<TriggerJsonTextOutcome>;
  /**
   * Every project's undeleted, non-report triggers after `after`, by id, leaving out those whose
   * statement an author wrote (a query with no migration decision).
   */
  abstract findQueryMigrationPage(input: { after?: string; limit: number }): Promise<Trigger[]>;
  /**
   * Writes a migration decision only while the condition and statement still equal `expected`;
   * false when another writer changed the row since it was read. Leaves `updatedAt` alone.
   */
  abstract recordQueryMigration(input: {
    triggerId: string;
    projectId: string;
    expected: TriggerQueryMigrationExpected;
    write: TriggerQueryMigrationWrite;
  }): Promise<boolean>;
  abstract create(input: CreateTriggerCommand): Promise<Trigger>;
  /**
   * One write over the row as it is stored: a new query drops the pause record of the refused one,
   * and with `checked`, a row that holds another query is refused as `trigger_query_changed`.
   */
  abstract update(input: UpdateTriggerCommand, checked?: CheckedTriggerQuery): Promise<Trigger>;
  /** A secret stored in `actionParams` in the clear; called only where it is sent or re-written. */
  abstract openSecret(input: { sealed: string }): string;
  /** A secret in its stored form, as earlier releases wrote it; called only where one is saved. */
  abstract sealSecret(input: { plain: string }): string;
}

/** The two secret operations, for a service that sends or writes a stored secret. */
export type TriggerSecretSeal = Pick<TriggerRepository, "openSecret" | "sealSecret">;
