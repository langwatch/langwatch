import {
  deriveEvaluatorEngine,
  isJudgeEngine,
  judgeAnswersOf,
  judgeFailOnCheckOf,
  type EvaluatorEngine,
  type EvaluatorJudgeEngine,
} from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { ValidationError } from "@langwatch/handled-error";
import { isDecisionModelId } from "@langwatch/model-provider-contract";
import { createLogger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";

const logger = createLogger("langwatch:evaluator:engine");

export const ONLINE_EVALUATIONS_FOUNDATIONS_FLAG =
  "release_online_evaluations_foundations" as const;

type Dependencies = {
  flags: Pick<FeatureFlagApi, "isEnabled">;
  projects: Pick<ProjectApi, "findOrganizationId">;
};

function recordOf(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** The settings a judge config runs: nested settings win, else the top level of the config. */
function judgeSettingsOf(config: unknown): Record<string, unknown> {
  const fields = recordOf(config);
  const nested = recordOf(fields.settings);
  return Object.keys(nested).length > 0 ? nested : fields;
}

function failOnRefused(message: string): ValidationError {
  return new ValidationError(message, { meta: { fieldErrors: { failOn: [message] } } });
}

/**
 * The engine a save records while the project has release_online_evaluations_foundations on. An
 * unknown legacy type clears it; a flag off or unreadable records none and readers derive it. A
 * judge keeps its failing answers across saves that do not name them (ADR-234, ADR-238).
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
   * the stored answers that are still the judge's own; null or empty clears them.
   */
  async forSave(input: {
    projectId: string;
    type: string;
    config: unknown;
    stored?: EvaluatorEngine | null;
    failOn?: readonly string[] | null;
  }): Promise<{ engine?: EvaluatorEngine | null }> {
    const derived = deriveEvaluatorEngine({
      type: input.type,
      config: input.config,
      isDecisionModel: isDecisionModelId,
    });
    const failOn = input.failOn && input.failOn.length > 0 ? input.failOn : undefined;
    if (failOn) this.#assertFailOn({ engine: derived, config: input.config, failOn });
    if (derived.kind !== "derived") return { engine: null };
    const recording = await this.#isRecording(input.projectId);
    if (failOn && !recording) {
      throw failOnRefused(
        "Failing answers are saved once online evaluations are on for this project.",
      );
    }
    if (!recording) return {};
    if (!isJudgeEngine(derived.engine)) return { engine: derived.engine };

    const kept =
      input.failOn === undefined
        ? this.#keptFailOn({ stored: input.stored, judge: derived.engine, config: input.config })
        : failOn;
    return { engine: kept ? { ...derived.engine, failOn: [...kept] } : derived.engine };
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
    const check = judgeFailOnCheckOf({
      resultType: engine.engine.resultType,
      settings: judgeSettingsOf(config),
      failOn,
    });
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
    const answers = judgeAnswersOf({
      resultType: judge.resultType,
      settings: judgeSettingsOf(config),
    });
    const kept = (stored.failOn ?? []).filter((answer) => answers.includes(answer));
    if (kept.length === 0 || new Set(kept).size === answers.length) return void 0;
    return kept;
  }

  async #isRecording(projectId: string): Promise<boolean> {
    try {
      const organizationId = await this.#deps.projects.findOrganizationId(projectId);
      if (!organizationId) return false;
      return await this.#deps.flags.isEnabled(ONLINE_EVALUATIONS_FOUNDATIONS_FLAG, {
        kind: "project",
        projectId,
        organizationId,
      });
    } catch (error) {
      logger.warn(
        { projectId, error: error instanceof Error ? error.message : String(error) },
        "Could not read whether the project records evaluator engines; recording none",
      );
      return false;
    }
  }
}
