/**
 * Building the data an evaluator sees: the trace or thread mappings resolved to values, with
 * the server-only sources (formatted spans) filled in here rather than in the browser.
 */

import {
  effectiveEvaluatorMappings,
  hasMappingEntries,
  mapTraceToDatasetEntry,
  type MappingState,
  SERVER_ONLY_THREAD_SOURCES,
  SERVER_ONLY_TRACE_SOURCES,
  THREAD_MAPPINGS,
  type TRACE_MAPPINGS,
} from "@langwatch/dataset-contract";
import {
  EvaluatorMissingFieldError,
  EvaluatorNotFoundError,
  passesEvaluatorDataThrough,
  TraceNotEvaluatableError,
} from "@langwatch/evaluation-contract";
import {
  findEvaluatorDefinitions,
  isLlmJudgeEvaluator,
  promptVariablesOf,
} from "@langwatch/evaluator-contract";
import { EvaluatorConfigError } from "@langwatch/model-provider-contract";
import type { Trace } from "@langwatch/trace-contract";

import type {
  DataForEvaluation,
  EvaluationExecutionDeps,
} from "../features/execution/services/evaluation-execution.service.ts";
import {
  canonicalMappingsOf,
  evaluatorDataOfVariables,
} from "../rules/evaluation-dispatch.rules.ts";
import {
  type JudgeTraceMedia,
  judgeTraceMediaOf,
} from "../rules/evaluation-judge-media-scan.rules.ts";
import {
  INTERNAL_PROTECTIONS,
  type ReadProtections,
} from "../rules/evaluation-read-protections.rules.ts";
import { EVALUATION_THREAD_READ_MAX_BYTES } from "../rules/evaluation-render-budget.rules.ts";
import {
  hasThreadMappings,
  resolveThreadMappingsIntoData,
} from "../rules/evaluation-thread-mapping-service.rules.ts";
import { settledJudgePromptOf } from "../rules/judge-prompt-conditions.rules.ts";

/**
 * What a built-in judge's prompt may name beyond its canonical fields: the statement's variables
 * or a dependent run's upstream result. Only the LLM judge reads them (ADR-254).
 */
function placeholdersOf(values: Record<string, unknown> | undefined) {
  return values ? { placeholders: values } : {};
}

/** Fields that hold a list; a mapping serialises an empty one as the text `[]`. */
const LIST_FIELDS: ReadonlySet<string> = new Set(["contexts", "expected_contexts", "conversation"]);

/**
 * Whether a field has no value. A mapping serialises a null source as the text `null`, so that
 * reads empty; other JSON text in a text field such as output is a value.
 */
function isEmptyValue({ field, value }: { field: string; value: unknown }): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === "string") {
    const text = value.trim();
    return text === "" || text === "null" || (LIST_FIELDS.has(field) && text === "[]");
  }
  return Array.isArray(value) && value.length === 0;
}

/** The required or mapped fields this trace has no value for. */
function emptyReadFieldsOf({
  required,
  mapped,
  data,
}: {
  required: readonly string[];
  mapped: readonly string[];
  data: Record<string, unknown>;
}): string[] {
  return [...required, ...mapped].filter((field) => isEmptyValue({ field, value: data[field] }));
}

/**
 * The fields an LLM judge's prompt names that a mapping fills beside the ones its type declares: a
 * retired check moved to a judge still reads the expected output or the conversation it was given.
 */
function promptFieldsOf({
  prompt,
  mapped,
  declared,
  data,
  traceMedia,
}: {
  prompt: string;
  mapped: readonly string[];
  declared: readonly string[];
  data: Record<string, unknown>;
  traceMedia: JudgeTraceMedia;
}): { read: string[]; required: string[] } {
  const isRead = (field: string) => mapped.includes(field) && !declared.includes(field);
  // Only the side of a condition this run takes: a field the other side names may be empty.
  const settled = settledJudgePromptOf({ prompt, data, traceMedia });
  return {
    read: promptVariablesOf(prompt).filter(isRead),
    required: promptVariablesOf(settled).filter(isRead),
  };
}

export class EvaluationDataService {
  static create(deps: EvaluationExecutionDeps): EvaluationDataService {
    return new EvaluationDataService(deps);
  }

  private constructor(private readonly deps: EvaluationExecutionDeps) {}

  private async fillServerOnlyTraceSources({
    mapping,
    mappedData,
    trace,
    maxTokens,
  }: {
    mapping: MappingState["mapping"];
    mappedData: Record<string, unknown>;
    trace: Trace;
    maxTokens: number;
  }): Promise<void> {
    for (const [field, config] of Object.entries(mapping)) {
      if (
        !("source" in config) ||
        !(SERVER_ONLY_TRACE_SOURCES as readonly string[]).includes(config.source)
      ) {
        continue;
      }

      if (config.source === "formatted_trace") {
        mappedData[field] = await this.deps.spanDigest.format({
          trace,
          maxTokens: digestBudget({ judgeBudget: maxTokens, mapping: config }),
        });
      }
    }
  }

  async buildDataForEvaluation(params: {
    evaluatorType: string;
    trace: Trace;
    mappings: MappingState | null;
    /** The variables an online evaluation's statement selected; they replace the mappings. */
    variables?: Record<string, unknown>;
    /** A dependent run's upstream result, added under the data the mappings build (ADR-254). */
    upstream?: Record<string, unknown>;
    isThreadLevel: boolean;
    projectId: string;
    /** The reader's redactions over the thread's other traces; full access when none is named. */
    protections?: ReadProtections;
    /** Tokens the AI-readable trace and thread sources are rendered under. */
    renderBudgetTokens: number;
    /** The judge's own prompt, which may name a mapped field its type does not declare. */
    prompt?: string;
  }): Promise<DataForEvaluation> {
    const {
      evaluatorType,
      trace,
      isThreadLevel,
      projectId,
      protections = INTERNAL_PROTECTIONS,
      renderBudgetTokens,
    } = params;
    if (params.variables) return this.selectedData({ evaluatorType, variables: params.variables });
    assertCustomInputsMapped({
      evaluatorType,
      mappings: params.mappings,
      upstream: params.upstream,
    });
    const mappings = effectiveEvaluatorMappings({
      mappings: params.mappings,
      level: isThreadLevel ? "thread" : "trace",
      isBuiltIn: findEvaluatorDefinitions(evaluatorType).length > 0,
      readsWholeTrace: isLlmJudgeEvaluator(evaluatorType),
    });

    const data = isThreadLevel
      ? await this.buildThreadData({
          projectId,
          trace,
          mappings,
          protections,
          maxTokens: renderBudgetTokens,
        })
      : await this.buildTraceData({ projectId, trace, mappings, protections, renderBudgetTokens });

    if (passesEvaluatorDataThrough(evaluatorType)) {
      return { type: "custom", data: { ...params.upstream, ...data } };
    }

    const [evaluator] = findEvaluatorDefinitions(evaluatorType);
    if (!evaluator) {
      throw new EvaluatorNotFoundError(evaluatorType);
    }

    const declared = [...evaluator.requiredFields, ...evaluator.optionalFields];
    const mapped = Object.keys(mappings.mapping);
    const prompt = isLlmJudgeEvaluator(evaluatorType) ? (params.prompt ?? "") : "";
    const named = promptFieldsOf({
      prompt,
      mapped,
      declared,
      data: { ...params.upstream, ...data },
      traceMedia: isThreadLevel ? {} : judgeTraceMediaOf(trace),
    });
    const fields = [...declared, ...named.read];
    const filtered = Object.fromEntries(fields.map((field) => [field, data[field] ?? ""]));
    // A required field nothing maps fails every trace alike: a setup error the user can see.
    const unmapped = evaluator.requiredFields.find((field) => !mapped.includes(field));
    if (unmapped) {
      throw new EvaluatorConfigError(
        `${unmapped} is required for ${evaluator.name} evaluator, map it in the online evaluation`,
        { meta: { evaluatorType, field: unmapped } },
      );
    }
    // A mapped field empty on this trace is skipped: a verdict on half the data reads as bad
    // quality. Spec: modules/evaluation/specs/evaluator-error-taxonomy.feature
    const [empty] = emptyReadFieldsOf({
      required: [...evaluator.requiredFields, ...named.required],
      mapped: Object.keys(params.mappings?.mapping ?? {}).filter((field) =>
        declared.includes(field),
      ),
      data: filtered,
    });
    if (empty) throw new EvaluatorMissingFieldError(empty, evaluator.name, { onTrace: true });

    return { type: "default", data: filtered, ...placeholdersOf(params.upstream) };
  }

  /** The statement's variables as the evaluator reads them; a selected empty string stays one. */
  private selectedData({
    evaluatorType,
    variables,
  }: {
    evaluatorType: string;
    variables: Record<string, unknown>;
  }): DataForEvaluation {
    const built = evaluatorDataOfVariables({ evaluatorType, variables });
    return built.type === "default" ? { ...built, ...placeholdersOf(variables) } : built;
  }

  private async buildTraceData({
    projectId,
    trace,
    mappings,
    protections,
    renderBudgetTokens,
  }: {
    projectId: string;
    trace: Trace;
    mappings: MappingState;
    protections: ReadProtections;
    renderBudgetTokens: number;
  }): Promise<Record<string, unknown>> {
    const mappedData = mapTraceFields(trace, mappings);
    if (!mappedData) {
      throw new TraceNotEvaluatableError(trace.trace_id);
    }

    await this.fillServerOnlyTraceSources({
      mapping: mappings.mapping,
      mappedData: mappedData as Record<string, unknown>,
      trace,
      maxTokens: renderBudgetTokens,
    });

    const data = mappedData as Record<string, unknown>;

    // Resolve any thread-typed mappings mixed into trace-level evaluations
    if (mappings && hasThreadMappings(mappings)) {
      await resolveThreadMappingsIntoData({
        data,
        trace,
        mappings,
        spanDigest: this.deps.spanDigest,
        maxTokens: renderBudgetTokens,
        getThreadTraces: (threadId) =>
          this.deps.traces.readThreadsTraces({
            projectId,
            threadIds: [threadId],
            protections,
            maxBytesPerThread: EVALUATION_THREAD_READ_MAX_BYTES,
          }),
      });
    }

    return data;
  }

  private async buildThreadData({
    projectId,
    trace,
    mappings,
    protections,
    maxTokens,
  }: {
    projectId: string;
    trace: Trace;
    mappings: MappingState;
    protections: ReadProtections;
    maxTokens: number;
  }): Promise<Record<string, unknown>> {
    const threadId = trace.metadata?.thread_id;
    if (!threadId) {
      throw new EvaluatorMissingFieldError("thread_id", "conversation-level", { onTrace: true });
    }

    const threadTraces = await this.deps.traces.readThreadsTraces({
      projectId,
      threadIds: [threadId],
      protections,
      maxBytesPerThread: EVALUATION_THREAD_READ_MAX_BYTES,
    });

    const result: Record<string, unknown> = {};

    for (const [targetField, mappingConfig] of Object.entries(mappings.mapping)) {
      if (!("source" in mappingConfig)) continue;

      const outcome = isThreadSourced(mappingConfig)
        ? await this.resolveThreadSource({ mappingConfig, threadId, threadTraces, maxTokens })
        : await this.resolveTraceSource({ targetField, mappingConfig, trace, maxTokens });
      if (outcome.resolved) result[targetField] = outcome.value;
    }

    return result;
  }

  private async resolveThreadSource({
    mappingConfig,
    threadId,
    threadTraces,
    maxTokens,
  }: {
    mappingConfig: SourcedMapping;
    threadId: string;
    threadTraces: Trace[];
    maxTokens: number;
  }): Promise<FieldOutcome> {
    const source = mappingConfig.source;
    if (!source) return { resolved: false };

    if ((SERVER_ONLY_THREAD_SOURCES as readonly string[]).includes(source)) {
      if (source !== "formatted_traces") return { resolved: false };

      return {
        resolved: true,
        value: await this.deps.spanDigest.formatThread({
          threadKey: threadId,
          traces: threadTraces,
          maxTokens,
        }),
      };
    }

    const threadSource = source as keyof typeof THREAD_MAPPINGS;
    const selectedFields =
      ("selectedFields" in mappingConfig ? mappingConfig.selectedFields : undefined) ?? [];
    return {
      resolved: true,
      value: THREAD_MAPPINGS[threadSource].mapping(
        { thread_id: threadId, traces: threadTraces },
        selectedFields as (keyof typeof TRACE_MAPPINGS)[],
      ),
    };
  }

  private async resolveTraceSource({
    targetField,
    mappingConfig,
    trace,
    maxTokens,
  }: {
    targetField: string;
    mappingConfig: SourcedMapping;
    trace: Trace;
    maxTokens: number;
  }): Promise<FieldOutcome> {
    if ((SERVER_ONLY_TRACE_SOURCES as readonly string[]).includes(mappingConfig.source)) {
      if (mappingConfig.source !== "formatted_trace") return { resolved: false };

      return {
        resolved: true,
        value: await this.deps.spanDigest.format({
          trace,
          maxTokens: digestBudget({ judgeBudget: maxTokens, mapping: mappingConfig }),
        }),
      };
    }

    const traceMappingConfig: { source: string; key?: string; subkey?: string } = {
      source: mappingConfig.source,
      key: "key" in mappingConfig ? mappingConfig.key : undefined,
      subkey: "subkey" in mappingConfig ? mappingConfig.subkey : undefined,
    };
    const mapped = mapTraceToDatasetEntry({
      trace,
      mapping: { [targetField]: traceMappingConfig },
      expansions: new Set(),
    })[0];
    return { resolved: true, value: mapped?.[targetField] };
  }
}

/** The readable trace's budget: the judge's, lowered to the mapping's own when it names one. */
function digestBudget({ judgeBudget, mapping }: { judgeBudget: number; mapping: object }): number {
  const own = "maxTokens" in mapping ? mapping.maxTokens : undefined;
  return typeof own === "number" && own > 0 ? Math.min(judgeBudget, own) : judgeBudget;
}

/**
 * A workflow or code evaluator reads its inputs by its own names, which no default fills. An
 * empty stored mapping would hand it nothing and store a zero score, so the run is refused.
 * Spec: modules/monitor/specs/monitor-custom-evaluator-inputs.feature
 */
function assertCustomInputsMapped({
  evaluatorType,
  mappings,
  upstream,
}: {
  evaluatorType: string;
  mappings: MappingState | null;
  upstream: Record<string, unknown> | undefined;
}): void {
  if (mappings === null || upstream || !passesEvaluatorDataThrough(evaluatorType)) return;
  if (hasMappingEntries(mappings)) return;
  throw new EvaluatorConfigError(
    "This evaluator's inputs are not mapped, so it would run on empty values. Map each input in the online evaluation.",
    { meta: { evaluatorType, reason: "inputs_unmapped" } },
  );
}

type SourcedMapping = Extract<MappingState["mapping"][string], { source: unknown }>;

type FieldOutcome = { resolved: true; value: unknown } | { resolved: false };

function isThreadSourced(mappingConfig: SourcedMapping): boolean {
  return (
    ("type" in mappingConfig && mappingConfig.type === "thread") ||
    mappingConfig.source in THREAD_MAPPINGS ||
    (SERVER_ONLY_THREAD_SOURCES as readonly string[]).includes(mappingConfig.source)
  );
}

function mapTraceFields(
  trace: Trace,
  mapping_: MappingState,
): Record<string, string | number> | undefined {
  const mapping = canonicalMappingsOf(mapping_);

  return mapTraceToDatasetEntry({
    trace,
    mapping: mapping.mapping as Record<string, { source: string; key?: string; subkey?: string }>,
    expansions: new Set(),
  })[0];
}
