/**
 * Whether a project's judged queries and runs send the `search` route, by its rollout flags
 * (ADR-190 decisions 13, 14 and 18). A routed flag routes only where the leaf really routes; an
 * organization kept on the hosted classifier never does.
 * @see specs/lwql/eval-functions.feature
 */

import { INSTANT_EVALS_SEARCH_ROUTER_FLAG } from "@langwatch/instant-eval-contract";
import {
  estimateInstantEvalRequestTokens,
  INSTANT_EVALS_HOSTED_CLASSIFIER_ONLY_FLAG,
  INSTANT_EVAL_ROUTING_PROBE_TEXT,
  INSTANT_EVALS_ROUTED_EVERY_CALL_FLAG,
  INSTANT_EVALS_ROUTED_FLAG,
  type InstantEvalJudgeApi,
  type InstantEvalQuestion,
  type InstantEvalSearchCeilingRates,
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

type RoutedAsk = { projectId: string; questions: readonly InstantEvalQuestion[] };
type RoutedRequests = {
  projectId: string;
  requests: readonly { text: string; questions: readonly InstantEvalQuestion[] }[];
};
type QueryBounds =
  | Readonly<{ outcome: "unbounded" }>
  | Readonly<{
      outcome: "bounded";
      oneRequestNanoUsd: number;
      rates: InstantEvalSearchCeilingRates | undefined;
      /** What the first models read of every request, where an LLM is asked first. */
      judgedTokens?: number;
    }>;
type FlagScope = { kind: "project"; projectId: string; organizationId: string };

/** The input tokens of a request a decision model reads first, its text once per question. */
function classifierTokensOf({ text, questions }: RoutedRequests["requests"][number]): number {
  return questions.reduce(
    (sum, question) => sum + estimateInstantEvalRequestTokens({ text, questions: [question] }),
    0,
  );
}

export class InstantEvalSearchRoutingService {
  private constructor(private readonly deps: SearchRoutingDeps) {}

  static create(deps: SearchRoutingDeps): InstantEvalSearchRoutingService {
    return new InstantEvalSearchRoutingService(deps);
  }

  /** The queries-only flag, or a routed flag where the leaf says the questions route. */
  async isQueryRouted({ projectId, questions }: RoutedAsk): Promise<boolean> {
    const scope = await this.#scopeOf(projectId);
    if (await this.#isClassifierOnly(scope)) return false;
    if (await this.#isFlagOn({ flag: INSTANT_EVALS_SEARCH_ROUTER_FLAG, scope })) return true;
    const { isRouted } = await this.#routingOf({ projectId, scope, questions });
    return isRouted;
  }

  /**
   * What the dearest of a query's requests can cost at worst and the deployed rates, which its
   * ceiling is made of. Many questions on a short text can cost more than one on a long text.
   * Unbounded where the leaf does not route one of them or cannot be read.
   */
  async getQueryBounds({ projectId, requests }: RoutedRequests): Promise<QueryBounds> {
    try {
      let oneRequestNanoUsd = 0;
      let rates: InstantEvalSearchCeilingRates | undefined;
      let judgedTokens = 0;
      let isAnyAskingAnLlmFirst = false;
      for (const request of requests) {
        // The query already routes, whichever flag allowed its questions.
        const call = await this.deps.judges.routedSearchCall({
          ...request,
          coverage: "every_call",
        });
        if (call.outcome !== "routed") return { outcome: "unbounded" };
        oneRequestNanoUsd = Math.max(oneRequestNanoUsd, call.ceilingNanoUsd);
        rates = call.runCeiling;
        isAnyAskingAnLlmFirst ||= call.judgedTokens !== undefined;
        judgedTokens += call.judgedTokens ?? classifierTokensOf(request);
      }
      return {
        outcome: "bounded",
        oneRequestNanoUsd,
        rates,
        ...(isAnyAskingAnLlmFirst ? { judgedTokens } : {}),
      };
    } catch (error) {
      logger.error({ projectId, error }, "Instant Eval query bounds could not be read");
      return { outcome: "unbounded" };
    }
  }

  /**
   * A run routes where the leaf routes its questions and a routed flag is on or no hosted
   * classifier can answer, except on an own decision model. A failed read of that model keeps the
   * bound where the leaf routes the call anyway, and leaves the run unrouted elsewhere.
   */
  async isRunRouted({ projectId, questions }: RoutedAsk): Promise<boolean> {
    const scope = await this.#scopeOf(projectId);
    if (await this.#isClassifierOnly(scope)) return false;
    const { isRouted, isOnlyAnswer } = await this.#routingOf({ projectId, scope, questions });
    if (!isRouted) return false;
    try {
      return !(await this.deps.ownModels.isOwnDecisionModel({ projectId }));
    } catch (error) {
      logger.error(
        { projectId, error, isRouted: isOnlyAnswer },
        "Instant Eval own decision model could not be read",
      );
      return isOnlyAnswer;
    }
  }

  /** The project within its organization, which flags are read for; none where it is not known. */
  async #scopeOf(projectId: string): Promise<FlagScope | undefined> {
    try {
      const organizationId = await this.deps.projects.findOrganizationId(projectId);
      if (!organizationId) return undefined;
      return { kind: "project", projectId, organizationId };
    } catch (error) {
      logger.error(
        { projectId, error },
        "Instant Eval project organization could not be read; routed flags read as off",
      );
      return undefined;
    }
  }

  async #routingOf({
    projectId,
    scope,
    questions,
  }: RoutedAsk & { scope: FlagScope | undefined }): Promise<{
    isRouted: boolean;
    isOnlyAnswer: boolean;
  }> {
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
      // With no hosted classifier here the call is routed anyway: price and bound it as one.
      const isOnlyAnswer = call.outcome === "routed" && call.isOnlyAnswer === true;
      return { isRouted: isOnlyAnswer || (isFlagged && call.outcome === "routed"), isOnlyAnswer };
    } catch (error) {
      logger.error({ projectId, error }, "Instant Eval routing could not be read; unrouted");
      return { isRouted: false, isOnlyAnswer: false };
    }
  }

  /** Unreadable, it is off here: the leaf reads it again on each call and refuses. */
  #isClassifierOnly(scope: FlagScope | undefined): Promise<boolean> {
    return this.#isFlagOn({ flag: INSTANT_EVALS_HOSTED_CLASSIFIER_ONLY_FLAG, scope });
  }

  /** A flag that cannot be read is off; the leaf is still asked, since it may route anyway. */
  async #isFlagOn({
    flag,
    scope,
  }: {
    flag: Parameters<SearchRoutingDeps["flags"]["isEnabled"]>[0];
    scope: FlagScope | undefined;
  }): Promise<boolean> {
    if (!scope) return false;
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
