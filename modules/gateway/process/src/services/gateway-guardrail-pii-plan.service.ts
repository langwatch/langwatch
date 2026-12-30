import {
  type DataPrivacyApi,
  PiiChecksPriceAdminOnlyError,
  PiiModelPlanRequiredError,
} from "@langwatch/data-privacy-contract";

type Privacy = Pick<DataPrivacyApi, "getPiiEvaluationAccess" | "getPiiCheckTerms">;

/**
 * PII detection is paid, so a guardrail that starts to run it needs the paid plan or the licence,
 * and an accepted price. Evaluators older than the price run for free where no payer is found.
 * @see modules/gateway/specs/gateway-guardrail-evaluators.feature
 */
export class GatewayGuardrailPiiPlanService {
  static create(privacy: Privacy): GatewayGuardrailPiiPlanService {
    return new GatewayGuardrailPiiPlanService(privacy);
  }

  private constructor(private readonly privacy: Privacy) {}

  /**
   * Access that cannot be read, or a server with no PII model, lets the save through: each check
   * asks again, and charges nothing without them.
   */
  async assertIncluded({
    projectId,
    isOlderThanPrice,
  }: {
    projectId: string;
    /** Whether what starts ran PII detection before its price; left out, it is new. */
    isOlderThanPrice?: () => Promise<boolean>;
  }): Promise<void> {
    const access = await this.privacy.getPiiEvaluationAccess({ projectId });
    const isUnpaid =
      access.kind === "not_paid" || (access.kind === "plan_required" && !access.selfHosted);
    if (isUnpaid && (await isOlderThanPrice?.())) return;
    if (access.kind === "plan_required") {
      throw new PiiModelPlanRequiredError({ selfHosted: access.selfHosted });
    }
    if (access.kind === "not_paid" && access.reason === "plan_required") {
      throw new PiiModelPlanRequiredError({ selfHosted: false });
    }
    if (access.kind !== "available" && access.kind !== "not_paid") return;
    const { terms } = await this.privacy.getPiiCheckTerms({ projectId });
    if (terms.kind === "not_accepted") throw new PiiChecksPriceAdminOnlyError();
  }
}
