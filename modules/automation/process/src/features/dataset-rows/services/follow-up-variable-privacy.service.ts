import type { AutomationFollowUpPrivacy } from "@langwatch/automation-contract";
import { REDACTED_MARKER, type TraceApi } from "@langwatch/trace-contract";

/**
 * Whether a follow-up leaves the evaluation's variables out of a dataset row, asked the way the
 * row itself asks. Spec: trigger-dataset-rows.feature.
 */
export class FollowUpVariablePrivacyService {
  private constructor(private readonly traces: Pick<TraceApi, "hideRestrictedContent">) {}

  static create(traces: Pick<TraceApi, "hideRestrictedContent">): FollowUpVariablePrivacyService {
    return new FollowUpVariablePrivacyService(traces);
  }

  async get({ projectId }: { projectId: string }): Promise<AutomationFollowUpPrivacy> {
    const [readable] = await this.traces.hideRestrictedContent({
      projectId,
      contents: [{ derivedText: "variable" }],
      marker: REDACTED_MARKER,
    });
    return { hidesVariables: readable?.derivedText !== "variable" };
  }
}
