import { type Authorization, internalActor } from "@langwatch/authorization";
import type { AuthzApi } from "@langwatch/authz-contract";
import { mappingsReadEvaluationsSource } from "@langwatch/dataset-contract";
import type { MappingState } from "@langwatch/dataset-contract";
import { TraceNotEvaluatableError } from "@langwatch/evaluation-contract";
import {
  canReadCapturedContent,
  type Protections,
  type Trace,
  type TraceApi,
} from "@langwatch/trace-contract";

import type { EvaluationRunRepository } from "../../../repositories/evaluation.repository.ts";
import {
  traceEvaluationOf,
  withoutEvaluationContent,
} from "../../../rules/evaluation-trace-evaluations.rules.ts";

/** The three redactions a trace read honours. */
export type ReadProtections = Pick<
  Protections,
  "canSeeCosts" | "canSeeCapturedInput" | "canSeeCapturedOutput"
>;

/** The internal actor the earlier-evaluations read mints its proof as. */
const EVALUATION_READ_CODE_PATH = "evaluation.execution-read";

type EvaluationTraceLoadingDeps = {
  traces: Pick<TraceApi, "readTracesWithSpans">;
  /** Where a field mapping's earlier evaluations are read: evaluation's own runs. */
  runs: Pick<EvaluationRunRepository, "findTraceEvaluations">;
  /** Mints the own-only proof the runs read is fenced by (ruling AGG-EVAL-PROOF). */
  authz: Pick<AuthzApi, "authorizeInternal">;
};

/** Reads the trace an evaluator sees, with the evaluations a field mapping may read. */
export class EvaluationTraceLoadingService {
  static create(deps: EvaluationTraceLoadingDeps): EvaluationTraceLoadingService {
    return new EvaluationTraceLoadingService(deps);
  }

  private constructor(private readonly deps: EvaluationTraceLoadingDeps) {}

  /**
   * The trace the evaluator sees. Evaluators must see the FULL IO values (not the 64 KB
   * preview), so this opts into blob resolution (#4888), and it attaches the trace's
   * evaluations where a field mapping reads them — `getTracesWithSpans` leaves them empty.
   */
  async loadTraceForEvaluation({
    projectId,
    traceId,
    mappings,
    protections,
  }: {
    projectId: string;
    traceId: string;
    mappings: MappingState | null;
    protections: ReadProtections;
  }): Promise<Trace> {
    const traces = await this.deps.traces.readTracesWithSpans({
      projectId,
      traceIds: [traceId],
      protections,
    });
    const trace = traces[0];
    if (!trace) {
      throw new TraceNotEvaluatableError(traceId);
    }

    if (mappingsReadEvaluationsSource(mappings)) {
      const evaluations = await this.deps.runs.findTraceEvaluations({
        authorization: await this.ownProof({ projectId }),
        traceIds: [traceId],
      });
      const attached = evaluations.map((evaluation) => traceEvaluationOf({ evaluation }));
      trace.evaluations = canReadCapturedContent(protections)
        ? attached
        : attached.map(withoutEvaluationContent);
    }

    return trace;
  }

  /** The platform reads the one project as itself: a monitor or queued run holds a tenant only. */
  private ownProof({ projectId }: { projectId: string }): Promise<Authorization> {
    return this.deps.authz.authorizeInternal({
      actor: internalActor(EVALUATION_READ_CODE_PATH),
      projectId,
      permission: "traces:view",
      purpose: { kind: "operator", entry: "EvaluationExecutionService.loadTraceForEvaluation" },
    });
  }
}
