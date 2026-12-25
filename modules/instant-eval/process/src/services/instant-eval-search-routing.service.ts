/**
 * Whether a project's judged queries and runs send the `search` route: its rollout flags, read
 * for the project within its organization (ADR-190 decisions 13, 14 and 18). A routed flag routes
 * only where the leaf says the questions really route; with no hosted classifier none is needed.
 * @see specs/lwql/eval-functions.feature
 */

import { INSTANT_EVALS_SEARCH_ROUTER_FLAG } from "@langwatch/instant-eval-contract";
import {
  INSTANT_EVAL_ROUTING_PROBE_TEXT,
  INSTANT_EVALS_ROUTED_EVERY_CALL_FLAG,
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

  /** The queries-only flag, or a routed flag where the leaf says the questions route. */
  async isQueryRouted({
    projectId,
    questions,
  }: {
    projectId: string;
    questions: readonly InstantEvalQuestion[];
  }): Promise<boolean> {
    const scope = await this.#scopeOf(projectId);
    if (!scope) return false;
    if (await this.#isFlagOn({ flag: INSTANT_EVALS_SEARCH_ROUTER_FLAG, scope })) return true;
    return this.#isRoutedFlagOnAndRouting({ scope, questions });
  }

  /**
   * A run routes when a routed flag is on for its project, it is not on an own decision model,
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
      const isEveryCall = await this.#isFlagOn({
        flag: INSTANT_EVALS_ROUTED_EVERY_CALL_FLAG,
        scope,
      });
      const isFlagged =
        isEveryCall || (await this.#isFlagOn({ flag: INSTANT_EVALS_ROUTED_FLAG, scope }));
      const call = await this.deps.judges.routedSearchCall({
        text: INSTANT_EVAL_ROUTING_PROBE_TEXT,
        questions,
        ...(isEveryCall ? { coverage: "every_call" } : {}),
      });
      if (call.outcome !== "routed") return false;
      // With no hosted classifier here the call is routed anyway: price and bound it as one.
      return isFlagged || call.isOnlyAnswer === true;
    } catch (error) {
      logger.error(
        { projectId: scope.projectId, error },
        "Instant Eval routing could not be read; unrouted",
      );
      return false;
    }
  }

  /** A flag that cannot be read is off; the leaf is still asked, since it may route anyway. */
  async #isFlagOn({
    flag,
    scope,
  }: {
    flag: Parameters<SearchRoutingDeps["flags"]["isEnabled"]>[0];
    scope: { kind: "project"; projectId: string; organizationId: string };
  }): Promise<boolean> {
    try {
      return await this.deps.flags.isEnabled(flag, scope);
    } catch (error) {
      logger.error(
        { projectId: scope.projectId, flag, error },
        "Instant Eval routed flag could not be read; read as off",
      );
      return false;
    }
  }
}
