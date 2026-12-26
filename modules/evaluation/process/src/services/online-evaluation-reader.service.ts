/**
 * Who reads online evaluations, a signed-in member or the credential of a REST request, and what
 * they may see: the protections the page applies, asked of the key instead of a session.
 * @see modules/evaluation/specs/online-evaluation-results-api.feature
 */
import type { AnalyticsApi, LangWatchQLRunCaller } from "@langwatch/analytics-contract";
import type { PrincipalRef, RestProjectCredentialPrincipal } from "@langwatch/authorization";
import type { OnlineEvaluationReader } from "@langwatch/evaluation-contract";
import type { Protections, TraceApi } from "@langwatch/trace-contract";

type OnlineEvaluationReaderDeps = Readonly<{
  analytics: Pick<
    AnalyticsApi,
    "resolveRunCaller" | "resolveApiKeyRunCaller" | "resolveApiKeyProtections"
  >;
  traces: Pick<TraceApi, "resolveViewerProtections" | "resolveApiKeyProtections">;
}>;

type ReaderInput = Readonly<{ projectId: string; by: OnlineEvaluationReader }>;

export class OnlineEvaluationReaderService {
  static create(deps: OnlineEvaluationReaderDeps): OnlineEvaluationReaderService {
    return new OnlineEvaluationReaderService(deps);
  }

  private constructor(private readonly deps: OnlineEvaluationReaderDeps) {}

  /** What the reader may see of the project's captured content and cost. */
  async protectionsOf({ projectId, by }: ReaderInput): Promise<Protections> {
    const { traces } = this.deps;
    if ("id" in by) return traces.resolveViewerProtections({ projectId, userId: by.id });
    return traces.resolveApiKeyProtections({ projectId, ...principalFieldOf(by.credential) });
  }

  /** The reader as LangWatchQL runs a statement for them. */
  async queryCallerOf({ projectId, by }: ReaderInput): Promise<LangWatchQLRunCaller> {
    const { analytics } = this.deps;
    if ("id" in by) return analytics.resolveRunCaller({ userId: by.id, projectId });
    const [project, protections] = await Promise.all([
      analytics.resolveApiKeyRunCaller({ projectId }),
      analytics.resolveApiKeyProtections({ projectId, credential: by.credential }),
    ]);
    return { project, protections };
  }
}

/** The key itself, or the person of an access token; null for the project's legacy key. */
function principalFieldOf(credential: RestProjectCredentialPrincipal): {
  principal: PrincipalRef | null;
} {
  if (credential.kind === "legacyProjectKey") return { principal: null };
  if (credential.kind === "cliAccessToken") {
    return { principal: { type: "user", id: credential.userId } };
  }
  return { principal: { type: "apiKey", id: credential.apiKeyId } };
}
