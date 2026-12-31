import {
  type DataPrivacyApi,
  isBeforePiiChecksPayer,
  PiiChecksPriceAdminOnlyError,
  PiiModelPlanRequiredError,
} from "@langwatch/data-privacy-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import type { GatewayGuardrailResource } from "@langwatch/gateway-contract";
import { createLogger } from "@langwatch/observability";

const logger = createLogger("langwatch:gateway:guardrails");

type PiiPlanDependencies = {
  privacy: Pick<DataPrivacyApi, "getPiiEvaluationAccess" | "getPiiCheckTerms">;
  evaluators: Pick<EvaluatorApi, "detectedPiiBeforePayer">;
};

/** What dates a guardrail's PII detection: its mark, else its evaluator's versions. */
type Dated = Pick<GatewayGuardrailResource, "evaluatorId" | "keepsPiiAge">;

/**
 * PII detection is paid, so a guardrail that starts to run it needs the paid plan or the licence,
 * and an accepted price. Evaluators older than the price run for free where no payer is found.
 * @see modules/gateway/specs/gateway-guardrail-evaluators.feature
 */
export class GatewayGuardrailPiiPlanService {
  static create(deps: PiiPlanDependencies): GatewayGuardrailPiiPlanService {
    return new GatewayGuardrailPiiPlanService(deps);
  }

  private constructor(private readonly deps: PiiPlanDependencies) {}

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
    const access = await this.deps.privacy.getPiiEvaluationAccess({ projectId });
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
    const { terms } = await this.deps.privacy.getPiiCheckTerms({ projectId });
    if (terms.kind === "not_accepted") throw new PiiChecksPriceAdminOnlyError();
  }

  /** One whose evaluator cannot be read counts as older, as its run keeps checking then. */
  async areOlderThanPrice({
    projectId,
    guardrails,
  }: {
    projectId: string;
    guardrails: readonly Dated[];
  }): Promise<boolean> {
    const unmarked = guardrails.filter(({ keepsPiiAge }) => !keepsPiiAge);
    const older = await Promise.all(
      [...new Set(unmarked.map(({ evaluatorId }) => evaluatorId))].map((evaluatorId) =>
        this.deps.evaluators
          .detectedPiiBeforePayer({ projectId, evaluatorId })
          .catch((error: unknown) => {
            logger.warn(
              { projectId, evaluatorId, error },
              "could not read whether a PII guardrail is older than its price",
            );
            return true;
          }),
      ),
    );
    return older.every(Boolean);
  }

  /**
   * PII detection moved to another PII evaluator: older than its price, it stays older. A guardrail
   * made since then was only as old as the evaluator it leaves, so it asks for the price.
   */
  async markMoved({
    projectId,
    guardrail,
  }: {
    projectId: string;
    guardrail: Dated & Pick<GatewayGuardrailResource, "createdAt">;
  }): Promise<{ keepsPiiAge?: true }> {
    if (guardrail.keepsPiiAge) return {};
    if (!(await this.areOlderThanPrice({ projectId, guardrails: [guardrail] }))) return {};
    if (isBeforePiiChecksPayer({ at: guardrail.createdAt.getTime() })) return { keepsPiiAge: true };
    await this.assertIncluded({ projectId });
    return {};
  }
}
