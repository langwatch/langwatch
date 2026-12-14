import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { createLogger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";

import { ONLINE_EVALUATIONS_EDITOR_FLAG } from "../../execution/services/evaluation-editor-flag.service.ts";

const logger = createLogger("langwatch:evaluation:microbatch-flag");

export const ONLINE_EVALUATIONS_MICROBATCH_FLAG = "release_online_evaluations_microbatch" as const;

type EvaluationMicrobatchFlagDeps = Readonly<{
  flags: Pick<FeatureFlagApi, "isEnabled">;
  projects: Pick<ProjectApi, "findOrganizationId">;
}>;

/** Whether a project runs its micro-batch plans: the editor's flag and the micro-batch's. */
export class EvaluationMicrobatchFlagService {
  static create(deps: EvaluationMicrobatchFlagDeps): EvaluationMicrobatchFlagService {
    return new EvaluationMicrobatchFlagService(deps);
  }

  private constructor(private readonly deps: EvaluationMicrobatchFlagDeps) {}

  /** An unreadable flag reads as off, which leaves a micro-batch plan judging nothing. */
  async isOn(projectId: string): Promise<boolean> {
    try {
      return await this.isOnStrictly(projectId);
    } catch (error) {
      logger.warn(
        { projectId, error: error instanceof Error ? error.message : String(error) },
        "Could not read whether the project runs the online evaluation micro-batch; reading off",
      );
      return false;
    }
  }

  /** The flag as stored; a failed read throws, so a caller can tell it apart from off. */
  async isOnStrictly(projectId: string): Promise<boolean> {
    const organizationId = await this.deps.projects.findOrganizationId(projectId);
    if (!organizationId) return false;
    const target = { kind: "project" as const, projectId, organizationId };
    const [editor, microbatch] = await Promise.all([
      this.deps.flags.isEnabled(ONLINE_EVALUATIONS_EDITOR_FLAG, target),
      this.deps.flags.isEnabled(ONLINE_EVALUATIONS_MICROBATCH_FLAG, target),
    ]);
    return editor && microbatch;
  }
}
