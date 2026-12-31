import {
  decisionAsksCheckOf,
  decisionAsksOf,
  deriveEvaluatorEngine,
  EvaluatorExamplesUnavailableError,
  isJudgeEngine,
  isVerdictEngine,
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
  type EvaluatorVerdictEngine,
  type JudgeExample,
  type JudgeExamplesChange,
} from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { ValidationError } from "@langwatch/handled-error";
import { isDecisionModelId } from "@langwatch/model-provider-contract";
import { createLogger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";

import { withChangedExamples } from "../rules/evaluator-example.rules.ts";
import type { EvaluatorCorrectionService } from "./evaluator-correction.service.ts";

const logger = createLogger("langwatch:evaluator:engine");

export const ONLINE_EVALUATIONS_EDITOR_FLAG = "release_online_evaluations_editor" as const;

type Dependencies = {
  flags: Pick<FeatureFlagApi, "isEnabled">;
  projects: Pick<ProjectApi, "findOrganizationId">;
  corrections: Pick<EvaluatorCorrectionService, "reread">;
};

type EngineSave = {
  evaluatorId: string;
  projectId: string;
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

/** Whether an engine holds what no legacy field does: failing answers, asks or examples. */
function holdsEngineOnlyFields(engine: EvaluatorEngine): boolean {
  if (engine.kind === "agent") return (engine.failOn?.length ?? 0) > 0;
  if (!isJudgeEngine(engine)) return false;
  const held = (engine.failOn?.length ?? 0) + (engine.examples?.length ?? 0);
  return held > 0 || hasAsks(decisionAsksOf(engine));
}

/**
 * The engine a save records while the project has release_online_evaluations_editor on. An
 * unknown legacy type clears it; a flag off or unreadable records none and readers derive it. A
 * judge keeps its failing answers and its examples across saves (ADR-234, ADR-238, ADR-283).
 */
export class EvaluatorEngineService {
  readonly #deps: Dependencies;

  private constructor(deps: Dependencies) {
    this.#deps = deps;
  }

  static create(deps: Dependencies): EvaluatorEngineService {
    return new EvaluatorEngineService(deps);
  }

  /**
   * The engine a save records: absent keeps the stored one, null clears it. `failOn` absent keeps
   * the stored answers that are still the judge's own; null or empty clears them. `decisionAsks`
   * follows the same rule for a decision model judge's questions and reasons (ADR-240).
   */
  async forSave({
    examples,
    ...saved
  }: EngineSave & {
    /** What the save changes of the examples; the others are kept while it can answer them. */
    examples?: JudgeExamplesChange | undefined;
  }): Promise<{ engine?: EvaluatorEngine | null }> {
    if (!examples) return this.#engineOf(saved);
    const { evaluatorId, projectId, stored = null, type, config } = saved;
    const isChanged = examples.add.length + examples.remove.length > 0;
    if (isChanged && !(await this.#isRecording(projectId))) {
      throw new EvaluatorExamplesUnavailableError(evaluatorId);
    }
    const change = await this.#deps.corrections.reread({
      projectId,
      evaluatorId,
      change: examples,
    });
    const changed = withChangedExamples({ evaluatorId, stored, type, config, change });
    const recorded = await this.#engineOf({ ...saved, ...changed });
    // Recording can go off between the two reads, and the change would then be lost. A config no
    // judge is read from clears the engine, and the examples added with it.
    const isLost = isChanged && recorded.engine === undefined;
    const holdsNone = !recorded.engine || !isJudgeEngine(recorded.engine);
    if (isLost || (examples.add.length > 0 && holdsNone)) {
      throw new EvaluatorExamplesUnavailableError(evaluatorId);
    }
    return recorded;
  }

  async #engineOf(input: EngineSave): Promise<{ engine?: EvaluatorEngine | null }> {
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
    const recording = await this.#isRecording(input.projectId);
    this.#assertRecording({ input, recording, failOn, asks });
    if (!recording) return {};
    if (!isVerdictEngine(derived.engine)) return { engine: derived.engine };

    const kept =
      input.failOn === undefined
        ? this.#keptFailOn({ stored: input.stored, judge: derived.engine, config: input.config })
        : failOn;
    const marked = kept ? { failOn: [...kept] } : {};
    if (derived.engine.kind === "agent") return { engine: { ...derived.engine, ...marked } };
    const judge = {
      ...derived.engine,
      ...marked,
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
  async forCopy(input: {
    projectId: string;
    source: { type: string; config: unknown; engine?: EvaluatorEngine | null };
    /** The engine the copy holds before a push or a sync. */
    stored?: EvaluatorEngine | null | undefined;
  }): Promise<{ engine: EvaluatorEngine | null }> {
    const { type, config, engine: held } = input.source;
    const isDecisionModel = isDecisionModelId;
    const read = readEvaluatorEngine({ type, config, engine: held, isDecisionModel });
    if (read.kind !== "engine") return { engine: null };
    const engine = isJudgeEngine(read.engine)
      ? this.#withOwnExamples({ judge: read.engine, stored: input.stored, config })
      : read.engine;
    if (holdsEngineOnlyFields(engine)) return { engine };
    return { engine: (await this.#isRecording(input.projectId)) ? engine : null };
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

  /** A save that sets or clears what only the engine holds is refused while none is recorded. */
  #assertRecording({
    input,
    recording,
    failOn,
    asks,
  }: {
    input: Pick<EngineSave, "stored" | "failOn" | "decisionAsks">;
    recording: boolean;
    failOn: readonly string[] | undefined;
    asks: DecisionAsks | undefined;
  }): void {
    if (recording) return;
    const storedFailOn =
      input.stored && isVerdictEngine(input.stored) ? input.stored.failOn : void 0;
    const clearing = input.failOn !== undefined && !failOn && (storedFailOn?.length ?? 0) > 0;
    if (failOn || clearing) {
      throw failOnRefused(
        "Failing answers are saved once online evaluations are on for this project.",
      );
    }
    const clearingAsks =
      input.decisionAsks !== undefined && !asks && hasAsks(decisionAsksOf(input.stored));
    if (asks || clearingAsks) {
      throw decisionAsksRefused(
        "Questions and reasons are saved once online evaluations are on for this project.",
      );
    }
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
    if (engine.kind !== "derived" || !isVerdictEngine(engine.engine)) {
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
    judge: EvaluatorVerdictEngine;
    config: unknown;
  }): string[] | undefined {
    if (!stored || !isVerdictEngine(stored) || stored.resultType !== judge.resultType)
      return void 0;
    const { resultType } = judge;
    const settings = judgeSettingsOfConfig({ resultType, config });
    const answers = judgeAnswersOf({ resultType, settings });
    const kept = keptFailOnOf({ failOn: stored.failOn ?? [], answers });
    return kept.length > 0 ? kept : void 0;
  }

  /** Whether the project has the online evaluations editor on; false when it cannot be read. */
  isRecording(projectId: string): Promise<boolean> {
    return this.#isRecording(projectId);
  }

  async #isRecording(projectId: string): Promise<boolean> {
    try {
      const organizationId = await this.#deps.projects.findOrganizationId(projectId);
      if (!organizationId) return false;
      return await this.#deps.flags.isEnabled(ONLINE_EVALUATIONS_EDITOR_FLAG, {
        kind: "project",
        projectId,
        organizationId,
      });
    } catch (error) {
      logger.warn(
        { projectId, error },
        "Could not read whether the project records evaluator engines; recording none",
      );
      return false;
    }
  }
}
