/**
 * Keeps a judge's example in line with the correction it was made from: the answer and the note
 * the correction has now, or no example once it is gone or corrects nothing (ADR-283).
 * @see modules/evaluation/specs/online-evaluation-review.feature
 */
import { type AnnotationApi, AnnotationNotFoundError } from "@langwatch/annotation-contract";
import type { EvaluatorApi, JudgeExample } from "@langwatch/evaluator-contract";
import { createLogger } from "@langwatch/observability";

const logger = createLogger("langwatch:evaluation:review");

type FollowedCorrection = Readonly<{ projectId: string; annotationId: string }>;

type EvaluationExampleFollowDeps = Readonly<{
  annotations: Pick<AnnotationApi, "getById">;
  evaluators: Pick<EvaluatorApi, "followJudgeExample">;
}>;

export class EvaluationExampleFollowService {
  static create(deps: EvaluationExampleFollowDeps): EvaluationExampleFollowService {
    return new EvaluationExampleFollowService(deps);
  }

  private constructor(private readonly deps: EvaluationExampleFollowDeps) {}

  /** Reads the correction as it is now, so following it twice or late writes nothing more. */
  async follow(input: FollowedCorrection): Promise<void> {
    const [correction = null] = await this.correctionsAt(input);
    await this.deps.evaluators.followJudgeExample({
      ...input,
      correction,
      caller: { type: "system" },
    });
  }

  /** Follows it before the person's request ends; the recorded fact follows it where this fails. */
  async followAtOnce(input: FollowedCorrection): Promise<void> {
    try {
      await this.follow(input);
    } catch (error) {
      logger.warn({ ...input, error }, "An example will follow its correction later");
    }
  }

  /** What the correction says now; none once it is deleted or corrects nothing. */
  private async correctionsAt({
    projectId,
    annotationId,
  }: FollowedCorrection): Promise<Pick<JudgeExample, "expected" | "note">[]> {
    try {
      const kept = await this.deps.annotations.getById({ projectId, id: annotationId });
      return kept.correction ? [{ expected: kept.correction, note: kept.comment ?? "" }] : [];
    } catch (error) {
      if (error instanceof AnnotationNotFoundError) return [];
      throw error;
    }
  }
}
