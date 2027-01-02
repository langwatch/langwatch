/**
 * One classify for a caller that records its own spend. LangWatch's hosted models obey the
 * organization's switches as a metered call does, and a refusal is a skip here.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-hosted-switches.feature
 */
import type {
  InstantEvalClassification,
  InstantEvalJudgement,
} from "@langwatch/instant-eval-judge-contract";

import { instantEvalOffRoute } from "../rules/instant-eval-judge-off-route.rules.ts";
import { instantEvalRefusalSkipOf } from "../rules/instant-eval-judge-refusal.rules.ts";
import type { InstantEvalJudgeAdmissionService } from "./instant-eval-judge-admission.service.ts";
import type { InstantEvalJudgeClassifyService } from "./instant-eval-judge-classify.service.ts";

type UnmeteredDeps = Readonly<{
  admission: Pick<InstantEvalJudgeAdmissionService, "placed">;
  classify: Pick<InstantEvalJudgeClassifyService, "classify">;
  /** The route a call that names none is sent on, where the install has one. */
  defaultRoute: InstantEvalClassification["route"];
  /** The route of a search bar sentence, set where it has a gateway key of its own. */
  smartSearchRoute: InstantEvalClassification["route"];
}>;

export class InstantEvalJudgeUnmeteredService {
  private constructor(private readonly deps: UnmeteredDeps) {}

  static create(deps: UnmeteredDeps): InstantEvalJudgeUnmeteredService {
    return new InstantEvalJudgeUnmeteredService(deps);
  }

  async classify(input: InstantEvalClassification): Promise<InstantEvalJudgement> {
    if (input.decisionModel) return this.deps.classify.classify(input);
    const { projectId, organizationId } = input;
    const { defaultRoute, smartSearchRoute } = this.deps;
    const route = input.route ?? (input.isSmartSearch ? smartSearchRoute : undefined);
    const isRouted = (route ?? defaultRoute) !== undefined;
    const placed = await this.deps.admission.placed({ projectId, organizationId, isRouted });
    if (placed.outcome === "refused") return instantEvalRefusalSkipOf(placed);
    if (!placed.isClassifierOnly) {
      return this.deps.classify.classify(route ? { ...input, route } : input);
    }
    const judgement = await this.deps.classify.classify(instantEvalOffRoute(input));
    // Told to a caller that sent the route: it files a routed answer under the route's own key.
    return input.route ? { ...judgement, isRouteDropped: true } : judgement;
  }
}
