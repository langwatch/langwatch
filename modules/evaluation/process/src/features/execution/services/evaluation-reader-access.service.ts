import { isDeepStrictEqual } from "node:util";

import type { Trace } from "@langwatch/trace-contract";

import type { DataForEvaluation } from "../../../rules/evaluation-dispatch.rules.ts";
import { traceSystemInstructionsOf } from "../../../rules/evaluation-prompt-cache.rules.ts";
import {
  mayHideContent,
  type ReadProtections,
  withContentShown,
} from "../../../rules/evaluation-read-protections.rules.ts";
import type { EvaluationTraceLoadingService } from "./evaluation-trace-loading.service.ts";

/** A trace and the access it, and the rest of its conversation, are read with. */
type Reading = Readonly<{ trace: Trace; protections: ReadProtections }>;

/** What an evaluator is handed, or that some of it is hidden from the member who asked. */
type ReaderInputs =
  | { kind: "read"; data: DataForEvaluation; systemInstructions: string }
  | { kind: "hidden" };

type EvaluationReaderAccessDeps = Readonly<{
  traceLoading: Pick<EvaluationTraceLoadingService, "loadTraceForEvaluation">;
}>;

/**
 * Keeps an evaluator from judging what a trace read put in place of hidden content. Text cannot
 * tell: a person can write a placeholder too. So a member with hidden content has the inputs built
 * twice, as they read them and as captured, and any difference means the run would read some.
 * @see modules/evaluation/specs/evaluation-hidden-content.feature
 */
export class EvaluationReaderAccessService {
  static create(deps: EvaluationReaderAccessDeps): EvaluationReaderAccessService {
    return new EvaluationReaderAccessService(deps);
  }

  private constructor(private readonly deps: EvaluationReaderAccessDeps) {}

  /** A reader nothing is hidden from, as every background run is, costs no second read. */
  async readInputs({
    trace,
    projectId,
    protections,
    build,
  }: Reading & {
    projectId: string;
    build: (reading: Reading) => Promise<DataForEvaluation>;
  }): Promise<ReaderInputs> {
    const data = await build({ trace, protections });
    const systemInstructions = traceSystemInstructionsOf(trace.spans);
    if (!mayHideContent(protections)) return { kind: "read", data, systemInstructions };

    const shown = withContentShown(protections);
    const captured = await this.deps.traceLoading.loadTraceForEvaluation({
      projectId,
      traceId: trace.trace_id,
      mappings: null,
      protections: shown,
    });
    // Earlier evaluations blank their own text for this reader, and never hold a placeholder.
    const { evaluations } = trace;
    const capturedData = await build({
      trace: evaluations ? { ...captured, evaluations } : captured,
      protections: shown,
    });
    if (!isDeepStrictEqual(data, capturedData)) return { kind: "hidden" };

    // The instructions are only context to a judge, so hidden ones are left out, not a skip.
    const isSame = traceSystemInstructionsOf(captured.spans) === systemInstructions;
    return { kind: "read", data, systemInstructions: isSame ? systemInstructions : "" };
  }
}
