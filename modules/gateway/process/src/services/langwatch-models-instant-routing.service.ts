/**
 * Whether one of the LangWatch models door's Instant calls sends the `search` route, behind the
 * routed flag (ADR-190 decision 14). Spec: specs/ai-gateway/decisions-endpoint.feature.
 */
import {
  type InstantEvalJudgeApi,
  type InstantEvalQuestion,
  SEARCH_ROUTE,
} from "@langwatch/instant-eval-judge-contract";
import { createLogger } from "@langwatch/observability";

const logger = createLogger("langwatch:gateway:models-door");

type LangwatchModelsInstantRoutingCollaborators = Readonly<{
  /** `routedSearchCall` is asked only for Instant with the routed flag on. */
  judge: Pick<InstantEvalJudgeApi, "routedSearchCall">;
  /** The routed Instant flag for the project within its organization; absent reads as off. */
  isInstantRouted?: (input: { organizationId: string; projectId: string }) => Promise<boolean>;
}>;

export class LangwatchModelsInstantRoutingService {
  static create(
    collaborators: LangwatchModelsInstantRoutingCollaborators,
  ): LangwatchModelsInstantRoutingService {
    return new LangwatchModelsInstantRoutingService(collaborators);
  }

  private constructor(private readonly collaborators: LangwatchModelsInstantRoutingCollaborators) {}

  /**
   * Instant's yes or no calls send the search route behind the routed flag. The judge leaf says
   * whether the call is all yes or no, at most 20 questions, and the table reaches an LLM. A flag
   * or leaf read that fails leaves the call as it was: unrouted.
   */
  async routeOf({
    organizationId,
    projectId,
    text,
    questions,
  }: {
    organizationId: string;
    projectId: string;
    text: string;
    questions: InstantEvalQuestion[];
  }): Promise<{ route?: typeof SEARCH_ROUTE }> {
    const { isInstantRouted, judge } = this.collaborators;
    if (!isInstantRouted) return {};
    try {
      if (!(await isInstantRouted({ organizationId, projectId }))) return {};
      const routed = await judge.routedSearchCall({ text, questions });
      return routed.outcome === "routed" ? { route: SEARCH_ROUTE } : {};
    } catch (error) {
      logger.warn({ error, projectId }, "routed Instant read failed");
      return {};
    }
  }
}
