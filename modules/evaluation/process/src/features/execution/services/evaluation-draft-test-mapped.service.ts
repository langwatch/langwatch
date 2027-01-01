/**
 * What a draft's trace gives beside its query's row: with no variable selected, the input its own
 * mappings build (ADR-274); else the files of the trace, as an online run reads them (ADR-238).
 * @see modules/evaluation/specs/online-evaluation-test-it.feature
 */
import { mappingStateSchema } from "@langwatch/dataset-contract";
import type { OnlineEvaluationTestInput } from "@langwatch/evaluation-contract";
import { isLlmJudgeEvaluator } from "@langwatch/evaluator-contract";
import type { TraceApi } from "@langwatch/trace-contract";

import type {
  DraftTestTraceInput,
  MappedDraftInput,
} from "../../../rules/evaluation-draft-test.rules.ts";
import { failedRun } from "./evaluation-draft-test-failure.service.ts";
import type { EvaluationExecutionService } from "./evaluation-execution.service.ts";

type Draft = OnlineEvaluationTestInput["draft"];

/** The mappings a draft names, null for its evaluator's defaults, and what reads them. */
export type DraftMappings = Readonly<{
  evaluatorType: string;
  mappings: NonNullable<Draft["mappings"]> | null;
  settings?: Draft["settings"];
  /** The saved judge the draft edits: one the upgrade wrote reads the plain input. */
  evaluatorId?: Draft["evaluatorId"];
  evaluatorVersion?: Draft["evaluatorVersion"];
}>;

/** Whether mappings may feed the judge; a batch's judge reads its query alone (ADR-261). */
export function canReadMappings({
  level,
  mapped,
}: {
  level: Draft["level"];
  mapped: DraftMappings | undefined;
}): boolean {
  return level !== "batch" && mapped !== undefined;
}

/**
 * Each listed trace with the input its mappings build, read with the member's own permissions; the
 * traces as they are when the draft names no mappings or its query selects variables.
 */
export async function withMappedInputs({
  deps,
  projectId,
  userId,
  level,
  mapped,
  hasVariables,
  mediaFor,
  traces,
}: {
  deps: Readonly<{
    execution: Pick<EvaluationExecutionService, "readInputs" | "readTraceMedia">;
    traces: Pick<TraceApi, "resolveViewerProtections">;
  }>;
  projectId: string;
  userId: string;
  level: Draft["level"];
  mapped: DraftMappings | undefined;
  hasVariables: boolean;
  /** The evaluator about to judge the traces; none for a preview, which reads no file. */
  mediaFor?: string | undefined;
  traces: DraftTestTraceInput[];
}): Promise<DraftTestTraceInput[]> {
  if (!mapped || hasVariables) {
    if (mediaFor === undefined || level !== "trace" || !isLlmJudgeEvaluator(mediaFor)) {
      return traces;
    }
    return withTraceMedia({ deps, projectId, userId, traces });
  }
  const protections = await deps.traces.resolveViewerProtections({ projectId, userId });
  const inputOf = async (traceId: string): Promise<MappedDraftInput> => {
    try {
      const inputs = await deps.execution.readInputs({
        projectId,
        traceId,
        evaluatorType: mapped.evaluatorType,
        settings: mapped.settings ?? null,
        evaluatorId: mapped.evaluatorId ?? null,
        evaluatorVersion: mapped.evaluatorVersion ?? null,
        mappings: mapped.mappings === null ? null : mappingStateSchema.parse(mapped.mappings),
        level: level === "trace" ? "trace" : "thread",
        protections,
      });
      if (inputs.kind === "built") {
        const { data, droppedCategories, systemInstructions, traceMedia } = inputs;
        return { kind: "data", data, droppedCategories, systemInstructions, traceMedia };
      }
      return { kind: "settled", result: { status: "skipped", details: inputs.details } };
    } catch (error) {
      return { kind: "settled", result: failedRun({ projectId, traceId, error }) };
    }
  };
  return Promise.all(
    traces.map(async (trace) => {
      const input = await inputOf(trace.traceId);
      const variables = input.kind === "data" ? input.data.data : {};
      return { ...trace, variables, mapped: input };
    }),
  );
}

/** Each trace with the files of its input and output, read with the member's own permissions. */
async function withTraceMedia({
  deps,
  projectId,
  userId,
  traces,
}: {
  deps: Readonly<{
    execution: Pick<EvaluationExecutionService, "readTraceMedia">;
    traces: Pick<TraceApi, "resolveViewerProtections">;
  }>;
  projectId: string;
  userId: string;
  traces: DraftTestTraceInput[];
}): Promise<DraftTestTraceInput[]> {
  const protections = await deps.traces.resolveViewerProtections({ projectId, userId });
  return Promise.all(
    traces.map(async (trace): Promise<DraftTestTraceInput> => {
      const { traceId } = trace;
      try {
        const traceMedia = await deps.execution.readTraceMedia({ projectId, traceId, protections });
        return { ...trace, traceMedia };
      } catch (error) {
        const result = failedRun({ projectId, traceId, error });
        return { ...trace, mapped: { kind: "settled", result } };
      }
    }),
  );
}
