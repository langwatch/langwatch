import {
  decisionAsksCheckOf,
  decisionAsksOf,
  deriveEvaluatorEngine,
  EvaluatorExamplesUnavailableError,
  isJudgeEngine,
  judgeAnswersOf,
  judgeExamplesOf,
  judgeFailOnCheckOf,
  judgeSettingsOfConfig,
  keptFailOnOf,
  keptJudgeExamplesOf,
  readEvaluatorEngine,
  type DecisionAsks,
  type EvaluatorEngine,
  type EvaluatorJudgeEngine,
  type JudgeExample,
  type JudgeExamplesChange,
} from "@langwatch/evaluator-contract";
import { ValidationError } from "@langwatch/handled-error";
import { isDecisionModelId } from "@langwatch/model-provider-contract";

import { withChangedExamples } from "../rules/evaluator-example.rules.ts";
import type { EvaluatorCorrectionService } from "./evaluator-correction.service.ts";

type Dependencies = Readonly<{ corrections: Pick<EvaluatorCorrectionService, "reread"> }>;

type EngineSave = {
  type: string;
  config: unknown;
  stored?: EvaluatorEngine | null;
  failOn?: readonly string[] | null | undefined;
  decisionAsks?: DecisionAsks | null | undefined;
};

function failOnRefused(message: string): ValidationError {
  return new ValidationError(message, { meta: { fieldErrors: { failOn: [message] } } });
}

function decisionAsksRefused(message: string): ValidationError {
  return new ValidationError(message, { meta: { fieldErrors: { decisionAsks: [message] } } });
}

/** Whether a save's decision asks name a question or a reason; an empty object names none. */
function hasAsks(asks: DecisionAsks | null | undefined): asks is DecisionAsks {
  return !!asks && ((asks.questions?.length ?? 0) > 0 || asks.reasons !== undefined);
}

/**
 * The engine a save records. An unknown legacy type clears it. A judge keeps its failing answers
 * and its examples across saves (ADR-234, ADR-238, ADR-283).
 */
export class EvaluatorEngineService {
  static create(deps: Dependencies): EvaluatorEngineService {
    return new EvaluatorEngineService(deps);
  }

  readonly #deps: Dependencies;

  private constructor(deps: Dependencies) {
    this.#deps = deps;
  }

  /**
   * The engine a save records: absent keeps the stored one, null clears it. `failOn` absent keeps
   * the stored answers that are still the judge's own; null or empty clears them. `decisionAsks`
   * follows the same rule for a decision model judge's questions and reasons (ADR-240).
   */
  async forSave({
    evaluatorId,
    projectId,
    examples,
    ...saved
  }: EngineSave & {
    evaluatorId: string;
    projectId: string;
    /** What the save changes of the examples; the others are kept while it can answer them. */
    examples?: JudgeExamplesChange | undefined;
  }): Promise<{ engine: EvaluatorEngine | null }> {
    if (!examples) return this.#engineOf(saved);
    const { stored = null, type, config } = saved;
    const change = await this.#deps.corrections.reread({
      projectId,
      evaluatorId,
      change: examples,
    });
    const changed = withChangedExamples({ evaluatorId, stored, type, config, change });
    const recorded = this.#engineOf({ ...saved, ...changed });
    // A config no judge is read from clears the engine, and the examples added with it.
    const holdsNone = !recorded.engine || !isJudgeEngine(recorded.engine);
    if (examples.add.length > 0 && holdsNone) {
      throw new EvaluatorExamplesUnavailableError(evaluatorId);
    }
    return recorded;
  }

  #engineOf(input: EngineSave): { engine: EvaluatorEngine | null } {
    const derived = deriveEvaluatorEngine({
      type: input.type,
      config: input.config,
      isDecisionModel: isDecisionModelId,
    });
    const failOn = input.failOn && input.failOn.length > 0 ? input.failOn : undefined;
    if (failOn) this.#assertFailOn({ engine: derived, config: input.config, failOn });
    const asks = hasAsks(input.decisionAsks) ? input.decisionAsks : undefined;
    if (asks) this.#assertDecisionAsks({ engine: derived, asks });
    if (derived.kind !== "derived") return { engine: null };
    if (!isJudgeEngine(derived.engine)) return { engine: derived.engine };

    const kept =
      input.failOn === undefined
        ? this.#keptFailOn({ stored: input.stored, judge: derived.engine, config: input.config })
        : failOn;
    const judge = {
      ...derived.engine,
      ...(kept ? { failOn: [...kept] } : {}),
      ...this.#keptExamples({ from: input.stored, judge: derived.engine, config: input.config }),
    };
    if (judge.kind !== "decision") return { engine: judge };
    const keptAsks =
      input.decisionAsks === undefined
        ? this.#keptDecisionAsks({ stored: input.stored, judge })
        : (asks ?? {});
    return { engine: { ...judge, ...keptAsks } };
  }

  /**
   * The engine a copy of `source` records, on a copy, a push or a sync (ADR-240): the source's own,
   * failing answers, questions and reasons included. Examples quote the source project's
   * traces, so the copy keeps its own instead (ADR-283).
   */
  forCopy(input: {
    source: { type: string; config: unknown; engine?: EvaluatorEngine | null };
    /** The engine the copy holds before a push or a sync. */
    stored?: EvaluatorEngine | null | undefined;
  }): { engine: EvaluatorEngine | null } {
    const { type, config, engine: held } = input.source;
    const isDecisionModel = isDecisionModelId;
    const read = readEvaluatorEngine({ type, config, engine: held, isDecisionModel });
    if (read.kind !== "engine") return { engine: null };
    if (!isJudgeEngine(read.engine)) return { engine: read.engine };
    return {
      engine: this.#withOwnExamples({ judge: read.engine, stored: input.stored, config }),
    };
  }

  #withOwnExamples({
    judge,
    stored,
    config,
  }: {
    judge: EvaluatorJudgeEngine;
    stored: EvaluatorEngine | null | undefined;
    config: unknown;
  }): EvaluatorJudgeEngine {
    const { examples: _source, ...own } = judge;
    return { ...own, ...this.#keptExamples({ from: stored, judge, config }) };
  }

  /** The examples `from` holds that the judge can still answer. */
  #keptExamples({
    from,
    judge: { resultType },
    config,
  }: {
    from: EvaluatorEngine | null | undefined;
    judge: EvaluatorJudgeEngine;
    config: unknown;
  }): { examples?: JudgeExample[] } {
    const settings = judgeSettingsOfConfig({ resultType, config });
    return keptJudgeExamplesOf({ examples: judgeExamplesOf(from), resultType, settings });
  }

  #assertDecisionAsks({
    engine,
    asks,
  }: {
    engine: ReturnType<typeof deriveEvaluatorEngine>;
    asks: DecisionAsks;
  }): void {
    if (engine.kind !== "derived" || engine.engine.kind !== "decision") {
      throw decisionAsksRefused("Only a judge on a decision model asks questions and reasons.");
    }
    const check = decisionAsksCheckOf({ resultType: engine.engine.resultType, ...asks });
    if (check.kind === "refused") throw decisionAsksRefused(check.message);
  }

  /** The stored questions and reasons, kept while the judge stays on a decision model. */
  #keptDecisionAsks({
    stored,
    judge,
  }: {
    stored: EvaluatorEngine | null | undefined;
    judge: EvaluatorJudgeEngine;
  }): DecisionAsks {
    const storedAsks = decisionAsksOf(stored);
    if (judge.resultType !== "score" || !storedAsks.reasons) return storedAsks;
    return storedAsks.questions ? { questions: storedAsks.questions } : {};
  }

  #assertFailOn({
    engine,
    config,
    failOn,
  }: {
    engine: ReturnType<typeof deriveEvaluatorEngine>;
    config: unknown;
    failOn: readonly string[];
  }): void {
    if (engine.kind !== "derived" || !isJudgeEngine(engine.engine)) {
      throw failOnRefused("Only an LLM judge marks answers as failing.");
    }
    const { resultType } = engine.engine;
    const settings = judgeSettingsOfConfig({ resultType, config });
    const check = judgeFailOnCheckOf({ resultType, settings, failOn });
    if (check.kind === "refused") throw failOnRefused(check.message);
  }

  /** The stored failing answers the judge can still give; none when its result type changed. */
  #keptFailOn({
    stored,
    judge,
    config,
  }: {
    stored: EvaluatorEngine | null | undefined;
    judge: EvaluatorJudgeEngine;
    config: unknown;
  }): string[] | undefined {
    if (!stored || !isJudgeEngine(stored) || stored.resultType !== judge.resultType) return void 0;
    const { resultType } = judge;
    const settings = judgeSettingsOfConfig({ resultType, config });
    const answers = judgeAnswersOf({ resultType, settings });
    const kept = keptFailOnOf({ failOn: stored.failOn ?? [], answers });
    return kept.length > 0 ? kept : void 0;
  }
}
