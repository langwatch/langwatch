/**
 * The corrected results a judge learns from, kept on its engine: adding or removing one appends
 * an evaluator version (ADR-283).
 * @see modules/evaluator/specs/evaluator-judge-examples.feature
 */
import {
  EvaluatorExamplesFullError,
  EvaluatorExamplesUnavailableError,
  EvaluatorNotFoundError,
  evaluatorWriteAuthorOf,
  isJudgeAnswer,
  isJudgeEngine,
  JUDGE_EXAMPLES_MAX,
  judgeExamplesOf,
  judgeSettingsOfConfig,
  readEvaluatorEngine,
  type Evaluator,
  type EvaluatorCaller,
  type EvaluatorJudgeEngine,
  type JudgeExample,
  type JudgeExamplesHeld,
} from "@langwatch/evaluator-contract";
import { isDecisionModelId } from "@langwatch/model-provider-contract";

import type { EvaluatorRepository } from "../repositories/evaluator.repository.ts";
import { keptExampleOf } from "../rules/evaluator-example.rules.ts";
import { saysTheSame } from "../rules/evaluator-version.rules.ts";
import type { EvaluatorEngineService } from "./evaluator-engine.service.ts";
import { EvaluatorFreshWriteService } from "./evaluator-fresh-write.service.ts";

type ExampleTarget = { projectId: string; evaluatorId: string; caller: EvaluatorCaller };
type ExampleChange = {
  target: ExampleTarget;
  commitMessage: string;
  change: (judge: EvaluatorJudgeEngine, evaluator: Evaluator) => JudgeExample[];
};

export class EvaluatorExampleService {
  private readonly freshly = EvaluatorFreshWriteService.create();

  private constructor(
    private readonly deps: Readonly<{
      repository: Pick<EvaluatorRepository, "findById" | "findAll" | "update" | "findVersion">;
      engines: Pick<EvaluatorEngineService, "isRecording">;
    }>,
  ) {}

  static create(deps: EvaluatorExampleService["deps"]): EvaluatorExampleService {
    return new EvaluatorExampleService(deps);
  }

  /** Adds the example, or replaces the one made from the same correction; newest last. */
  add({
    example,
    ...target
  }: ExampleTarget & { example: JudgeExample }): Promise<JudgeExamplesHeld> {
    return this.change({
      target,
      commitMessage: "Added 1 example from a review",
      change: (judge, { id: evaluatorId, config }) => {
        const { resultType } = judge;
        const settings = judgeSettingsOfConfig({ resultType, config });
        if (!isJudgeAnswer({ expected: example.expected, resultType, settings })) {
          throw new EvaluatorExamplesUnavailableError(evaluatorId);
        }
        const held = judgeExamplesOf(judge);
        const kept = keptExampleOf(example);
        // One it already holds as it is stays in its place, so no version is written for it.
        if (held.some((it) => saysTheSame({ a: it, b: kept }))) return held;
        const others = held.filter(({ annotationId }) => annotationId !== example.annotationId);
        if (others.length >= JUDGE_EXAMPLES_MAX) {
          throw new EvaluatorExamplesFullError({ evaluatorId, max: JUDGE_EXAMPLES_MAX });
        }
        return [...others, kept];
      },
    });
  }

  /**
   * The example made from a correction, on every judge of the project that holds it, with the
   * answer and note the correction has now; gone where there is none or the judge can't give it.
   */
  async follow({
    annotationId,
    correction,
    projectId,
    caller,
  }: Omit<ExampleTarget, "evaluatorId"> & {
    annotationId: string;
    correction: Pick<JudgeExample, "expected" | "note"> | null;
  }): Promise<void> {
    if (!(await this.deps.engines.isRecording(projectId))) return;
    const evaluators = await this.deps.repository.findAll({ projectId });
    const holding = evaluators.filter(({ engine }) =>
      judgeExamplesOf(engine).some((example) => example.annotationId === annotationId),
    );
    for (const { id: evaluatorId } of holding) {
      const target = { projectId, evaluatorId, caller };
      await (correction
        ? this.update({ ...target, annotationId, ...correction })
        : this.remove({ ...target, annotationId }));
    }
  }

  private update({
    annotationId,
    expected,
    note,
    ...target
  }: ExampleTarget &
    Pick<JudgeExample, "annotationId" | "expected" | "note">): Promise<JudgeExamplesHeld> {
    return this.change({
      target,
      commitMessage: "Updated 1 example from its changed correction",
      change: (judge, { config }) => {
        const { resultType } = judge;
        const settings = judgeSettingsOfConfig({ resultType, config });
        const canAnswer = isJudgeAnswer({ expected, resultType, settings });
        return judgeExamplesOf(judge).flatMap((example) => {
          if (example.annotationId !== annotationId) return [example];
          return canAnswer ? [keptExampleOf({ ...example, expected, note })] : [];
        });
      },
    });
  }

  remove({
    annotationId,
    ...target
  }: ExampleTarget & { annotationId: string }): Promise<JudgeExamplesHeld> {
    return this.change({
      target,
      commitMessage: "Removed 1 example",
      change: (judge) =>
        judgeExamplesOf(judge).filter((example) => example.annotationId !== annotationId),
    });
  }

  private async change(input: ExampleChange): Promise<JudgeExamplesHeld> {
    const { projectId, evaluatorId } = input.target;
    if (!(await this.deps.engines.isRecording(projectId))) {
      throw new EvaluatorExamplesUnavailableError(evaluatorId);
    }
    return this.freshly.run(() => this.changeOnce(input));
  }

  private async changeOnce({
    target: { projectId, evaluatorId, caller },
    commitMessage,
    change,
  }: ExampleChange): Promise<JudgeExamplesHeld> {
    const read = await this.deps.repository.findById({ id: evaluatorId, projectId });
    if (!read) throw new EvaluatorNotFoundError(evaluatorId);
    const { type, config, engine } = read;
    const judge = readEvaluatorEngine({ type, config, engine, isDecisionModel: isDecisionModelId });
    if (judge.kind !== "engine" || !isJudgeEngine(judge.engine)) {
      throw new EvaluatorExamplesUnavailableError(evaluatorId);
    }
    const examples = change(judge.engine, read);
    if (saysTheSame({ a: examples, b: judgeExamplesOf(judge.engine) })) {
      return this.heldByLatest({ projectId, evaluatorId, examples });
    }
    const { examples: _held, ...rest } = judge.engine;
    const { version } = await this.deps.repository.update({
      id: evaluatorId,
      projectId,
      data: {},
      engine: examples.length > 0 ? { ...rest, examples } : rest,
      commitMessage,
      author: evaluatorWriteAuthorOf(caller),
      onRead: { config, engine: engine ?? null },
    });
    return typeof version === "number"
      ? { examples, version }
      : this.heldByLatest({ projectId, evaluatorId, examples });
  }

  /** After a write that changed nothing: the latest version and the examples it holds. */
  private async heldByLatest({
    projectId,
    evaluatorId,
    examples,
  }: {
    projectId: string;
    evaluatorId: string;
    examples: JudgeExample[];
  }): Promise<JudgeExamplesHeld> {
    const latest = await this.deps.repository.findVersion({ projectId, evaluatorId });
    if (!latest) return { examples, version: null };
    return { examples: judgeExamplesOf(latest.engine), version: latest.version };
  }
}
