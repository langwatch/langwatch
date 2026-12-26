/**
 * Whether one of the LangWatch models door's Instant calls sends the `search` route, behind the
 * routed flags (ADR-190 decisions 14 and 18). Spec: specs/ai-gateway/decisions-endpoint.feature.
 */
import {
  type InstantEvalJudgeApi,
  type InstantEvalQuestion,
  SEARCH_ROUTE,
} from "@langwatch/instant-eval-judge-contract";
import { createLogger } from "@langwatch/observability";

const logger = createLogger("langwatch:gateway:models-door");

/** How long a call waits on its routing reads; past it the call runs unrouted. */
export const INSTANT_ROUTING_READ_WAIT_MS = 2_000;

type LangwatchModelsInstantRoutingCollaborators = Readonly<{
  /** `routedSearchCall` is asked only for Instant with a routed flag on. */
  judge: Pick<InstantEvalJudgeApi, "routedSearchCall">;
  isInstantRouted: LangwatchModelsRoutedFlagRead;
}>;

/** The routed Instant flag, or with `isEveryCall` the every-call one, within the organization. */
export type LangwatchModelsRoutedFlagRead = (input: {
  organizationId: string;
  projectId: string;
  isEveryCall?: true;
}) => Promise<boolean>;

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
   * Instant's calls send the search route behind the routed flags. The judge leaf says whether the
   * call is one the flag that is on covers, and the table reaches an LLM. A read that fails, or
   * does not answer in time, leaves the call as it was: unrouted.
   */
  async routeOf(call: InstantCall): Promise<{ route?: typeof SEARCH_ROUTE }> {
    return (await this.withinWait({ projectId: call.projectId, read: this.isRouted(call) }))
      ? { route: SEARCH_ROUTE }
      : {};
  }

  /** The two flags alone, for a completion whose judge fits the question first; late is off. */
  async flagsOf({
    organizationId,
    projectId,
  }: Pick<InstantCall, "organizationId" | "projectId">): Promise<{
    isInstantRouted: boolean;
    isEveryCallRouted: boolean;
  }> {
    const { isInstantRouted: read } = this.collaborators;
    const scope = { organizationId, projectId };
    const [isInstantRouted, isEveryCallRouted] = await Promise.all([
      this.withinWait({ projectId, read: read(scope) }),
      this.withinWait({ projectId, read: read({ ...scope, isEveryCall: true }) }),
    ]);
    return { isInstantRouted, isEveryCallRouted };
  }

  private async withinWait({
    projectId,
    read,
  }: {
    projectId: string;
    read: Promise<boolean>;
  }): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("the routed Instant read did not answer in time")),
        INSTANT_ROUTING_READ_WAIT_MS,
      );
    });
    try {
      return await Promise.race([read, late]);
    } catch (error) {
      logger.warn({ error, projectId }, "routed Instant read failed");
      return false;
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
    const scope = { organizationId, projectId };
    const [isYesNo, isEveryCall] = await Promise.all([
      isInstantRouted(scope),
      isInstantRouted({ ...scope, isEveryCall: true }),
    ]);
    if (!isYesNo && !isEveryCall) return false;
    const routed = await judge.routedSearchCall({
      text,
      questions,
      ...(isEveryCall ? { coverage: "every_call" } : {}),
    });
    return routed.outcome === "routed";
  }
}
