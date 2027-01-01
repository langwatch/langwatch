/**
 * The corrections a save adds as examples, as they are now: the editor may hold an older copy
 * (ADR-283).
 * @see modules/evaluator/specs/evaluator-judge-examples.feature
 */
import { type AnnotationApi, AnnotationNotFoundError } from "@langwatch/annotation-contract";
import {
  EvaluatorExampleCorrectionGoneError,
  type JudgeExample,
  type JudgeExamplesChange,
} from "@langwatch/evaluator-contract";

type Deps = Readonly<{ corrections: Pick<AnnotationApi, "getById"> }>;

export class EvaluatorCorrectionService {
  static create(deps: Deps): EvaluatorCorrectionService {
    return new EvaluatorCorrectionService(deps);
  }

  private constructor(private readonly deps: Deps) {}

  /** The change with each added example's answer and note read again; refused once one is gone. */
  async reread({
    projectId,
    evaluatorId,
    change,
  }: {
    projectId: string;
    evaluatorId: string;
    change: JudgeExamplesChange;
  }): Promise<JudgeExamplesChange> {
    const read = await Promise.all(
      change.add.map(async (example) => ({
        annotationId: example.annotationId,
        current: await this.currentOf({ projectId, example }),
      })),
    );
    const gone = read.filter(({ current }) => current.length === 0);
    if (gone.length > 0) {
      const annotationIds = gone.map(({ annotationId }) => annotationId);
      throw new EvaluatorExampleCorrectionGoneError({ evaluatorId, annotationIds });
    }
    return { ...change, add: read.flatMap(({ current }) => current) };
  }

  /** The example as its correction stands; none once it is deleted or corrects nothing. */
  private async currentOf({
    projectId,
    example,
  }: {
    projectId: string;
    example: JudgeExample;
  }): Promise<JudgeExample[]> {
    try {
      const { correction, comment } = await this.deps.corrections.getById({
        projectId,
        id: example.annotationId,
      });
      return correction ? [{ ...example, expected: correction, note: comment ?? "" }] : [];
    } catch (error) {
      if (error instanceof AnnotationNotFoundError) return [];
      throw error;
    }
  }
}
