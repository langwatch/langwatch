import { PiiModelPlanRequiredError, type DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { CreateGatewayGuardrailInput } from "@langwatch/gateway-contract";
import { type Instant, nowInstant } from "@langwatch/time";

type PiiPriceYes = { piiPriceConfirmedAt?: Instant | null };

/**
 * PII detection is paid, so a guardrail that starts to run it needs the paid plan or the licence.
 * A yes to its price is kept, and never asked for here.
 * @see modules/gateway/specs/gateway-guardrail-evaluators.feature
 */
export class GatewayGuardrailPiiPriceService {
  static create(
    privacy: Pick<DataPrivacyApi, "getPiiEvaluationAccess">,
  ): GatewayGuardrailPiiPriceService {
    return new GatewayGuardrailPiiPriceService(privacy);
  }

  private constructor(private readonly privacy: Pick<DataPrivacyApi, "getPiiEvaluationAccess">) {}

  /** What a write that chooses the evaluator keeps; another evaluator has no price to agree to. */
  async onChoice({
    projectId,
    detectsPii,
    confirmsPiiPrice,
  }: Pick<CreateGatewayGuardrailInput, "projectId" | "confirmsPiiPrice"> & {
    detectsPii: boolean;
  }): Promise<PiiPriceYes> {
    if (!detectsPii) return { piiPriceConfirmedAt: null };
    await this.assertPlan(projectId);
    return confirmsPiiPrice ? { piiPriceConfirmedAt: nowInstant() } : {};
  }

  /**
   * Access that cannot be read, a server with no PII model, or a price still to accept in Data
   * privacy lets the save through: each check asks again, and bills nothing without them.
   */
  private async assertPlan(projectId: string): Promise<void> {
    const access = await this.privacy.getPiiEvaluationAccess({ projectId });
    if (access.kind === "plan_required") {
      throw new PiiModelPlanRequiredError({ selfHosted: access.selfHosted });
    }
    if (access.kind === "not_paid" && access.reason === "plan_required") {
      throw new PiiModelPlanRequiredError({ selfHosted: false });
    }
  }
}
