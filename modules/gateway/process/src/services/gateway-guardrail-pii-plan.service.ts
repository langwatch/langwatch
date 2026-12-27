import { PiiModelPlanRequiredError, type DataPrivacyApi } from "@langwatch/data-privacy-contract";

type Privacy = Pick<DataPrivacyApi, "getPiiEvaluationAccess">;

/**
 * PII detection is paid, so a guardrail that starts to run it needs the paid plan or the licence.
 * @see modules/gateway/specs/gateway-guardrail-evaluators.feature
 */
export class GatewayGuardrailPiiPlanService {
  static create(privacy: Privacy): GatewayGuardrailPiiPlanService {
    return new GatewayGuardrailPiiPlanService(privacy);
  }

  private constructor(private readonly privacy: Privacy) {}

  /**
   * Access that cannot be read, a server with no PII model, or a price still to accept in Data
   * privacy lets the save through: each check asks again, and charges nothing without them.
   */
  async assertIncluded({ projectId }: { projectId: string }): Promise<void> {
    const access = await this.privacy.getPiiEvaluationAccess({ projectId });
    if (access.kind === "plan_required") {
      throw new PiiModelPlanRequiredError({ selfHosted: access.selfHosted });
    }
    if (access.kind === "not_paid" && access.reason === "plan_required") {
      throw new PiiModelPlanRequiredError({ selfHosted: false });
    }
  }
}
