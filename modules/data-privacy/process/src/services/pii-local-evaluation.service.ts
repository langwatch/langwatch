/**
 * One evaluator or guardrail text answered inside this process, and tallied for staff.
 * Specs: pii-local-evaluation.feature, pii-redaction-outcome-tally.feature
 */
import {
  PII_SIMPLE_CHECK_OUTCOME,
  type PiiLocalEvaluation,
  type PiiLocalEvaluationInput,
} from "@langwatch/data-privacy-contract";
import { createLogger } from "@langwatch/observability";

import { batchCharactersOf, failureName } from "../rules/pii-redaction-model.rules.ts";
import type { DataPrivacyProjectScopeService } from "./data-privacy-project-scope.service.ts";
import type { PiiAnalysisMetricsOtelService } from "./pii-analysis-metrics-otel.service.ts";
import type { PiiLocalCheckService } from "./pii-local-check.service.ts";

const logger = createLogger("langwatch:data-privacy:pii-local-evaluation");

type LocalEvaluationDependencies = {
  check: Pick<PiiLocalCheckService, "evaluate">;
  scopes: Pick<DataPrivacyProjectScopeService, "getScopeFacts">;
  metrics: Pick<PiiAnalysisMetricsOtelService, "evaluationTallied">;
};

export class PiiLocalEvaluationService {
  static create(deps: LocalEvaluationDependencies): PiiLocalEvaluationService {
    return new PiiLocalEvaluationService(deps);
  }

  private constructor(private readonly deps: LocalEvaluationDependencies) {}

  async evaluate(input: PiiLocalEvaluationInput): Promise<PiiLocalEvaluation> {
    const answer = await this.deps.check.evaluate(input);
    await this.#tally(input);
    return answer;
  }

  /** A check whose organization cannot be read is answered all the same, and not tallied. */
  async #tally({ projectId, text, guardrail }: PiiLocalEvaluationInput): Promise<void> {
    try {
      const { organizationId } = await this.deps.scopes.getScopeFacts({ projectId });
      this.deps.metrics.evaluationTallied({
        organizationId,
        use: guardrail ? "guardrail" : "evaluator",
        outcome: PII_SIMPLE_CHECK_OUTCOME,
        sizes: { texts: 1, characters: batchCharactersOf([text]) },
      });
    } catch (error) {
      logger.warn(
        { projectId, reason: failureName(error) },
        "a simple PII check was answered and not tallied",
      );
    }
  }
}
