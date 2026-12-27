import { findPreconditionProblems } from "@langwatch/analytics-contract";
import { resolveEvaluatorEffectiveSettings } from "@langwatch/evaluation-contract";
import {
  checkEvaluatorLabel,
  evaluatorEngineSchema,
  evaluatorModelsOf,
  evaluatorPaidSettingsOf,
  evaluatorSchema,
  type EvaluatorPaidSettings,
} from "@langwatch/evaluator-contract";
import type { Named } from "@langwatch/module";
import { z } from "zod";

import {
  monitorDailyCapUsdSchema,
  monitorEndRuleSchema,
  monitorLevelInputSchema,
  monitorMatchPlanSchema,
  monitorQueryStatementSchema,
  monitorScheduleSchema,
  monitorQueryWriteSchema,
} from "./monitor-query.ts";

/** The stored pause cause of a monitor whose query reads what the privacy settings hide. */
export const MONITOR_QUERY_REFUSED_CAUSE = "monitor_query_refused";

export const monitorExecutionModeSchema = z.enum(["ON_MESSAGE", "AS_GUARDRAIL", "MANUALLY"]);
export type MonitorExecutionMode = z.infer<typeof monitorExecutionModeSchema>;

const monitorMappingStateSchemaDefinition = z
  .object({
    mapping: z.record(z.string(), z.unknown()),
    expansions: z.array(z.string()),
  })
  .strict();
export interface MonitorMappingStateSchema extends Named<
  typeof monitorMappingStateSchemaDefinition
> {}
export const monitorMappingStateSchema: MonitorMappingStateSchema =
  monitorMappingStateSchemaDefinition;
export type MonitorMappingState = z.infer<typeof monitorMappingStateSchema>;

/** Legacy `{}`/malformed mappings are persisted as a safe empty mapping. */
export const monitorMappingsInputSchema = z.preprocess((value) => {
  if (value !== null && typeof value === "object" && !Array.isArray(value) && "mapping" in value) {
    return value;
  }
  return { mapping: {}, expansions: [] };
}, monitorMappingStateSchema);

const monitorPreconditionSchema = z
  .object({
    field: z.string().min(1),
    rule: z.string().min(1),
    value: z.string().min(1),
    key: z.string().optional(),
    subkey: z.string().optional(),
  })
  .strict();
/**
 * The preconditions the monitor editors write: rule objects, or the legacy
 * `{}` some monitors persisted. Exported for browser wire parsing.
 */
const structuredMonitorPreconditionsSchemaDefinition = z.union([
  z.array(monitorPreconditionSchema),
  z.record(z.string(), z.unknown()),
]);
export interface StructuredMonitorPreconditionsSchema extends Named<
  typeof structuredMonitorPreconditionsSchemaDefinition
> {}
export const structuredMonitorPreconditionsSchema: StructuredMonitorPreconditionsSchema =
  structuredMonitorPreconditionsSchemaDefinition;

/** Refuses, by element, a precondition no run can apply, so it never silently judges nothing. */
export function refusePreconditionsNoRunCanApply(
  preconditions: unknown,
  ctx: z.RefinementCtx,
): void {
  for (const problem of findPreconditionProblems(preconditions)) {
    ctx.addIssue({ code: "custom", path: [...problem.path], message: problem.message });
  }
}

/** The preconditions a monitor editor writes, each element one a run can apply. */
const writtenMonitorPreconditionsSchemaDefinition =
  structuredMonitorPreconditionsSchemaDefinition.superRefine(refusePreconditionsNoRunCanApply);
export interface WrittenMonitorPreconditionsSchema extends Named<
  typeof writtenMonitorPreconditionsSchemaDefinition
> {}
export const writtenMonitorPreconditionsSchema: WrittenMonitorPreconditionsSchema =
  writtenMonitorPreconditionsSchemaDefinition;

/**
 * What a monitor stores: any JSON list, as main's `/api/monitors` accepted, or
 * the legacy `{}`. The evaluation reads the rule objects it understands.
 */
const monitorPreconditionsSchemaDefinition = z.union([
  z.array(z.unknown()),
  z.record(z.string(), z.unknown()),
]);
export interface MonitorPreconditionsSchema extends Named<
  typeof monitorPreconditionsSchemaDefinition
> {}
export const monitorPreconditionsSchema: MonitorPreconditionsSchema =
  monitorPreconditionsSchemaDefinition;

/**
 * A deploy label name under the evaluator's label rules. Whether the evaluator holds it is read
 * at run time: a label that points nowhere runs the latest version.
 */
export const monitorEvaluatorLabelSchema = z
  .string()
  .min(1)
  .max(64)
  .superRefine((label, ctx) => {
    const check = checkEvaluatorLabel(label);
    if (!check.valid) ctx.addIssue({ code: "custom", message: check.reason });
  });

const monitorPersonSchema = z.object({ id: z.string(), name: z.string().nullable() }).strict();

const monitorSchemaDefinition = z
  .object({
    id: z.string().min(1),
    projectId: z.string().min(1),
    experimentId: z.string().nullable(),
    evaluatorId: z.string().nullable(),
    checkType: z.string().min(1),
    name: z.string().min(1),
    slug: z.string().min(1),
    executionMode: monitorExecutionModeSchema,
    enabled: z.boolean(),
    preconditions: monitorPreconditionsSchema,
    parameters: z.json(),
    mappings: monitorMappingStateSchema.nullable(),
    sample: z.number().min(0).max(1),
    level: z.string(),
    threadIdleTimeout: z.number().int().positive().nullable(),
    createdAt: z.date(),
    updatedAt: z.date(),
    /** From when it stopped judging, when it paused itself; cleared on enable. */
    autoPausedAt: z.date().nullish(),
    /** Why it paused itself, in words a person reads. */
    autoPausedReason: z.string().nullish(),
    /** The cause of its most common error, or MONITOR_QUERY_REFUSED_CAUSE; null when unknown. */
    autoPausedCause: z.string().nullish(),
    evaluatorLabel: z.string().nullish(),
    /** Null for monitors created before creators were recorded. */
    createdById: z.string().nullish(),
    updatedById: z.string().nullish(),
    createdBy: monitorPersonSchema.nullish(),
    updatedBy: monitorPersonSchema.nullish(),
    /** The LangWatchQL statement the online evaluation runs on (ADR-235); null on older ones. */
    query: monitorQueryStatementSchema.nullish(),
    endRule: monitorEndRuleSchema.nullish(),
    schedule: monitorScheduleSchema.nullish(),
    dailyCapUsd: monitorDailyCapUsdSchema.nullish(),
    /** When it runs again after a cap or budget stop (ADR-275); stopped while in the future. */
    cappedUntil: z.date().nullish(),
    /** Derived from the query on every write; never written by a caller. */
    matchPlan: monitorMatchPlanSchema.nullish(),
    /** Made by the system, not a member; its results are not billed (ADR-266). */
    systemCreated: z.boolean().optional(),
    /** Where a batch-level evaluation's first window starts; the clock catches up from it. */
    batchStartsAt: z.date().nullish(),
    /** Since when it runs the evaluator it runs now; null since it was made. */
    evaluatorSince: z.date().nullish(),
    /** When paid PII detection was last switched on; unset, the upgrade's move switches it off. */
    piiEnabledAt: z.date().nullish(),
    /** When a member said yes to the PII price for this check in the app; unset, never. */
    piiPriceConfirmedAt: z.date().nullish(),
    /**
     * Whether a query match still answers to the preconditions (ADR-274): set by the move and by a
     * write that names them. Unset, a match decides alone (ADR-239). Never written by a caller.
     */
    preconditionsAfterQuery: z.boolean().optional(),
  })
  .strict();
export interface MonitorSchema extends Named<typeof monitorSchemaDefinition> {}
export const monitorSchema: MonitorSchema = monitorSchemaDefinition;
export type Monitor = z.infer<typeof monitorSchema>;

const monitorWithEvaluatorSchemaDefinition = monitorSchema.safeExtend({
  evaluator: evaluatorSchema.nullable(),
});
export interface MonitorWithEvaluatorSchema extends Named<
  typeof monitorWithEvaluatorSchemaDefinition
> {}
export const monitorWithEvaluatorSchema: MonitorWithEvaluatorSchema =
  monitorWithEvaluatorSchemaDefinition;
export type MonitorWithEvaluator = z.infer<typeof monitorWithEvaluatorSchema>;

const monitorSummarySchemaDefinition = z
  .object({
    id: z.string().min(1),
    checkType: z.string().min(1),
    name: z.string().min(1),
    threadIdleTimeout: z.number().int().positive().nullable(),
    evaluator: z.object({ name: z.string() }).nullable(),
    /** A conversation-level query whose end rule is checked on each arriving trace (ADR-260). */
    endsOnArrival: z.boolean().optional(),
    /** A conversation-level query, whose quiet end waits on each trace of its own (ADR-260). */
    runsConversationQuery: z.boolean().optional(),
  })
  .strict();
export interface MonitorSummarySchema extends Named<typeof monitorSummarySchemaDefinition> {}
export const monitorSummarySchema: MonitorSummarySchema = monitorSummarySchemaDefinition;
export type MonitorSummary = z.infer<typeof monitorSummarySchema>;

const enabledGuardrailMonitorSchemaDefinition = z
  .object({
    id: z.string().min(1),
    evaluatorId: z.string().min(1),
    checkType: z.string().min(1),
    parameters: z.json(),
    /** The evaluator's deploy label the guardrail runs; null runs the latest version. */
    evaluatorLabel: z.string().nullish(),
    /** How the evaluator's variables map to the call; a guardrail reads only input and output. */
    mappings: z.json().nullish(),
    /** The saved workflow a workflow evaluator runs; null for every other evaluator. */
    workflowId: z.string().nullish(),
    /** The evaluator version the guardrail runs; null when its evaluator has no versions. */
    evaluatorVersion: z.number().int().positive().nullish(),
    /** The judge engine whose failing answers decide `passed`; null when it marks none. */
    verdictEngine: evaluatorEngineSchema.nullish(),
    /** When a member said yes to the PII price for this guardrail in the app; unset, never. */
    piiPriceConfirmedAt: z.date().nullish(),
  })
  .strict();
export interface EnabledGuardrailMonitorSchema extends Named<
  typeof enabledGuardrailMonitorSchemaDefinition
> {}
export const enabledGuardrailMonitorSchema: EnabledGuardrailMonitorSchema =
  enabledGuardrailMonitorSchemaDefinition;
export type EnabledGuardrailMonitor = z.infer<typeof enabledGuardrailMonitorSchema>;

const monitorEnabledGuardrailInputSchemaDefinition = z
  .object({
    projectId: z.string().min(1),
    evaluatorIds: z.array(z.string().min(1)),
  })
  .strict();
export interface MonitorEnabledGuardrailInputSchema extends Named<
  typeof monitorEnabledGuardrailInputSchemaDefinition
> {}
export const monitorEnabledGuardrailInputSchema: MonitorEnabledGuardrailInputSchema =
  monitorEnabledGuardrailInputSchemaDefinition;
export type MonitorEnabledGuardrailInput = z.infer<typeof monitorEnabledGuardrailInputSchema>;

const monitorSettingsSchemaDefinition = z.record(z.string(), z.json());
export interface MonitorSettingsSchema extends Named<typeof monitorSettingsSchemaDefinition> {}
export const monitorSettingsSchema: MonitorSettingsSchema = monitorSettingsSchemaDefinition;

const monitorCreateInputSchemaDefinition = z
  .object({
    /** The id to create under, for a module caller that derives it; minted when left out. */
    id: z.string().min(1).optional(),
    projectId: z.string().min(1),
    name: z.string().min(1),
    checkType: z.string().min(1),
    preconditions: monitorPreconditionsSchema,
    parameters: monitorSettingsSchema,
    mappings: z.unknown().optional(),
    sample: z.number().min(0).max(1),
    /** Whether the monitor runs once created; true when left out. */
    enabled: z.boolean().optional(),
    executionMode: monitorExecutionModeSchema,
    evaluatorId: z.string().min(1).optional(),
    level: monitorLevelInputSchema.optional(),
    threadIdleTimeout: z.number().int().positive().nullable().optional(),
    /** The evaluator's deploy label this monitor runs; absent or null runs the latest. */
    evaluatorLabel: monitorEvaluatorLabelSchema.nullable().optional(),
    /** The user writing the change, recorded as creator or last updater. */
    actorId: z.string().min(1).nullable().optional(),
    /** Set only by a module caller creating it for the system; no route takes it (ADR-266). */
    systemCreated: z.boolean().optional(),
    /** Where its first batch window starts; set only by a module caller (ADR-266). */
    batchStartsAt: z.date().optional(),
    /** A member said yes to the PII price for this check in the app; kept only on PII detection. */
    confirmsPiiPrice: z.literal(true).optional(),
    ...monitorQueryWriteSchema.shape,
  })
  .strict();
export interface MonitorCreateInputSchema extends Named<
  typeof monitorCreateInputSchemaDefinition
> {}
export const monitorCreateInputSchema: MonitorCreateInputSchema =
  monitorCreateInputSchemaDefinition;
export type MonitorCreateInput = z.infer<typeof monitorCreateInputSchema>;

const monitorUpdateInputSchemaDefinition = z
  .object({
    id: z.string().min(1),
    projectId: z.string().min(1),
    name: z.string().min(1),
    checkType: z.string().min(1),
    preconditions: monitorPreconditionsSchema,
    parameters: monitorSettingsSchema,
    mappings: z.unknown(),
    sample: z.number().min(0).max(1),
    enabled: z.boolean().optional(),
    executionMode: monitorExecutionModeSchema,
    evaluatorId: z.string().min(1).nullable().optional(),
    level: monitorLevelInputSchema.optional(),
    threadIdleTimeout: z.number().int().positive().nullable().optional(),
    /** The evaluator's deploy label this monitor runs; absent or null runs the latest. */
    evaluatorLabel: monitorEvaluatorLabelSchema.nullable().optional(),
    /** The user writing the change, recorded as creator or last updater. */
    actorId: z.string().min(1).nullable().optional(),
    /** A member said yes to the PII price for this check in the app; kept only on PII detection. */
    confirmsPiiPrice: z.literal(true).optional(),
    ...monitorQueryWriteSchema.shape,
  })
  .strict();
export interface MonitorUpdateInputSchema extends Named<
  typeof monitorUpdateInputSchemaDefinition
> {}
export const monitorUpdateInputSchema: MonitorUpdateInputSchema =
  monitorUpdateInputSchemaDefinition;
export type MonitorUpdateInput = z.infer<typeof monitorUpdateInputSchema>;

/**
 * Experiment-published monitor. JSON fields preserve workbench state for
 * backward compatibility; only mappings is canonicalized to prevent evaluator
 * crashes.
 */
const monitorExperimentUpsertInputSchemaDefinition = z
  .object({
    projectId: z.string().min(1),
    experimentId: z.string().min(1),
    name: z.string().min(1),
    checkType: z.string().min(1),
    slug: z.string().min(1),
    preconditions: z.unknown(),
    parameters: z.unknown(),
    mappings: z.unknown(),
    sample: z.number().min(0).max(1),
    enabled: z.boolean(),
    executionMode: z.string().min(1),
  })
  .strict();
export interface MonitorExperimentUpsertInputSchema extends Named<
  typeof monitorExperimentUpsertInputSchemaDefinition
> {}
export const monitorExperimentUpsertInputSchema: MonitorExperimentUpsertInputSchema =
  monitorExperimentUpsertInputSchemaDefinition;
export type MonitorExperimentUpsertInput = z.infer<typeof monitorExperimentUpsertInputSchema>;

const monitorToggleInputSchemaDefinition = z
  .object({
    id: z.string().min(1),
    projectId: z.string().min(1),
    /** Left out, a yes to the price is kept and an evaluation paused meanwhile stays paused. */
    enabled: z.boolean().optional(),
    /** A member said yes to the PII price for this check in the app; kept only on PII detection. */
    confirmsPiiPrice: z.literal(true).optional(),
  })
  .strict()
  .refine(({ enabled, confirmsPiiPrice }) => enabled !== undefined || confirmsPiiPrice, {
    message: "Say whether to switch it on, or confirm the price",
    path: ["enabled"],
  });
export interface MonitorToggleInputSchema extends Named<
  typeof monitorToggleInputSchemaDefinition
> {}
export const monitorToggleInputSchema: MonitorToggleInputSchema =
  monitorToggleInputSchemaDefinition;
export type MonitorToggleInput = z.infer<typeof monitorToggleInputSchema>;

const monitorIdInputSchemaDefinition = z
  .object({ id: z.string().min(1), projectId: z.string().min(1) })
  .strict();
export interface MonitorIdInputSchema extends Named<typeof monitorIdInputSchemaDefinition> {}
export const monitorIdInputSchema: MonitorIdInputSchema = monitorIdInputSchemaDefinition;
export type MonitorIdInput = z.infer<typeof monitorIdInputSchema>;

/** The monitors that run one evaluator. */
const monitorsOfEvaluatorInputSchemaDefinition = z
  .object({
    projectId: z.string().min(1),
    evaluatorId: z.string().min(1),
  })
  .strict();
export interface MonitorsOfEvaluatorInputSchema extends Named<
  typeof monitorsOfEvaluatorInputSchemaDefinition
> {}
export const monitorsOfEvaluatorInputSchema: MonitorsOfEvaluatorInputSchema =
  monitorsOfEvaluatorInputSchemaDefinition;
export type MonitorsOfEvaluatorInput = z.infer<typeof monitorsOfEvaluatorInputSchema>;

const monitorNameAvailabilityInputSchemaDefinition = z
  .object({
    projectId: z.string().min(1),
    name: z.string().min(1),
    checkId: z.string().min(1).optional(),
  })
  .strict();
export interface MonitorNameAvailabilityInputSchema extends Named<
  typeof monitorNameAvailabilityInputSchemaDefinition
> {}
export const monitorNameAvailabilityInputSchema: MonitorNameAvailabilityInputSchema =
  monitorNameAvailabilityInputSchemaDefinition;
export type MonitorNameAvailabilityInput = z.infer<typeof monitorNameAvailabilityInputSchema>;

/**
 * Copies the monitor configuration into another project. The evaluator, when
 * present, is copied by the caller's canonical Evaluator service first and its
 * new id is then supplied here.
 */
const monitorReplicationInputSchemaDefinition = z
  .object({
    sourceMonitorId: z.string().min(1),
    sourceProjectId: z.string().min(1),
    targetProjectId: z.string().min(1),
    evaluatorId: z.string().min(1).nullable(),
    /** The user making the copy, recorded as its creator. */
    actorId: z.string().min(1).nullable().optional(),
  })
  .strict();
export interface MonitorReplicationInputSchema extends Named<
  typeof monitorReplicationInputSchemaDefinition
> {}
export const monitorReplicationInputSchema: MonitorReplicationInputSchema =
  monitorReplicationInputSchemaDefinition;
export type MonitorReplicationInput = z.infer<typeof monitorReplicationInputSchema>;

/**
 * Replicating a monitor between two projects the caller administers, evaluator
 * and backing workflow included. The actor is named because the copied
 * workflow's first saved version is recorded against whoever asked for it.
 */
const monitorCopyInputSchemaDefinition = z
  .object({
    monitorId: z.string().min(1),
    sourceProjectId: z.string().min(1),
    targetProjectId: z.string().min(1),
    actor: z.object({ id: z.string().min(1) }).strict(),
    /** The user the replica is recorded as created by; none for an API key or the system. */
    actorId: z.string().min(1).nullable().optional(),
  })
  .strict();
export interface MonitorCopyInputSchema extends Named<typeof monitorCopyInputSchemaDefinition> {}
export const monitorCopyInputSchema: MonitorCopyInputSchema = monitorCopyInputSchemaDefinition;
export type MonitorCopyInput = z.infer<typeof monitorCopyInputSchema>;

/**
 * A partial change to a monitor: every field left out keeps the value the
 * monitor already has, which is the one description of that rule.
 */
const monitorPatchInputSchemaDefinition = z
  .object({
    id: z.string().min(1),
    projectId: z.string().min(1),
    changes: z
      .object({
        name: z.string().min(1).optional(),
        enabled: z.boolean().optional(),
        checkType: z.string().min(1).optional(),
        executionMode: monitorExecutionModeSchema.optional(),
        preconditions: monitorPreconditionsSchema.optional(),
        parameters: monitorSettingsSchema.optional(),
        mappings: z.unknown().optional(),
        sample: z.number().min(0).max(1).optional(),
        evaluatorId: z.string().min(1).nullable().optional(),
        level: monitorLevelInputSchema.optional(),
        threadIdleTimeout: z.number().int().positive().nullable().optional(),
        evaluatorLabel: monitorEvaluatorLabelSchema.nullable().optional(),
        ...monitorQueryWriteSchema.shape,
      })
      .strict(),
    /** The updatedAt the caller read; a monitor written since refuses. Absent, none is checked. */
    revision: z.date().optional(),
    /** The user writing the change, recorded as creator or last updater. */
    actorId: z.string().min(1).nullable().optional(),
  })
  .strict();
export interface MonitorPatchInputSchema extends Named<typeof monitorPatchInputSchemaDefinition> {}
export const monitorPatchInputSchema: MonitorPatchInputSchema = monitorPatchInputSchemaDefinition;
export type MonitorPatchInput = z.infer<typeof monitorPatchInputSchema>;

/** Who is asked before the write: only what they were quoted themselves is shown to them. */
export type MonitorSpendingAsker = Readonly<{ askerId: string | null }>;

/** One way a change lets a monitor that is on cost more. */
export type MonitorSpendingChange = Readonly<
  | { kind: "daily_cap"; fromUsd: number; toUsd: number | null }
  | { kind: "sample"; of: "traces" | "conversations"; from: number; to: number }
  | { kind: "evaluator" }
  /** Another model, or a higher text limit, of the same evaluator. */
  | { kind: "judge"; from: EvaluatorPaidSettings; to: EvaluatorPaidSettings }
  | { kind: "query" }
  /** Conditions choose what is judged; none left judges everything the query reads. */
  | { kind: "conditions"; isEmptied: boolean }
  | { kind: "schedule"; to: "more_runs" | "more_days" }
  | { kind: "end_rule" }
  /** A field added to what the judge reads, or swapped for another. */
  | { kind: "trace_fields" }
  | { kind: "run_mode"; to: MonitorExecutionMode }
>;

/** What a write would switch on, or let cost more, for whoever asks before it runs. */
export type MonitorSpendingPreview = Readonly<{
  name: string;
  /** Whether the write switches it on. */
  starts: boolean;
  /** What the write raises or replaces on one that is already on; empty when it switches it on. */
  changes: readonly MonitorSpendingChange[];
  /** The daily cap the runs are really held to, in USD; null when none stops them (ADR-275). */
  dailyCapUsd: number | null;
  /** What it costs a day, when an estimate of exactly this content is still cached (ADR-243). */
  estimated: Readonly<{ costPerDayUsd: number; isAtLeast: boolean }> | null;
  /**
   * All it would run on, its evaluator as it runs included, when the write starts or raises
   * anything: a click is kept under it, so none covers one changed since. No card shows it.
   */
  runsOn: unknown;
}>;

/** A monitor that is on, by the evaluator label it runs; no label is the newest version. */
export type MonitorRunningEvaluator = Readonly<{
  id: string;
  name: string;
  evaluatorLabel: string | null;
}>;

const settingsRecordSchema = z.record(z.string(), z.unknown());

/** The part of a monitor that says which model it is saved on, stored or as an API answers it. */
export type MonitorModelSettings = {
  evaluator?: { type?: string; config?: unknown } | null | undefined;
  parameters?: unknown;
};

type MonitorSettingsRead = MonitorModelSettings & {
  /** The operator's rollback switch for settings an evaluator saved at its config's top level. */
  recoveryDisabled?: boolean;
};

/** The settings a monitor runs, and whether they are its own rather than its evaluator's. */
function runSettingsOf({ evaluator, parameters, recoveryDisabled }: MonitorSettingsRead) {
  const type = evaluator?.type ?? "evaluator";
  const { settings, source } = resolveEvaluatorEffectiveSettings({
    config: settingsRecordSchema.safeParse(evaluator?.config).data,
    parameters: settingsRecordSchema.safeParse(parameters).data,
    evaluatorRecordType: type,
    recoveryDisabled,
  });
  return { type, config: settings, isOwn: source === "monitor-parameters" };
}

/** The models a monitor calls, and whether they are its own rather than its saved evaluator's. */
export function monitorModelsOf(monitor: MonitorSettingsRead): {
  models: string[];
  isOwn: boolean;
} {
  const { isOwn, ...settings } = runSettingsOf(monitor);
  return { models: evaluatorModelsOf(settings), isOwn };
}

/** What each run of a monitor pays for, read as its run reads it. */
export function monitorPaidSettingsOf(monitor: MonitorSettingsRead): EvaluatorPaidSettings {
  return evaluatorPaidSettingsOf(runSettingsOf(monitor));
}

/** The model a monitor is saved on, read as its run reads it. Empty when it names none. */
export function savedModelOfMonitor(monitor: MonitorModelSettings): string {
  return monitorModelsOf(monitor).models[0] ?? "";
}
