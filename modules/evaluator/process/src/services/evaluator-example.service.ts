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
  judgeAnswersOf,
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

import {
  EvaluatorReadStaleError,
  type EvaluatorRepository,
} from "../repositories/evaluator.repository.ts";
import { keptExampleOf } from "../rules/evaluator-example.rules.ts";
import type { EvaluatorEngineService } from "./evaluator-engine.service.ts";

/** Reads and writes of one change before it gives up to the other writers. */
const WRITE_ATTEMPTS = 5;

type ExampleTarget = { projectId: string; evaluatorId: string; caller: EvaluatorCaller };
type ExampleChange = {
  target: ExampleTarget;
  commitMessage: string;
  change: (judge: EvaluatorJudgeEngine, evaluator: Evaluator) => JudgeExample[];
};

export class EvaluatorExampleService {
  private constructor(
    private readonly deps: Readonly<{
      repository: Pick<EvaluatorRepository, "findById" | "update" | "latestVersionNumbers">;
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
        const answers = judgeAnswersOf({ resultType, settings });
        if (!isJudgeAnswer({ expected: example.expected, resultType, answers })) {
          throw new EvaluatorExamplesUnavailableError(evaluatorId);
        }
        const others = judgeExamplesOf(judge).filter(
          ({ annotationId }) => annotationId !== example.annotationId,
        );
        if (others.length >= JUDGE_EXAMPLES_MAX) {
          throw new EvaluatorExamplesFullError({ evaluatorId, max: JUDGE_EXAMPLES_MAX });
        }
        return [...others, keptExampleOf(example)];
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
    for (let attempt = 1; attempt < WRITE_ATTEMPTS; attempt += 1) {
      try {
        return await this.changeOnce(input);
      } catch (error) {
        if (!(error instanceof EvaluatorReadStaleError)) throw error;
      }
    }
    return this.changeOnce(input);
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
    return {
      examples,
      version: version ?? (await this.latestVersionOf({ projectId, evaluatorId })),
    };
  }

  private async latestVersionOf({
    projectId,
    evaluatorId,
  }: {
    projectId: string;
    evaluatorId: string;
  }): Promise<number | null> {
    const latest = await this.deps.repository.latestVersionNumbers({
      projectId,
      ids: [evaluatorId],
    });
    return latest.get(evaluatorId) ?? null;
  }
}
