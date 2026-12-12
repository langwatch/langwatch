import { HandledError } from "@langwatch/handled-error";
import {
  ModelNotConfiguredError,
  ModelRestrictedForFeatureError,
} from "@langwatch/model-provider-contract";
import { createLogger } from "@langwatch/observability";
import { resolveRunModels } from "@langwatch/scenario-contract";
import type {
  ScenarioExecutionPrefetchInput,
  ScenarioExecutionPrefetchResult,
  TargetAdapterData,
} from "@langwatch/scenario-contract";

import type { ScenarioExecutionLookupService } from "../../../services/scenario-execution-lookup.service.ts";

const logger = createLogger("langwatch:scenarios:data-prefetcher");

type ScenarioResult = Awaited<ReturnType<ScenarioExecutionLookupService["getScenarioExecution"]>>;

export type ResolvedModels =
  | {
      success: true;
      adapter: string | undefined;
      simulator: string;
      judge: string;
    }
  | { success: false; result: ScenarioExecutionPrefetchResult };

/** Names the models a run uses: the plan's pick, else the case's, else the project default. */
export class ScenarioPrefetchModelResolutionService {
  static create(options: {
    lookups: Pick<ScenarioExecutionLookupService, "resolveModel">;
  }): ScenarioPrefetchModelResolutionService {
    return new ScenarioPrefetchModelResolutionService(options.lookups);
  }

  private constructor(
    private readonly lookups: Pick<ScenarioExecutionLookupService, "resolveModel">,
  ) {}

  async resolve({
    projectId,
    adapter: adapterData,
    scenario,
    plan,
  }: {
    projectId: string;
    adapter: TargetAdapterData;
    scenario: Pick<ScenarioResult, "simulatorModel" | "judgeModel">;
    plan: ScenarioExecutionPrefetchInput["plan"];
  }): Promise<ResolvedModels> {
    try {
      let adapter: string | undefined;
      if (adapterData.type === "prompt") {
        adapter =
          adapterData.model ??
          (await this.lookups.resolveModel({
            featureKey: "scenarios.agent_under_test",
            projectId,
          }));
      }
      // The plan's pick, else the case's, else the project default — and each
      // answer expanded, because a `latest` alias is stored verbatim and no
      // provider understands it as a model id.
      const { simulatorModel, judgeModel } = await resolveRunModels({
        plan: { simulatorModel: plan?.simulatorModel, judgeModel: plan?.judgeModel },
        scenario: {
          simulatorModel: scenario.simulatorModel,
          judgeModel: scenario.judgeModel,
        },
        resolveFeatureModel: (featureKey) => this.lookups.resolveModel({ featureKey, projectId }),
      });

      return { success: true, adapter, simulator: simulatorModel, judge: judgeModel };
    } catch (error) {
      // A project with no model set for scenarios is the customer's to fix and carries its own
      // remediation message, so it is named rather than left reasonless — otherwise the caller
      // cannot tell it from a fault of ours. Any other failure here is ours. `error` reaches the
      // customer as the reason a run was refused, so only a message LangWatch authored may go in
      // it.
      if (!(error instanceof HandledError)) {
        logger.error({ projectId, error }, "Model resolution failed for a scenario run");
      }

      return {
        success: false,
        result: {
          success: false,
          error:
            error instanceof HandledError
              ? error.message
              : "The models this run needs could not be resolved",
          ...(error instanceof ModelNotConfiguredError ||
          error instanceof ModelRestrictedForFeatureError
            ? { reason: "model_not_configured" as const }
            : {}),
        },
      };
    }
  }
}
