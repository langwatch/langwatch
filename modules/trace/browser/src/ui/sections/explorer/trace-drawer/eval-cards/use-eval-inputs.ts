import {
  type EvaluationInputs,
  type EvaluationInputsPreview,
  evaluationInputsPreviewSchema,
  isOffloadedInputsMarker,
  type ReadableEvaluationInputs,
  readStoredEvaluationInputs,
} from "@langwatch/evaluation-contract";

import { useIsReadOnlyTrace } from "../../../../../behavior/explorer/context/trace-viewer-context.tsx";
import { useTraceQueryArgs } from "../../../../../behavior/explorer/use-trace-query-args.ts";
import { api } from "../../../../../behavior/trace-api.ts";
import type { EvalEntry } from "./utils.ts";

export interface ResolvedEvalInputs {
  inputEntries: [string, unknown][];
  /** Set when the inputs were too large to keep whole and only their preview remains. */
  preview: EvaluationInputsPreview | null;
  isLoading: boolean;
}

/**
 * Resolves an evaluation's `inputs` for the expanded details panel. A verdict list that carries
 * the offload marker has not resolved the inputs, so evaluation is asked for them instead.
 */
export function useEvalInputs({
  eval_,
  enabled,
}: {
  eval_: EvalEntry;
  enabled: boolean;
}): ResolvedEvalInputs {
  const { projectId, tenantId } = useTraceQueryArgs();
  const isReadOnly = useIsReadOnlyTrace();

  const listInputs =
    eval_.inputs && Object.keys(eval_.inputs).length > 0 && !isOffloadedInputsMarker(eval_.inputs)
      ? eval_.inputs
      : null;

  const needLazy = enabled && !listInputs && !!eval_.evaluationId && !!projectId && !isReadOnly;

  const query = api.evaluations.getEvaluationInputs.useQuery(
    {
      projectId,
      evaluationId: eval_.evaluationId ?? "",
      // On an aggregate, the member the drawer is on holds the evaluation.
      ...(tenantId !== null ? { tenantId } : {}),
    },
    {
      enabled: needLazy,
    },
  );

  const readable = listInputs
    ? readStoredEvaluationInputs(listInputs)
    : (readAnswer(query.data) ?? (needLazy && !query.isError ? null : readStored(eval_.inputs)));
  return {
    inputEntries: readable?.kind === "inputs" ? Object.entries(readable.inputs) : [],
    preview: readable?.kind === "preview" ? readable.preview : null,
    isLoading: needLazy && query.isLoading,
  };
}

/** Evaluation's answer: its typed preview, else inputs that may still be a raw marker. */
function readAnswer(data: EvaluationInputs | undefined): ReadableEvaluationInputs | undefined {
  if (!data) return undefined;
  const preview = evaluationInputsPreviewSchema.safeParse(data);
  return preview.success
    ? { kind: "preview", preview: preview.data }
    : readStoredEvaluationInputs(data);
}

function readStored(inputs: Record<string, unknown> | undefined): ReadableEvaluationInputs | null {
  return inputs ? readStoredEvaluationInputs(inputs) : null;
}
