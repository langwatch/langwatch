/**
 * What a person says about one evaluation result: a correction, kept as an annotation on it, and
 * the example a judge learns from it (ADR-283).
 * @see modules/evaluation/specs/online-evaluation-review.feature
 */
import {
  AnnotationCorrectionExistsError,
  type AnnotationApi,
  readAnnotationScoreOptions,
} from "@langwatch/annotation-contract";
import {
  EvaluationExampleTextUnreadableError,
  EvaluationNotCorrectableError,
  EvaluationNotFoundError,
  OnlineEvaluationsEditorNotEnabledError,
  type AddReviewExampleInput,
  type CorrectedResult,
  type CorrectResultInput,
  type EvaluationRunData,
  type RemoveReviewExampleInput,
  type ReviewExamplesHeld,
  type ReviewResult,
  type ReviewResultInput,
} from "@langwatch/evaluation-contract";
import {
  EvaluatorExamplesUnavailableError,
  JUDGE_EXAMPLES_MAX,
  type EvaluatorApi,
  type JudgeExamplesHeld,
} from "@langwatch/evaluator-contract";
import { ValidationError } from "@langwatch/handled-error";
import {
  type MonitorApi,
  MonitorNotFoundError,
  type MonitorWithEvaluator,
} from "@langwatch/monitor-contract";
import { canReadEvaluationContent, type TraceApi } from "@langwatch/trace-contract";
import type { UserApi } from "@langwatch/user-contract";

import {
  answerKindsOf,
  correctionOfResult,
  exampleRoomOf,
  exampleVariablesOf,
  isExampleOf,
  correctionsBy,
  type ReviewedJudge,
} from "../../../rules/evaluation-review.rules.ts";
import type { EvaluationService } from "../../../services/evaluation.service.ts";
import type { EvaluationEditorFlagService } from "../../execution/services/evaluation-editor-flag.service.ts";
import type { EvaluationExampleFollowService } from "./evaluation-example-follow.service.ts";
import type { EvaluationReviewBatchService } from "./evaluation-review-batch.service.ts";
import { ReviewedEvaluatorService } from "./reviewed-evaluator.service.ts";

type By = Readonly<{ id: string }>;

type EvaluationCorrectionDeps = Readonly<{
  runs: Pick<EvaluationService, "findRunByEvaluationId" | "resolveRunInputs">;
  annotations: Pick<AnnotationApi, "list" | "getById" | "createReview" | "updateReview">;
  monitors: Pick<MonitorApi, "getById">;
  evaluators: Pick<
    EvaluatorApi,
    "addJudgeExample" | "removeJudgeExample" | "getById" | "atLabelOrLatest"
  >;
  traces: Pick<TraceApi, "resolveViewerProtections">;
  users: Pick<UserApi, "getProfiles">;
  batches: Pick<EvaluationReviewBatchService, "recordCorrection">;
  examples: Pick<EvaluationExampleFollowService, "followAtOnce">;
  editorFlag: Pick<EvaluationEditorFlagService, "isOnStrictly">;
}>;

type Corrections = ReturnType<typeof correctionsBy>;

/** A result with the online evaluation it belongs to, where it belongs to one. */
type ReviewedRun = {
  run: EvaluationRunData;
  monitor: MonitorWithEvaluator | undefined;
  /** The judge as it was when it gave the result. */
  judge: ReviewedJudge;
};

export class EvaluationCorrectionService {
  static create(deps: EvaluationCorrectionDeps): EvaluationCorrectionService {
    return new EvaluationCorrectionService(deps);
  }

  private readonly reviewed: ReviewedEvaluatorService;

  private constructor(private readonly deps: EvaluationCorrectionDeps) {
    this.reviewed = ReviewedEvaluatorService.create({ evaluators: deps.evaluators });
  }

  async getResult(input: ReviewResultInput, by: By): Promise<ReviewResult> {
    await this.assertEditorOn(input.projectId);
    const { run, monitor, judge } = await this.reviewedRun(input);
    const [{ latestJudge }, corrections, protections] = await Promise.all([
      this.reviewed.standingOf(monitor),
      this.correctionsOf({ projectId: input.projectId, run, by }),
      this.deps.traces.resolveViewerProtections({ projectId: input.projectId, userId: by.id }),
    ]);
    const [own] = corrections.own;
    return {
      evaluationId: run.evaluationId,
      traceId: run.traceId,
      monitorId: monitor?.id ?? null,
      answer: answerOf(run),
      kind: correctableKindOf({ run, judge }),
      labels: judge.kind === "judge" ? judge.labels : [],
      range: judge.kind === "judge" ? judge.range : null,
      reasoning: canReadEvaluationContent(protections) ? run.details : null,
      example: exampleRoomOf({ judge: latestJudge, annotationId: own?.id }),
      correction: own?.correction
        ? {
            annotationId: own.id,
            correction: own.correction,
            note: own.comment ?? "",
            isExample: isExampleOf({ judge: latestJudge, annotationId: own.id }),
          }
        : null,
      otherCorrection: await this.otherCorrectionIn(corrections),
    };
  }

  async correct(input: CorrectResultInput, by: By): Promise<CorrectedResult> {
    const { projectId, evaluationId } = input;
    await this.assertEditorOn(projectId);
    const { run, judge } = await this.reviewedRun(input);
    const kind = correctableKindOf({ run, judge });
    if (kind === null || run.traceId === null)
      throw new EvaluationNotCorrectableError(evaluationId);
    const read = correctionOfResult({
      correction: input.correction,
      kind,
      judge,
      answer: answerOf(run),
    });
    if (read.kind === "refused") {
      throw new ValidationError(read.message, {
        meta: { fieldErrors: { correction: [read.message] } },
      });
    }
    const { annotationId, edited } = await this.saveCorrection(
      { ...input, correction: read.correction },
      by,
      { ...run, traceId: run.traceId },
    );
    const monitorId = run.evaluatorId;
    await this.deps.batches.recordCorrection({
      projectId,
      monitorId,
      evaluationId,
      annotationId,
      by,
    });
    if (edited) await this.deps.examples.followAtOnce({ projectId, annotationId });
    return { annotationId };
  }

  private async saveCorrection(
    { projectId, evaluationId, note, correction }: CorrectResultInput,
    by: By,
    run: EvaluationRunData & { traceId: string },
  ): Promise<{ annotationId: string; edited: boolean }> {
    const saved = { projectId, traceId: run.traceId, actorId: by.id, comment: note, correction };
    const ownCorrection = async () => (await this.correctionsOf({ projectId, run, by })).own[0];
    let own = await ownCorrection();
    if (!own) {
      try {
        const created = await this.deps.annotations.createReview({
          ...saved,
          scoreOptions: {},
          anchorKind: "evaluation",
          anchorId: evaluationId,
        });
        return { annotationId: created.id, edited: false };
      } catch (error) {
        if (!(error instanceof AnnotationCorrectionExistsError)) throw error;
        // Another tab saved first. Only this review workflow may turn the create into an edit.
        own = await ownCorrection();
        if (!own) throw error;
      }
    }
    const updated = await this.deps.annotations.updateReview({
      ...saved,
      id: own.id,
      scoreOptions: readAnnotationScoreOptions(own.scoreOptions),
    });
    return { annotationId: updated.id, edited: true };
  }

  /** Refused for a caller who may not read the trace's content: an example copies it. */
  async addExample(
    { projectId, annotationId }: AddReviewExampleInput,
    by: By,
  ): Promise<ReviewExamplesHeld> {
    await this.assertEditorOn(projectId);
    const annotation = await this.deps.annotations.getById({ id: annotationId, projectId });
    const evaluationId = annotation.anchorKind === "evaluation" ? annotation.anchorId : null;
    if (!evaluationId || !annotation.correction) {
      throw new EvaluationNotCorrectableError(evaluationId ?? annotationId);
    }
    const { run, monitor } = await this.reviewedRun({ projectId, evaluationId });
    const evaluator = monitor?.evaluator;
    if (!evaluator) throw new EvaluatorExamplesUnavailableError(run.evaluatorId);
    const variables = await this.judgedText({ projectId, evaluationId, by });
    const held = await this.deps.evaluators.addJudgeExample({
      projectId,
      evaluatorId: evaluator.id,
      example: {
        annotationId,
        variables,
        expected: annotation.correction,
        note: annotation.comment ?? "",
      },
      caller: { type: "user", id: by.id },
    });
    return this.heldOf({ held, monitor });
  }

  async removeExample(input: RemoveReviewExampleInput, by: By): Promise<ReviewExamplesHeld> {
    const { projectId, monitorId, annotationId } = input;
    await this.assertEditorOn(projectId);
    const monitor = await this.deps.monitors.getById({ projectId, id: monitorId });
    if (!monitor.evaluator) throw new EvaluatorExamplesUnavailableError(monitorId);
    const held = await this.deps.evaluators.removeJudgeExample({
      projectId,
      evaluatorId: monitor.evaluator.id,
      annotationId,
      caller: { type: "user", id: by.id },
    });
    return this.heldOf({ held, monitor });
  }

  private async judgedText({
    projectId,
    evaluationId,
    by,
  }: ReviewResultInput & { by: By }): Promise<Record<string, string>> {
    const protections = await this.deps.traces.resolveViewerProtections({
      projectId,
      userId: by.id,
    });
    const inputs = canReadEvaluationContent(protections)
      ? await this.deps.runs.resolveRunInputs({ tenantId: projectId, evaluationId })
      : {};
    const variables = exampleVariablesOf(inputs);
    if (Object.keys(variables).length === 0) {
      throw new EvaluationExampleTextUnreadableError(evaluationId);
    }
    return variables;
  }

  /** The examples held, and the label that keeps the online evaluation on an older version. */
  private async heldOf({
    held: { examples, version },
    monitor,
  }: {
    held: JudgeExamplesHeld;
    monitor: MonitorWithEvaluator;
  }): Promise<ReviewExamplesHeld> {
    const { runningVersion } = await this.reviewed.standingOf(monitor);
    const heldOnLabel = runningVersion === version ? null : (monitor.evaluatorLabel ?? null);
    return { count: examples.length, max: JUDGE_EXAMPLES_MAX, version, heldOnLabel };
  }

  private async reviewedRun({ projectId, evaluationId }: ReviewResultInput): Promise<ReviewedRun> {
    const run = await this.deps.runs.findRunByEvaluationId({ tenantId: projectId, evaluationId });
    if (!run) throw new EvaluationNotFoundError(evaluationId);
    const monitor = await this.monitorOf({ projectId, id: run.evaluatorId });
    return { run, monitor, judge: await this.reviewed.judgeOf({ run, monitor }) };
  }

  /** An online run names its online evaluation as its evaluator; an experiment's names another. */
  private async monitorOf(input: {
    projectId: string;
    id: string;
  }): Promise<MonitorWithEvaluator | undefined> {
    try {
      return await this.deps.monitors.getById(input);
    } catch (error) {
      if (error instanceof MonitorNotFoundError) return undefined;
      throw error;
    }
  }

  /** The other person's correction shown, with their name; the first, which a review keeps. */
  private async otherCorrectionIn({
    others: [other],
  }: Corrections): Promise<ReviewResult["otherCorrection"]> {
    if (!other?.correction) return null;
    const { id: annotationId, userId, correction, comment } = other;
    const [profile] = await this.deps.users.getProfiles({ userIds: [userId] });
    return { annotationId, by: profile?.name ?? null, correction, note: comment ?? "" };
  }

  private async correctionsOf({
    projectId,
    run,
    by,
  }: {
    projectId: string;
    run: EvaluationRunData;
    by: By;
  }): Promise<Corrections> {
    if (run.traceId === null) return { own: [], others: [] };
    const found = await this.deps.annotations.list({
      projectId,
      traceIds: [run.traceId],
      anchor: "all",
    });
    const { evaluationId } = run;
    return correctionsBy({ annotations: found, evaluationId, userId: by.id });
  }

  private async assertEditorOn(projectId: string): Promise<void> {
    if (!(await this.deps.editorFlag.isOnStrictly(projectId))) {
      throw new OnlineEvaluationsEditorNotEnabledError();
    }
  }
}

function answerOf({ passed, score, label }: EvaluationRunData) {
  return { passed, score, label };
}

/** What a correction names, or none when the result judged no trace. */
function correctableKindOf({ run, judge }: Pick<ReviewedRun, "run" | "judge">) {
  if (run.status !== "processed" || run.traceId === null) return null;
  return answerKindsOf({ answer: answerOf(run), judge })[0] ?? null;
}
