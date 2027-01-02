import type { AnalyticsApi } from "@langwatch/analytics-contract";
import type { AutomationFollowUpPrivacy } from "@langwatch/automation-contract";
import { REDACTED_MARKER, type TraceApi } from "@langwatch/trace-contract";

type FollowUpPrivacyDeps = Readonly<{
  traces: Pick<TraceApi, "hideRestrictedContent">;
  analytics: Pick<AnalyticsApi, "resolveSavedBackgroundQueryProtections">;
}>;

/**
 * What a follow-up leaves out of a dataset row, asked the way the row itself asks.
 * Spec: trigger-dataset-rows.feature.
 */
export class FollowUpVariablePrivacyService {
  private constructor(private readonly deps: FollowUpPrivacyDeps) {}

  static create(deps: FollowUpPrivacyDeps): FollowUpVariablePrivacyService {
    return new FollowUpVariablePrivacyService(deps);
  }

  async get({ projectId }: { projectId: string }): Promise<AutomationFollowUpPrivacy> {
    const [[readable], protections] = await Promise.all([
      this.deps.traces.hideRestrictedContent({
        projectId,
        contents: [{ derivedText: "variable" }],
        marker: REDACTED_MARKER,
      }),
      this.deps.analytics.resolveSavedBackgroundQueryProtections({ projectId }),
    ]);
    return {
      hidesVariables: readable?.derivedText !== "variable",
      hidesInput: protections.canSeeCapturedInput !== true,
      hidesOutput: protections.canSeeCapturedOutput !== true,
    };
  }
}
