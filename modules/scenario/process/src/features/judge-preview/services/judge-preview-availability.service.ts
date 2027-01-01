/**
 * Whether LangWatch Judge (preview) may judge for a project: on LangWatch Cloud, with the
 * release flag on for the project's organization, and a route table that can answer it. Asked
 * before a run starts and on every call.
 * @see modules/scenario/specs/judge-preview.feature
 */
import type { FeatureFlagApi, FeatureFlagKey } from "@langwatch/feature-flag-contract";
import {
  INSTANT_EVAL_HOSTED_DISABLED_MESSAGE,
  INSTANT_EVALS_HOSTED_CLASSIFIER_ONLY_FLAG,
  INSTANT_EVALS_HOSTED_DISABLED_FLAG,
  type InstantEvalJudgeApi,
} from "@langwatch/instant-eval-judge-contract";
import { createLogger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";
import { JudgePreviewUnavailableError } from "@langwatch/scenario-contract";

export const JUDGE_PREVIEW_FLAG_KEY = "release_langwatch_judge_preview";
export const JUDGE_FULL_TRACE_FLAG_KEY = "release_langwatch_judge_full_trace";

const logger = createLogger("langwatch:scenario:judge-preview");

const PICK_ANOTHER = "Pick another judge model on the scenario, the suite or in Default models.";
/** The one refusal for an install that is not LangWatch Cloud, before a run or on a call. */
export const JUDGE_PREVIEW_NOT_ON_CLOUD = `LangWatch Judge (preview) runs on LangWatch Cloud only, so it cannot judge on this installation. ${PICK_ANOTHER}`;
const NOT_TURNED_ON = `LangWatch Judge (preview) is not turned on for this organization yet. ${PICK_ANOTHER}`;
/** An organization kept on the hosted classifier, before a run or on a call. */
export const JUDGE_PREVIEW_RESTRICTED =
  "This organization is kept on LangWatch Instant (preview), so LangWatch Judge (preview) " +
  `cannot judge for it. ${PICK_ANOTHER}`;
/** An organization LangWatch's hosted models are switched off for, before a run or on a call. */
export const JUDGE_PREVIEW_HOSTED_OFF = `${INSTANT_EVAL_HOSTED_DISABLED_MESSAGE} ${PICK_ANOTHER}`;
const NOT_CONFIGURED = `LangWatch Judge (preview) is not set up on this installation yet, so it cannot judge. ${PICK_ANOTHER}`;

export type JudgePreviewAvailability =
  | Readonly<{ isAvailable: true }>
  | Readonly<{ isAvailable: false; message: string }>;

type JudgePreviewAvailabilityDeps = Readonly<{
  featureFlags: Pick<FeatureFlagApi, "isEnabled" | "resolveEnabledState">;
  projects: Pick<ProjectApi, "findOrganizationId">;
  judges: Pick<InstantEvalJudgeApi, "isScenarioJudgeConfigured">;
  isSaas: boolean;
}>;

export class JudgePreviewAvailabilityService {
  static create(deps: JudgePreviewAvailabilityDeps): JudgePreviewAvailabilityService {
    return new JudgePreviewAvailabilityService(deps);
  }

  private constructor(private readonly deps: JudgePreviewAvailabilityDeps) {}

  /** A self-hosted install is refused before any flag is read, so no flag can open it there. */
  async availabilityFor({ projectId }: { projectId: string }): Promise<JudgePreviewAvailability> {
    if (!this.deps.isSaas) return { isAvailable: false, message: JUDGE_PREVIEW_NOT_ON_CLOUD };
    const organizationId = await this.deps.projects.findOrganizationId(projectId);
    // A project with no organization reads as off: no organization rule could name it.
    if (!organizationId) return { isAvailable: false, message: NOT_TURNED_ON };
    // Asked of the organization only, as the pickers and the Judge default's save gate ask it.
    const { featureFlags } = this.deps;
    const target = { kind: "organization", organizationId } as const;
    if (!(await featureFlags.isEnabled(JUDGE_PREVIEW_FLAG_KEY, target))) {
      return { isAvailable: false, message: NOT_TURNED_ON };
    }
    const stateOf = (flag: FeatureFlagKey) => featureFlags.resolveEnabledState(flag, target);
    const hostedOff = await stateOf(INSTANT_EVALS_HOSTED_DISABLED_FLAG);
    if (hostedOff === "on") return { isAvailable: false, message: JUDGE_PREVIEW_HOSTED_OFF };
    const classifierOnly = await stateOf(INSTANT_EVALS_HOSTED_CLASSIFIER_ONLY_FLAG);
    // Either one unread cannot be ruled out, so the caller is told to retry.
    if (hostedOff === "unreadable" || classifierOnly === "unreadable") {
      throw new JudgePreviewUnavailableError();
    }
    if (classifierOnly === "on") return { isAvailable: false, message: JUDGE_PREVIEW_RESTRICTED };
    // A flag turned on before the route table names a turn decision backend would fail every run
    // at its first turn, so the run is refused before it starts instead.
    const isConfigured = await this.deps.judges.isScenarioJudgeConfigured();
    return isConfigured ? { isAvailable: true } : { isAvailable: false, message: NOT_CONFIGURED };
  }

  /** Whether the judge is shown a long trace's contents; a flag that cannot be read is off. */
  async isFullTraceOn({ projectId }: { projectId: string }): Promise<boolean> {
    if (!this.deps.isSaas) return false;
    try {
      const organizationId = await this.deps.projects.findOrganizationId(projectId);
      if (!organizationId) return false;
      const target = { kind: "project", projectId, organizationId } as const;
      return await this.deps.featureFlags.isEnabled(JUDGE_FULL_TRACE_FLAG_KEY, target);
    } catch (error) {
      logger.warn({ projectId, error }, "The full trace flag could not be read, so it is off");
      return false;
    }
  }
}
