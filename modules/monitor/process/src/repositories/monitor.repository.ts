import type {
  EnabledGuardrailMonitor,
  MonitorBatchSchedule,
  MonitorPlace,
  Monitor,
  MonitorCreateInput,
  MonitorEnabledGuardrailInput,
  MonitorExecutionMode,
  MonitorExperimentUpsertInput,
  MonitorMappingState,
  MonitorEndRule,
  MonitorMatchPlan,
  MonitorSummary,
  MonitorToggleInput,
  MonitorUpdateInput,
  MonitorWithEvaluator,
  MonitorsOfEvaluatorInput,
  MonitorModelRunQuery,
  MonitorPromptConditionsQuery,
  MonitorUsageCount,
  MonitorStoredQuerySetting,
} from "@langwatch/monitor-contract";
import type { Instant } from "@langwatch/time";

import type { MonitorModelRunRow, MonitorOwnModelRow } from "../rules/monitor-model-count.rules.ts";
import type { PiiSwitch } from "../rules/monitor-pii.rules.ts";
import type { MonitorPromptRow } from "../rules/monitor-prompt-conditions.rules.ts";

/** What a write holds the row to: the upgrade's move sets a query and keeps the revision. */
export type MonitorRead = Readonly<{ query: string | null; revision: Instant }>;

/** The rows a monitor is stored in, as the feature reads and writes them. */
export interface MonitorRepository {
  findAll(input: { projectId: string }): Promise<MonitorWithEvaluator[]>;
  findByEvaluator(input: MonitorsOfEvaluatorInput): Promise<Pick<Monitor, "id" | "name">[]>;
  /** The guardrails that run one evaluator, on or off, read at one moment. */
  findGuardrailsByEvaluator(input: MonitorsOfEvaluatorInput): Promise<MonitorWithEvaluator[]>;
  findEnabledOnMessage(projectId: string): Promise<MonitorSummary[]>;
  /** Enabled per-message batch monitors with a query and a readable schedule, across projects. */
  findBatchSchedules(input: { afterId?: string; limit: number }): Promise<MonitorBatchSchedule[]>;
  /** Enabled per-message monitors that run on arriving traces, across projects, by id. */
  findOnMessagePlaces(input: { afterId?: string; limit: number }): Promise<MonitorPlace[]>;
  findEnabledGuardrails(input: MonitorEnabledGuardrailInput): Promise<EnabledGuardrailMonitor[]>;
  findById(input: { id: string; projectId: string }): Promise<MonitorWithEvaluator | undefined>;
  findBySlug(input: { projectId: string; slug: string }): Promise<MonitorWithEvaluator[]>;
  /** The monitor an experiment is published as: one row, or none. */
  findByExperiment(input: { projectId: string; experimentId: string }): Promise<Monitor[]>;
  findAllByIds(input: { monitorIds: string[]; projectId: string }): Promise<Monitor[]>;
  /** The stored query settings this release cannot read (and so reads as unset). */
  findUnreadableQuerySettings(input: {
    id: string;
    projectId: string;
  }): Promise<MonitorStoredQuerySetting[]>;
  /** The monitor already holding this name in the project, if one does. */
  findIdByName(input: { projectId: string; name: string }): Promise<string | undefined>;
  /** Switches it on or off, or neither; switching it on clears a pause it recorded itself. */
  setEnabled(input: MonitorToggleInput & PiiSwitch): Promise<void>;
  /**
   * Disables a monitor still enabled at `revision` (its `updatedAt`), recording when and why it
   * paused itself; false when it is already off or was changed since.
   */
  autoPause(input: {
    id: string;
    projectId: string;
    revision: Instant;
    pausedAt: Instant;
    reason: string;
    /** The cause of the most common error, when the fact named one. */
    cause: string | null;
  }): Promise<boolean>;
  /**
   * Records that a monitor still at `revision` (its `updatedAt`) reached its daily cap and runs
   * again at `until`, keeping its `updatedAt`; false when it is gone or was changed since.
   */
  markCapped(input: {
    id: string;
    projectId: string;
    revision: Instant;
    until: Instant;
  }): Promise<boolean>;
  /**
   * The upgrade move's write on a monitor still at `revision` (its `updatedAt`), which it keeps:
   * the check type, a query with its plan and end rule where none is stored, or the query-only
   * mark where one is. False when it is gone, was changed since, or got a query meanwhile.
   */
  recordMove(input: {
    id: string;
    projectId: string;
    revision: Instant;
    /** The check type as the caller read it: a move keeps updatedAt, so it guards the write. */
    readCheckType: string;
    checkType: string;
    query?: Readonly<{
      statement: string;
      matchPlan: MonitorMatchPlan;
      endRule: MonitorEndRule | null;
    }>;
    /** Preconditions for a row that keeps its own query, so the old path judges nothing for it. */
    queryOnlyPreconditions?: Monitor["preconditions"];
    /** True switches the monitor off at a new revision, as the move does with PII detection. */
    switchOff?: true;
  }): Promise<boolean>;
  /** Ends that mark, keeping `updatedAt`; false when the monitor changed or carries another. */
  clearCapped(input: {
    id: string;
    projectId: string;
    revision: Instant;
    until: Instant;
  }): Promise<boolean>;
  create(
    input: MonitorCreateInput & {
      id: string;
      slug: string;
      mappings: MonitorMappingState;
      matchPlan?: MonitorMatchPlan | null;
      /** True when the write names the preconditions: a query match then answers to them. */
      preconditionsAfterQuery?: true;
      /** When this write switches paid PII detection on. */
      piiEnabledAt?: Instant;
      piiPriceConfirmedAt?: Instant;
    },
  ): Promise<Monitor>;
  createReplica(input: Monitor): Promise<Monitor>;
  /** Never writes the slug: callers address the monitor by the one its creation set. */
  update(
    input: MonitorUpdateInput & {
      mappings: MonitorMappingState | null;
      matchPlan?: MonitorMatchPlan | null;
      /** Null clears a capped mark, when the write changed the daily cap. */
      cappedUntil?: null;
      /** False clears the system-created mark, when the write repurposed the evaluation. */
      systemCreated?: false;
      /** When the write moved the monitor to another evaluator. */
      evaluatorSince?: Instant;
      /** True when the write names the preconditions; absent keeps the stored mark. */
      preconditionsAfterQuery?: true;
      /** True when a write does not name the check type; the stored one stays, whatever it is. */
      keepsCheckType?: true;
      /** When this write switches paid PII detection on. */
      piiEnabledAt?: Instant;
      piiPriceConfirmedAt?: Instant;
      /** The row as the caller read it; one a write changed since refuses. */
      read?: MonitorRead;
    },
  ): Promise<Monitor>;
  delete(input: { id: string; projectId: string }): Promise<void>;
  /** Deletes only the named monitors, and only while they still belong to the experiment. */
  deleteForExperiment(input: {
    projectId: string;
    experimentId: string;
    ids: readonly string[];
  }): Promise<void>;
  /** The slug is written on create only; a republish keeps the stored one. */
  upsertForExperiment(
    input: MonitorExperimentUpsertInput & {
      id: string;
      mappings: MonitorMappingState;
      executionMode: MonitorExecutionMode;
      /** When this write switches paid PII detection on. */
      piiEnabledAt?: Instant;
      piiPriceConfirmedAt?: Instant;
      /** The published row as the caller read it; one gone or changed since refuses. */
      read?: MonitorRead;
    },
  ): Promise<Monitor>;
  /** The usage report's count; the caller never passes an empty project list. */
  countUsage(input: { projectIds: readonly string[]; since?: number }): Promise<MonitorUsageCount>;
  /** Monitors whose own settings name one of the models, whether or not those settings run. */
  findNamingModels(input: { models: readonly string[] }): Promise<MonitorOwnModelRow[]>;
  /** Enabled evaluations and guardrails naming the models or the evaluators, oldest first. */
  findEnabledOnModels(input: MonitorModelRunQuery): Promise<MonitorModelRunRow[]>;
  /** Monitors with a `{%` in their own settings, enabled or not, by id. */
  findWithPromptTags(input: MonitorPromptConditionsQuery): Promise<MonitorPromptRow[]>;
}
