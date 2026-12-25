import type {
  EvaluationCost,
  EvaluationJudgedOn,
  EvaluationResultColumns,
} from "@langwatch/evaluation-contract";
import type { EvaluatorEngine } from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { createLogger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";

import type { JudgeTokens } from "../../../rules/evaluation-judge-tokens.rules.ts";
import { onlineEvaluationResultColumns } from "../../../rules/evaluation-result-columns.rules.ts";
import { ONLINE_EVALUATIONS_EDITOR_FLAG } from "./evaluation-editor-flag.service.ts";

const logger = createLogger("langwatch:evaluation:result-columns");

/**
 * The result columns an online run records, while its project has
 * release_online_evaluations_editor on. A flag that cannot be read records none: the
 * columns are additive, and a run is never held up for them.
 * @see modules/evaluation/specs/evaluation-result-columns.feature
 */
export class EvaluationResultColumnsService {
  static create(deps: {
    flags: Pick<FeatureFlagApi, "isEnabled">;
    projects: Pick<ProjectApi, "findOrganizationId">;
  }): EvaluationResultColumnsService {
    return new EvaluationResultColumnsService(deps);
  }

  private constructor(
    private readonly deps: {
      flags: Pick<FeatureFlagApi, "isEnabled">;
      projects: Pick<ProjectApi, "findOrganizationId">;
    },
  ) {}

  /** The columns the run records; none, an empty object, while the project records none. */
  async forOnlineRun(input: {
    projectId: string;
    evaluatorType: string;
    /** The resolved version's engine; absent, the engine is read off `evaluatorType`. */
    engine?: EvaluatorEngine | null | undefined;
    threadId: string | undefined;
    judged: boolean;
    /** A backfill's run always records its columns: its origin keeps every reaction off it. */
    isBackfill?: boolean;
    cost?: EvaluationCost | undefined;
    /** The reason code a failed run's judge picked (ADR-240). */
    reason?: string | undefined;
    /** The input tokens an LLM judge call sent and the ones its cache served (ADR-249). */
    judgeTokens?: JudgeTokens | undefined;
    /** What the judge read beside text (ADR-238 decision 9). */
    judgedOn?: EvaluationJudgedOn | undefined;
  }): Promise<EvaluationResultColumns> {
    if (!input.isBackfill && !(await this.isRecording(input.projectId))) return {};
    return onlineEvaluationResultColumns(input);
  }

  private async isRecording(projectId: string): Promise<boolean> {
    try {
      const organizationId = await this.deps.projects.findOrganizationId(projectId);
      if (!organizationId) return false;
      return await this.deps.flags.isEnabled(ONLINE_EVALUATIONS_EDITOR_FLAG, {
        kind: "project",
        projectId,
        organizationId,
      });
    } catch (error) {
      logger.warn(
        { projectId, error: error instanceof Error ? error.message : String(error) },
        "Could not read whether the project records evaluation result columns; recording none",
      );
      return false;
    }
  }
}
