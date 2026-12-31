/**
 * What people corrected of one evaluator's results, for its editor to pick examples from: the
 * newest first, with the text that was judged as the person asking may read it (ADR-283).
 * @see modules/evaluation/specs/online-evaluation-review.feature
 */
import type { Annotation, AnnotationApi } from "@langwatch/annotation-contract";
import {
  OnlineEvaluationsEditorNotEnabledError,
  type EvaluatorCorrections,
  type EvaluatorCorrectionsInput,
  type TraceEvaluationData,
} from "@langwatch/evaluation-contract";
import { keptExampleOf, type JudgeExample } from "@langwatch/evaluator-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import { canReadEvaluationInputs, type TraceApi } from "@langwatch/trace-contract";

import { exampleVariablesOf } from "../../../rules/evaluation-review.rules.ts";
import type { EvaluationService } from "../../../services/evaluation.service.ts";
import type { EvaluationEditorFlagService } from "../../execution/services/evaluation-editor-flag.service.ts";

/** The project's newest corrections looked through; an annotation does not name its evaluator. */
const CORRECTIONS_READ = 200;
/** The evaluator's own corrections answered. */
const CORRECTIONS_LISTED = 30;

const NONE: EvaluatorCorrections = { examples: [], hasMore: false };

type EvaluatorCorrectionListDeps = Readonly<{
  runs: Pick<EvaluationService, "findRunsOfTraces" | "readStoredInputs">;
  annotations: Pick<AnnotationApi, "list">;
  monitors: Pick<MonitorApi, "findByEvaluator">;
  traces: Pick<TraceApi, "resolveViewerProtections">;
  editorFlag: Pick<EvaluationEditorFlagService, "isOnStrictly">;
}>;

export class EvaluatorCorrectionListService {
  static create(deps: EvaluatorCorrectionListDeps): EvaluatorCorrectionListService {
    return new EvaluatorCorrectionListService(deps);
  }

  private constructor(private readonly deps: EvaluatorCorrectionListDeps) {}

  /** None for a caller who may not read what the evaluators were given: an example copies it. */
  async getCorrections(
    { projectId, evaluatorId }: EvaluatorCorrectionsInput,
    by: Readonly<{ id: string }>,
  ): Promise<EvaluatorCorrections> {
    if (!(await this.deps.editorFlag.isOnStrictly(projectId))) {
      throw new OnlineEvaluationsEditorNotEnabledError();
    }
    const [protections, monitors] = await Promise.all([
      this.deps.traces.resolveViewerProtections({ projectId, userId: by.id }),
      this.deps.monitors.findByEvaluator({ projectId, evaluatorId }),
    ]);
    if (monitors.length === 0 || !canReadEvaluationInputs(protections)) return NONE;
    const newest = await this.deps.annotations.list({
      projectId,
      anchor: "all",
      isCorrection: true,
      order: "desc",
      limit: CORRECTIONS_READ + 1,
    });
    const corrections = newest.slice(0, CORRECTIONS_READ);
    const monitorIds = new Set(monitors.map(({ id }) => id));
    const own = await this.ownOf({ projectId, corrections, monitorIds });
    return {
      examples: await this.examplesOf({
        projectId,
        corrections: own.slice(0, CORRECTIONS_LISTED),
      }),
      hasMore: newest.length > CORRECTIONS_READ || own.length > CORRECTIONS_LISTED,
    };
  }

  /** The corrections of results these online evaluations gave. */
  private async ownOf({
    projectId,
    corrections,
    monitorIds,
  }: {
    projectId: string;
    corrections: readonly Annotation[];
    monitorIds: ReadonlySet<string>;
  }): Promise<Annotation[]> {
    const runs = await this.runsOf({ projectId, corrections, withInputs: false });
    return corrections.filter(({ anchorId }) =>
      monitorIds.has(runs.get(anchorId ?? "")?.evaluatorId ?? ""),
    );
  }

  private async examplesOf({
    projectId,
    corrections,
  }: {
    projectId: string;
    corrections: readonly Annotation[];
  }): Promise<JudgeExample[]> {
    const runs = await this.runsOf({ projectId, corrections, withInputs: true });
    const examples = await Promise.all(
      corrections.map(async ({ id, anchorId, correction, comment }): Promise<JudgeExample[]> => {
        const inputs = await this.deps.runs.readStoredInputs({
          tenantId: projectId,
          inputs: runs.get(anchorId ?? "")?.inputs,
        });
        const variables = exampleVariablesOf(inputs);
        if (!correction || Object.keys(variables).length === 0) return [];
        const example = { annotationId: id, variables, expected: correction, note: comment ?? "" };
        return [keptExampleOf(example)];
      }),
    );
    return examples.flat();
  }

  private async runsOf({
    projectId,
    corrections,
    withInputs,
  }: {
    projectId: string;
    corrections: readonly Annotation[];
    withInputs: boolean;
  }): Promise<Map<string, TraceEvaluationData>> {
    const traceIds = [...new Set(corrections.map(({ traceId }) => traceId))];
    const runs = await this.deps.runs.findRunsOfTraces({
      tenantId: projectId,
      traceIds,
      withInputs,
    });
    return new Map(runs.map((run) => [run.evaluationId, run]));
  }
}
