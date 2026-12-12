import { deriveEvaluatorEngine, type EvaluatorEngine } from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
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

/**
 * The engine an evaluator save records beside its legacy fields, while the project has
 * release_online_evaluations_foundations on. An unknown legacy type clears it; a flag that is off
 * or cannot be read records none: readers derive the engine, so a save is never held up for it.
 * @see modules/evaluator/specs/evaluator-engine.feature
 */
export class EvaluatorEngineService {
  readonly #deps: Dependencies;

  private constructor(deps: Dependencies) {
    this.#deps = deps;
  }

  static create(deps: Dependencies): EvaluatorEngineService {
    return new EvaluatorEngineService(deps);
  }

  /** The engine a save records: absent keeps the stored one, null clears it. */
  async forSave(input: {
    projectId: string;
    type: string;
    config: unknown;
  }): Promise<{ engine?: EvaluatorEngine | null }> {
    const derived = deriveEvaluatorEngine({
      type: input.type,
      config: input.config,
      isDecisionModel: isDecisionModelId,
    });
    if (derived.kind !== "derived") return { engine: null };
    if (!(await this.#isRecording(input.projectId))) return {};
    return { engine: derived.engine };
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
