/**
 * Pure reads behind org.online_evaluations (ADR-202): words the product writes leave as written;
 * anything a customer could type leaves as `other:` and a digest, so two monitors still compare.
 * Spec: modules/staff-access/specs/staff-access-functions-online-evaluations.feature
 */
import { PRECONDITION_FIELD_MATCHERS, PRECONDITION_RULES } from "@langwatch/analytics-contract";
import {
  RESERVED_METADATA_KEYS,
  SERVER_ONLY_THREAD_SOURCES,
  SERVER_ONLY_TRACE_SOURCES,
  SPAN_SUBFIELDS,
  THREAD_MAPPINGS,
  TRACE_MAPPINGS,
} from "@langwatch/dataset-contract";
import {
  resolveEvaluatorEffectiveSettings,
  resolveEvaluatorEngine,
} from "@langwatch/evaluation-contract";
import {
  QUERY_EVALUATOR_TYPE,
  readEvaluatorEngine,
  type EvaluatorEngine,
} from "@langwatch/evaluator-contract";
import {
  findModelById,
  findModelProviderDefinition,
  isDecisionModelId,
} from "@langwatch/model-provider-contract";
import {
  MONITOR_MATCH_PLAN_VERSION,
  readsConversationsView,
  runsAtConversationLevel,
  type MonitorWithEvaluator,
} from "@langwatch/monitor-contract";
import {
  STAFF_ACCESS_ONLINE_EVALUATION_LIST_MAX,
  type StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";

import {
  isoOfMs,
  maskedEvaluatorId,
  otherKeyOf,
  plainEvaluatorType,
} from "./staff-access-function.rules.ts";

export type OnlineEvaluationRow =
  StaffAccessFunctionOutput<"org.online_evaluations">["items"][number];
type ModelSource = OnlineEvaluationRow["modelSource"];

/** Trace filter fields and rules a precondition may name; the rest answer `other`. */
const PRECONDITION_FIELDS: ReadonlySet<string> = new Set(Object.keys(PRECONDITION_FIELD_MATCHERS));
const PRECONDITION_RULE_WORDS: ReadonlySet<string> = new Set(PRECONDITION_RULES);
/** Sources a trace or conversation mapping may read; the rest answer `other`. */
const MAPPING_SOURCES: ReadonlySet<string> = new Set([
  ...Object.keys(TRACE_MAPPINGS),
  ...Object.keys(THREAD_MAPPINGS),
  ...SERVER_ONLY_TRACE_SOURCES,
  ...SERVER_ONLY_THREAD_SOURCES,
]);
/** Variable names the product's own evaluators and mappings use. */
const PRODUCT_VARIABLES = new Set([
  ...Object.keys(TRACE_MAPPINGS),
  "input",
  "output",
  "contexts",
  "expected_output",
  "expected_contexts",
  "conversation",
  "thread_id",
  "traces",
]);
const PRODUCT_KEYS = new Set([
  ...RESERVED_METADATA_KEYS,
  ...SPAN_SUBFIELDS.map((subfield) => subfield.name),
]);

/** A value from a closed list as written, else `other:` and its digest. */
export function wordOrDigest({
  value,
  words,
}: {
  value: string;
  words: ReadonlySet<string>;
}): string {
  return words.has(value) ? value : otherKeyOf(value);
}

/** A stored key and subkey as they may leave; a missing one answers null. */
function keysOf({
  stored,
  words,
}: {
  stored: { key?: unknown; subkey?: unknown };
  words: ReadonlySet<string>;
}): { key: string | null; subkey: string | null } {
  const masked = (value: unknown) =>
    typeof value === "string" && value !== "" ? wordOrDigest({ value, words }) : null;
  return { key: masked(stored.key), subkey: masked(stored.subkey) };
}

/** A model as it may leave: a catalogue or decision model as written, else a digest. */
export function maskedModel(model: string): { model: string; provider: string | null } {
  const known = findModelById(model).length > 0 || isDecisionModelId(model);
  const prefix = model.includes("/") ? (model.split("/")[0] ?? "") : "";
  const provider = prefix !== "" && findModelProviderDefinition(prefix) ? prefix : null;
  return { model: known ? model : otherKeyOf(model), provider };
}

/** The engine a monitor runs: its saved evaluator's, or a built-in type set on the monitor. */
export function engineReadOf(monitor: MonitorWithEvaluator): { engine: EvaluatorEngine | null } {
  const reading = readEvaluatorEngine({
    ...(monitor.evaluator ?? {
      type: "evaluator",
      config: { evaluatorType: monitor.checkType, settings: monitor.parameters },
    }),
    isDecisionModel: isDecisionModelId,
  });
  return { engine: reading.kind === "engine" ? reading.engine : null };
}

/** The model the evaluator's effective settings name, as the run resolves them. */
export function settingsModelOf({
  monitor,
  recoveryDisabled,
}: {
  monitor: MonitorWithEvaluator;
  /** The operator's settings-recovery switch, read as the run reads it. */
  recoveryDisabled: boolean;
}): { model: string | null } {
  const resolved = resolveEvaluatorEffectiveSettings({
    config: monitor.evaluator ? recordOf(monitor.evaluator.config) : null,
    parameters: recordOf(monitor.parameters),
    evaluatorRecordType: monitor.evaluator?.type,
    recoveryDisabled,
  });
  const model = resolved.settings?.model;
  return { model: typeof model === "string" && model !== "" ? model : null };
}

/** Where a judge's model comes from when the evaluator names none. */
export function fallbackModelSourceOf(engine: EvaluatorEngine | null): ModelSource {
  if (engine?.kind === "llm_judge" || engine?.kind === "agent") return "project_default";
  if (engine?.kind === "decision") return "decision_default";
  return "none";
}

/**
 * What decides a match with the editor flag as read now: a batch or query-engine evaluation
 * needs its query, the flag and at trace level a current plan, or judges nothing; a query
 * decides a trace or conversation only under the flag, and a stale trace plan judges nothing.
 */
export function matchedByOf({
  monitor,
  engine,
  editorFlagOn,
}: {
  monitor: Pick<MonitorWithEvaluator, "level" | "query" | "matchPlan" | "checkType" | "endRule">;
  engine: EvaluatorEngine | null;
  editorFlagOn: boolean;
}): OnlineEvaluationRow["matchedBy"] {
  const hasQuery = Boolean(monitor.query);
  const currentPlan = monitor.matchPlan?.version === MONITOR_MATCH_PLAN_VERSION;
  const queryOnly =
    monitor.level === "batch" ||
    monitor.checkType === QUERY_EVALUATOR_TYPE ||
    engine?.kind === "query";
  if (queryOnly) {
    const planned = monitor.level !== "trace" || currentPlan;
    return hasQuery && editorFlagOn && planned ? "query" : "nothing";
  }
  if (!hasQuery || !editorFlagOn) return "preconditions";
  if (monitor.level === "thread") {
    const runs = runsAtConversationLevel(monitor) && readsConversationsView(monitor.query);
    return runs ? "query" : "nothing";
  }
  if (monitor.level !== "trace") return "query";
  if (!monitor.matchPlan) return "preconditions";
  return currentPlan ? "query" : "nothing";
}

function levelOf(stored: string): OnlineEvaluationRow["level"] {
  if (stored === "thread" || stored === "conversation") return "conversation";
  return stored === "batch" ? "batch" : "trace";
}

function wholePage<Row>(rows: readonly Row[]): {
  items: Row[];
  total: number;
  truncated: boolean;
  nextCursor: null;
} {
  return {
    items: rows.slice(0, STAFF_ACCESS_ONLINE_EVALUATION_LIST_MAX),
    total: rows.length,
    truncated: rows.length > STAFF_ACCESS_ONLINE_EVALUATION_LIST_MAX,
    nextCursor: null,
  };
}

/** The stored preconditions' fields and rules; values never leave. */
function preconditionsOf(stored: unknown): OnlineEvaluationRow["preconditions"] {
  const rows = (Array.isArray(stored) ? stored : []).flatMap((item: unknown) => {
    if (typeof item !== "object" || item === null) return [];
    const stored = recordOf(item);
    const { field, rule } = stored;
    return [
      {
        field:
          typeof field === "string"
            ? wordOrDigest({ value: field, words: PRECONDITION_FIELDS })
            : "other",
        rule:
          typeof rule === "string"
            ? wordOrDigest({ value: rule, words: PRECONDITION_RULE_WORDS })
            : "other",
        ...keysOf({ stored, words: PRODUCT_KEYS }),
      },
    ];
  });
  return wholePage(rows);
}

function mappingsOf({
  monitor,
  monitorIds,
}: {
  monitor: MonitorWithEvaluator;
  monitorIds: ReadonlySet<string>;
}): OnlineEvaluationRow["mappings"] {
  const keys = new Set([...PRODUCT_KEYS, ...monitorIds]);
  const rows = Object.entries(monitor.mappings?.mapping ?? {}).map(([variable, raw]) => {
    const entry = recordOf(raw);
    const source =
      typeof entry.source === "string" && entry.source !== ""
        ? wordOrDigest({ value: entry.source, words: MAPPING_SOURCES })
        : "";
    return {
      variable: wordOrDigest({ value: variable, words: PRODUCT_VARIABLES }),
      source,
      ...keysOf({ stored: entry, words: keys }),
      mappingLevel: entry.type === "thread" ? ("thread" as const) : ("trace" as const),
    };
  });
  return wholePage(rows);
}

/** A monitor id named by a query: as written only when it is one of the project's monitors. */
function monitorIdOf({ id, monitorIds }: { id: string; monitorIds: ReadonlySet<string> }): string {
  return maskedEvaluatorId({ evaluatorId: id, isMonitor: monitorIds.has(id) });
}

function conditionsOf({
  monitor,
  monitorIds,
}: {
  monitor: MonitorWithEvaluator;
  monitorIds: ReadonlySet<string>;
}): OnlineEvaluationRow["conditions"] {
  const rows = (monitor.matchPlan?.conditions ?? []).map((condition) => ({
    kind: condition.kind,
    runsOn: condition.runsOn,
    onArrivingTrace: onArrivingTraceOf(condition.filter),
    dependsOnMonitorId:
      typeof condition.dependsOn === "string"
        ? monitorIdOf({ id: condition.dependsOn, monitorIds })
        : condition.dependsOn,
  }));
  return wholePage(rows);
}

function onArrivingTraceOf(
  filter: string | null | undefined,
): OnlineEvaluationRow["conditions"]["items"][number]["onArrivingTrace"] {
  if (filter === undefined) return null;
  if (filter === null) return "not_exact";
  return filter === "" ? "always" : "exact";
}

/** One monitor's row; the model and the flag are read by the caller. */
export function onlineEvaluationRowOf({
  monitor,
  monitorIds,
  editorFlagOn,
  model,
}: {
  monitor: MonitorWithEvaluator;
  /** The project's monitor ids, which a mapping key may name as written. */
  monitorIds: ReadonlySet<string>;
  editorFlagOn: boolean;
  model: { model: string | null; provider: string | null; modelSource: ModelSource };
}): OnlineEvaluationRow {
  const { engine } = engineReadOf(monitor);
  const evaluatorType = resolveEvaluatorEngine({
    config: monitor.evaluator?.config,
    checkType: monitor.checkType,
    evaluator: monitor.evaluator,
  });
  return {
    monitorId: monitor.id,
    projectId: monitor.projectId,
    evaluatorId: monitor.evaluatorId,
    evaluatorArchived: Boolean(monitor.evaluator?.archivedAt),
    enabled: monitor.enabled,
    autoPausedAt: monitor.autoPausedAt ? isoOfMs(monitor.autoPausedAt.getTime()) : null,
    executionMode: monitor.executionMode,
    level: levelOf(monitor.level),
    evaluatorType: plainEvaluatorType(evaluatorType),
    engineKind: engine?.kind ?? null,
    resultType: engine && "resultType" in engine ? engine.resultType : null,
    evaluatorVersion: monitor.evaluator?.version ?? null,
    pinnedToLabel: Boolean(monitor.evaluatorLabel),
    ...model,
    sample: monitor.sample,
    dailyCapUsd: monitor.dailyCapUsd ?? null,
    cappedUntil: monitor.cappedUntil ? isoOfMs(monitor.cappedUntil.getTime()) : null,
    conversationIdleSeconds: monitor.threadIdleTimeout,
    editorFlagOn,
    hasQuery: Boolean(monitor.query),
    matchedBy: matchedByOf({ monitor, engine, editorFlagOn }),
    matchPlanMode: monitor.matchPlan?.mode ?? null,
    conditions: conditionsOf({ monitor, monitorIds }),
    runsAfterMonitorIds: (monitor.matchPlan?.runsAfter ?? []).map((id) =>
      monitorIdOf({ id, monitorIds }),
    ),
    preconditions: preconditionsOf(monitor.preconditions),
    mappings: mappingsOf({ monitor, monitorIds }),
    endsOnAttribute: monitor.endRule?.onEndedAttribute ?? null,
    endQuietMinutes: monitor.endRule?.quietMinutes ?? null,
    hasEndCondition: Boolean(monitor.endRule?.alsoEndsWhen),
    scheduleCron: monitor.schedule?.cron ?? null,
    scheduleTimezone: monitor.schedule?.timezone ?? null,
    scheduleWindowDays: monitor.schedule?.windowDays ?? null,
    systemCreated: monitor.systemCreated === true,
    createdByUserId: monitor.createdById ?? null,
    createdAt: isoOfMs(monitor.createdAt.getTime()),
    updatedAt: isoOfMs(monitor.updatedAt.getTime()),
  };
}

/** A stored JSON object as a record; anything else reads as an empty one. */
function recordOf(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
