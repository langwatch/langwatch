/**
 * A search-bar sentence classified before trace routes it: the release read,
 * the project's known signals, then one classification. Every read fails soft,
 * so the browser always gets an answer to route with (T2 D3, 2026-10-08).
 * @see specs/traces-v2/instant-eval-search.feature
 */

import type { Actor } from "@langwatch/authorization";
import type {
  ExplorerSearchClassification,
  ExplorerSearchClassificationInput,
} from "@langwatch/instant-eval-contract";
import { createLogger } from "@langwatch/observability";
import {
  splitBareWords,
  type FacetValuesResult,
  type KnownProjectSignals,
  type TraceApi,
} from "@langwatch/trace-contract";

import {
  buildRouteContext,
  buildRouteQuestion,
  KNOWN_SIGNALS_LIMIT,
  routeAnswerOf,
} from "../rules/instant-eval-search-route.rules.ts";
import type { InstantEvalClassifyService } from "./instant-eval-classify.service.ts";
import type { InstantEvalTraceProofService } from "./instant-eval-trace-proof.service.ts";

const logger = createLogger("langwatch:instant-eval:classify-search");

/** What the classification reads beyond the judge. */
interface InstantEvalClassifySearchPeers {
  /** Whether Instant Evals are released for the project (the flag alone). */
  isReleased(input: { projectId: string }): Promise<boolean>;
  /**
   * Whether the organization used its free allowance and has nothing to charge a run to. Then
   * the classifier is still asked whether the sentence is an Instant Eval, so the search bar can
   * say why it searched the words instead of judging them.
   */
  isPaymentRequired(input: { projectId: string }): Promise<boolean>;
  /** The trace facets the known evaluator and event names are read from. */
  traces: Pick<TraceApi, "readFacetValues">;
  /** The asker's traces:view proof the facet reads carry (ruling TRACE-PROOF-EVAL-PERM). */
  proofs: Pick<InstantEvalTraceProofService, "mint">;
}

export class InstantEvalClassifySearchService {
  private constructor(
    private readonly classifications: Pick<InstantEvalClassifyService, "classify">,
    private readonly peers: InstantEvalClassifySearchPeers,
  ) {}

  static create({
    classifications,
    peers,
  }: {
    classifications: Pick<InstantEvalClassifyService, "classify">;
    peers: InstantEvalClassifySearchPeers;
  }): InstantEvalClassifySearchService {
    return new InstantEvalClassifySearchService(classifications, peers);
  }

  async classifySearch(
    input: ExplorerSearchClassificationInput & { actor: Actor },
  ): Promise<ExplorerSearchClassification> {
    const { sentence, explicitQuery } = splitBareWords(input.text);
    const isReleased = await this.#isReleased(input);
    const isPaymentRequired = isReleased && (await this.#isPaymentRequired(input));
    // Released but unpaid: recognised as an Instant Eval, yet routed as its fallback search.
    const isInstantEvalAvailable = isReleased && !isPaymentRequired;
    if (!sentence) return { classified: null, isInstantEvalAvailable };
    const known = await this.#knownSignals(input);
    const question = buildRouteQuestion({
      isLangyAvailable: input.isLangyAvailable ?? true,
      isInstantEvalAvailable: isReleased,
    });
    try {
      const judgement = await this.classifications.classify({
        projectId: input.projectId,
        text: buildRouteContext({
          sentence,
          explicitQuery,
          activeQuery: input.activeQuery ?? "",
          ...(input.lensId === void 0 ? {} : { lensId: input.lensId }),
          timeRange: input.timeRange,
          known,
        }),
        questions: [question],
      });
      const answer = routeAnswerOf({ judgement, question });
      const classified = answer.kind === "routed" ? answer.route : null;
      if (classified === null) {
        logger.info(
          { projectId: input.projectId, skippedReason: judgement.skippedReason },
          "Classifier did not route the search",
        );
      }
      return { classified, isInstantEvalAvailable };
    } catch (error) {
      logger.warn(
        { projectId: input.projectId, err: error },
        "Classifier failed to route the search",
      );
      return { classified: null, isInstantEvalAvailable };
    }
  }

  /** The flag read, failing closed: an unreadable flag offers no judgement. */
  async #isReleased({ projectId }: { projectId: string }): Promise<boolean> {
    try {
      return await this.peers.isReleased({ projectId });
    } catch (error) {
      logger.warn({ projectId, err: error }, "Instant Evals release could not be read");
      return false;
    }
  }

  /**
   * The payer read, never a refusal of its own: unreadable, the sentence routes to the judgement,
   * whose run gate reads the payer again and says what is missing.
   */
  async #isPaymentRequired({ projectId }: { projectId: string }): Promise<boolean> {
    try {
      return await this.peers.isPaymentRequired({ projectId });
    } catch (error) {
      logger.warn({ projectId, err: error }, "Instant Evals payer could not be read");
      return false;
    }
  }

  /** Evaluator and event names in the window; a facet that fails lists none. */
  async #knownSignals({
    projectId,
    timeRange,
    actor,
  }: ExplorerSearchClassificationInput & { actor: Actor }): Promise<KnownProjectSignals> {
    // A refused proof settles both reads as failed, so the sentence still classifies.
    const proof = this.peers.proofs.mint({ projectId, actor, route: "instantEval.classifySearch" });
    const [evaluators, events] = await Promise.allSettled(
      ["evaluator", "event"].map(async (facetKey) =>
        this.peers.traces.readFacetValues({
          authorization: await proof,
          timeRange,
          facetKey,
          limit: KNOWN_SIGNALS_LIMIT,
          offset: 0,
        }),
      ),
    );
    const names = (settled?: PromiseSettledResult<FacetValuesResult>): string[] =>
      settled?.status === "fulfilled" ? settled.value.values.map((entry) => entry.value) : [];
    return { evaluators: names(evaluators), events: names(events) };
  }
}
