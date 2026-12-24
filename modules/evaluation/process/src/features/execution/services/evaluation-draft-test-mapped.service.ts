/**
 * The input of a draft whose query selects no variable, as an evaluation the upgrade moved: built
 * from the draft's own mappings by the code an online run builds it with (ADR-274).
 * @see modules/evaluation/specs/online-evaluation-test-it.feature
 */
import { mappingStateSchema } from "@langwatch/dataset-contract";
import type { OnlineEvaluationTestInput } from "@langwatch/evaluation-contract";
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
  traces,
}: {
  deps: Readonly<{
    execution: Pick<EvaluationExecutionService, "readInputs">;
    traces: Pick<TraceApi, "resolveViewerProtections">;
  }>;
  projectId: string;
  userId: string;
  level: Draft["level"];
  mapped: DraftMappings | undefined;
  hasVariables: boolean;
  traces: DraftTestTraceInput[];
}): Promise<DraftTestTraceInput[]> {
  if (!mapped || hasVariables) return traces;
  const protections = await deps.traces.resolveViewerProtections({ projectId, userId });
  const inputOf = async (traceId: string): Promise<MappedDraftInput> => {
    try {
      const inputs = await deps.execution.readInputs({
        projectId,
        traceId,
        evaluatorType: mapped.evaluatorType,
        settings: mapped.settings ?? null,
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
