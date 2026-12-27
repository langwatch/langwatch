/**
 * One classify for a caller that records its own spend. LangWatch's hosted models obey the
 * organization's switches as a metered call does, and a refusal is a skip here.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-hosted-switches.feature
 */
import {
  type InstantEvalClassification,
  instantEvalCostUsd,
  type InstantEvalJudgement,
  type InstantEvalPricing,
  instantEvalSkipped,
  NANO_USD_PER_USD,
} from "@langwatch/instant-eval-judge-contract";
import type { Logger } from "@langwatch/observability";

import { instantEvalSkipReasonOf } from "../rules/instant-eval-judge-refusal.rules.ts";
import { instantEvalJudgeUnroutedWorstCaseNanoUsd } from "../rules/instant-eval-judge-route-cost.rules.ts";
import type { InstantEvalJudgeAdmissionService } from "./instant-eval-judge-admission.service.ts";
import { InstantEvalJudgeCeilingSendService } from "./instant-eval-judge-ceiling-send.service.ts";
import type { InstantEvalJudgeClassifyService } from "./instant-eval-judge-classify.service.ts";

type UnmeteredDeps = Readonly<{
  admission: Pick<InstantEvalJudgeAdmissionService, "placed">;
  classify: Pick<InstantEvalJudgeClassifyService, "classify">;
  /** The route a call that names none is sent on, where the install has one. */
  defaultRoute: InstantEvalClassification["route"];
  pricing: InstantEvalPricing | undefined;
  logger: Pick<Logger, "error">;
}>;

export class InstantEvalJudgeUnmeteredService {
  private constructor(private readonly deps: UnmeteredDeps) {}

  static create(deps: UnmeteredDeps): InstantEvalJudgeUnmeteredService {
    return new InstantEvalJudgeUnmeteredService(deps);
  }

  async classify(input: InstantEvalClassification): Promise<InstantEvalJudgement> {
    if (input.decisionModel) return this.deps.classify.classify(input);
    const { projectId, organizationId } = input;
    const isRouted = (input.route ?? this.deps.defaultRoute) !== undefined;
    const placed = await this.deps.admission.placed({ projectId, organizationId, isRouted });
    if (placed.outcome === "refused") return instantEvalSkipped(instantEvalSkipReasonOf(placed));
    if (!placed.isClassifierOnly) return this.deps.classify.classify(input);
    const { route, ...call } = input;
    const judgement = await this.classifyOffRoute({ call, isRouteSent: route !== undefined });
    // Told to a caller that sent the route: it files a routed answer under the route's own key.
    return route ? { ...judgement, isRouteDropped: true } : judgement;
  }

  /**
   * A caller that sent a route left its ceiling to the router. With the route dropped, the
   * classifier's one send is held on that ceiling here; with none sent, the caller holds it.
   */
  private async classifyOffRoute({
    call,
    isRouteSent,
  }: {
    call: Omit<InstantEvalClassification, "route">;
    isRouteSent: boolean;
  }): Promise<InstantEvalJudgement> {
    const { costCeiling, text, questions, signal } = call;
    if (!isRouteSent || !costCeiling) return this.deps.classify.classify(call);
    const { pricing, logger } = this.deps;
    const sent = await InstantEvalJudgeCeilingSendService.create({ costCeiling, logger }).send({
      heldNanoUsd: instantEvalJudgeUnroutedWorstCaseNanoUsd({ text, questions, pricing }),
      signal,
      backend: "hosted_classifier",
      send: async (bill) => {
        const judgement = await this.deps.classify.classify(call);
        const { inputTokens } = judgement;
        const costUsd = instantEvalCostUsd({ inputTokens, ...(pricing ? { pricing } : {}) });
        bill(Math.ceil(costUsd * NANO_USD_PER_USD));
        return judgement;
      },
    });
    return sent.isHeld ? sent.value : instantEvalSkipped("query_cost_ceiling");
  }
}
