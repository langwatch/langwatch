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

/** How long a call waits on its routing reads: past it the call runs unrouted, with time to answer. */
export const INSTANT_ROUTING_READ_WAIT_MS = 2_000;

type LangwatchModelsInstantRoutingCollaborators = Readonly<{
  /** `routedSearchCall` is asked only for Instant with the routed flag on. */
  judge: Pick<InstantEvalJudgeApi, "routedSearchCall">;
  /** The routed Instant flag for the project within its organization; absent reads as off. */
  isInstantRouted?: (input: { organizationId: string; projectId: string }) => Promise<boolean>;
}>;

type InstantCall = Readonly<{
  organizationId: string;
  projectId: string;
  text: string;
  questions: InstantEvalQuestion[];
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
   * whether the call is all yes or no, at most 20 questions, and the table reaches an LLM. A read
   * that fails, or does not answer in time, leaves the call as it was: unrouted.
   */
  async routeOf(call: InstantCall): Promise<{ route?: typeof SEARCH_ROUTE }> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("the routed Instant read did not answer in time")),
        INSTANT_ROUTING_READ_WAIT_MS,
      );
    });
    try {
      return (await Promise.race([this.isRouted(call), late])) ? { route: SEARCH_ROUTE } : {};
    } catch (error) {
      logger.warn({ error, projectId: call.projectId }, "routed Instant read failed");
      return {};
    } finally {
      clearTimeout(timer);
    }
  }

  private async isRouted({
    organizationId,
    projectId,
    text,
    questions,
  }: InstantCall): Promise<boolean> {
    const { isInstantRouted, judge } = this.collaborators;
    if (!(await isInstantRouted?.({ organizationId, projectId }))) return false;
    const routed = await judge.routedSearchCall({ text, questions });
    return routed.outcome === "routed";
  }
}
