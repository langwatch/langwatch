/**
 * Whether a project's judged queries and runs send the `search` route: its rollout flags, read
 * for the project within its organization (ADR-190 decisions 13 and 14). The routed flag routes
 * only where the leaf says the questions really route.
 * @see specs/lwql/eval-functions.feature
 */

import { INSTANT_EVALS_SEARCH_ROUTER_FLAG } from "@langwatch/instant-eval-contract";
import {
  INSTANT_EVAL_ROUTING_PROBE_TEXT,
  INSTANT_EVALS_ROUTED_FLAG,
  type InstantEvalJudgeApi,
  type InstantEvalQuestion,
} from "@langwatch/instant-eval-judge-contract";
import { createLogger } from "@langwatch/observability";

import type {
  InstantEvalFlagReader,
  InstantEvalProjectReader,
} from "./instant-eval-access.service.ts";

const logger = createLogger("langwatch:instant-eval:search-routing");

type SearchRoutingDeps = {
  flags: InstantEvalFlagReader;
  projects: InstantEvalProjectReader;
  judges: Pick<InstantEvalJudgeApi, "routedSearchCall">;
  ownModels: { isOwnDecisionModel(input: { projectId: string }): Promise<boolean> };
};

export class InstantEvalSearchRoutingService {
  private constructor(private readonly deps: SearchRoutingDeps) {}

  static create(deps: SearchRoutingDeps): InstantEvalSearchRoutingService {
    return new InstantEvalSearchRoutingService(deps);
  }

  /** The queries-only flag, or the routed flag where the leaf says the questions route. */
  async isQueryRouted({
    projectId,
    questions,
  }: {
    projectId: string;
    questions: readonly InstantEvalQuestion[];
  }): Promise<boolean> {
    const scope = await this.#scopeOf(projectId);
    if (!scope) return false;
    if (await this.deps.flags.isEnabled(INSTANT_EVALS_SEARCH_ROUTER_FLAG, scope)) return true;
    return this.#isRoutedFlagOnAndRouting({ scope, questions });
  }

  /**
   * A run routes when the routed flag is on for its project, it is not on an own decision model,
   * and the leaf says its questions route. A read that throws is an unrouted run, never a refused
   * one: the flag only ever adds a bound.
   */
  async isRunRouted({
    projectId,
    questions,
  }: {
    projectId: string;
    questions: readonly InstantEvalQuestion[];
  }): Promise<boolean> {
    try {
      const scope = await this.#scopeOf(projectId);
      if (!scope) return false;
      if (!(await this.#isRoutedFlagOnAndRouting({ scope, questions }))) return false;
      return !(await this.deps.ownModels.isOwnDecisionModel({ projectId }));
    } catch (error) {
      logger.error({ projectId, error }, "Instant Eval run routing could not be read; unrouted");
      return false;
    }
  }

  /** The project within its organization, which flags are read for; none without one. */
  async #scopeOf(projectId: string) {
    const organizationId = await this.deps.projects.findOrganizationId(projectId);
    if (!organizationId) return undefined;
    return { kind: "project", projectId, organizationId } as const;
  }

  async #isRoutedFlagOnAndRouting({
    scope,
    questions,
  }: {
    scope: { kind: "project"; projectId: string; organizationId: string };
    questions: readonly InstantEvalQuestion[];
  }): Promise<boolean> {
    try {
      if (!(await this.deps.flags.isEnabled(INSTANT_EVALS_ROUTED_FLAG, scope))) return false;
      const call = await this.deps.judges.routedSearchCall({
        text: INSTANT_EVAL_ROUTING_PROBE_TEXT,
        questions,
      });
      return call.outcome === "routed";
    } catch (error) {
      logger.error(
        { projectId: scope.projectId, error },
        "Instant Eval routed flag could not be read; unrouted",
      );
      return false;
    }
  }
}
