import type { Authorization, PrincipalRef } from "@langwatch/authorization";
import { moduleApi } from "@langwatch/module";
import type { TraceSessionGroupsInput, TracesSessionsPage } from "@langwatch/trace-contract";

import type { ContributeSpanFactsCommandData } from "./coding-agent-processing.events.ts";
import type {
  CodingAgentTracePullRequestInput,
  CodingAgentTracePullRequestLink,
} from "./coding-agent-trace-pull-request.ts";
import type { CodingAgentTranscript } from "./coding-agent-transcript.ts";
import type {
  CodingAgentSessionLastTurn,
  CodingAgentSessionLookupInput,
  CodingAgentGithubConnection,
  CodingAgentPersonalPullRequestUsage,
  CodingAgentPullRequestDetail,
  CodingAgentPullRequestUsage,
  CodingAgentRecentSessionsInput,
  CodingAgentSession,
  CodingAgentSessionCursor,
  CodingAgentSessionEvent,
  CodingAgentSessionEventsInput,
  CodingAgentSessionListRow,
  CodingAgentSessionsListInput,
  CodingAgentUsageTotals,
  CodingAgentUsageTotalsInput,
  CodingAgentSessionEventsPage,
  CodingAgentSessionEventsPageInput,
} from "./coding-agent.ts";

export type CodingAgentCallerScope =
  | {
      readonly kind: "user";
      readonly userId: string;
      /** The project's own key reads for its owner; privacy rules then know no reader. */
      readonly viaProjectKey?: boolean;
    }
  | { readonly kind: "apiKey"; readonly apiKeyId: string; readonly userId: string | null };

/** Who a viewer-scoped read is answered for. */
export type CodingAgentViewer = { readonly id: string };

/**
 * One read of a pull request's usage rollup, as it is written down. Never the
 * contributors themselves: how many projects fed it says how wide the read
 * reached without copying the names into a second store that outlives it.
 */
export type CodingAgentPullRequestUsageRead = Readonly<{
  /** Who read it, as the door that answered resolved them. */
  readerUserId: string;
  organizationId: string;
  repositoryHost: string;
  repositoryFullName: string;
  prNumber: number;
  contributingProjectCount: number;
}>;

/**
 * What the install-wide usage report counts here (ADR-156, section 10): the
 * sessions started, since `since` where one is given, and when the first
 * session started. A session folded twice counts once. Epoch milliseconds.
 */
export interface CodingAgentUsageCount {
  readonly sessions: number;
  readonly firstSessionAt?: number;
  /** The newest session's start, lifetime, whatever `since` says. */
  readonly lastSessionAt?: number;
}

/**
 * One project's coding agent sessions started on one UTC day by one agent, for staff
 * investigation reads (ADR-202): counts only. `day` is the day's start, epoch milliseconds.
 */
export interface CodingAgentDailySessionCount {
  readonly projectId: string;
  readonly day: number;
  readonly agent: string;
  readonly sessions: number;
  readonly users: number;
}

export interface CodingAgentApi {
  findBySessionId(input: CodingAgentSessionLookupInput): Promise<CodingAgentSession | null>;
  /** The session one trace belongs to, its name blanked unless the viewer may read content. */
  findSessionForTraceForViewer(
    input: { projectId: string; traceId: string; authorization: Authorization },
    by: CodingAgentViewer,
  ): Promise<CodingAgentSession | null>;
  /** One session's newest stored trace; refused where a rule hides session ids from the viewer. */
  findLastTurnForViewer(
    input: { projectId: string; sessionId: string; authorization: Authorization },
    by: CodingAgentViewer,
  ): Promise<CodingAgentSessionLastTurn | null>;
  readTranscriptForViewer(input: {
    projectId: string;
    traceId: string;
    occurredAtMs?: number | undefined;
    viewerUserId: string;
    authorization?: Authorization;
  }): Promise<CodingAgentTranscript>;
  linkTraceSessionsToPullRequests(
    input: CodingAgentTracePullRequestInput,
  ): Promise<CodingAgentTracePullRequestLink[]>;
  getSessionEvents(input: CodingAgentSessionEventsInput): Promise<{
    events: CodingAgentSessionEvent[];
    nextCursor: CodingAgentSessionCursor | null;
  }>;
  /** A session's events page as the credential may read it, its opaque cursor decoded. */
  readSessionEventsPage(
    input: CodingAgentSessionEventsPageInput & {
      principal: PrincipalRef | null;
      authorization: Authorization;
    },
  ): Promise<CodingAgentSessionEventsPage>;
  getUsageTotals(input: CodingAgentUsageTotalsInput): Promise<CodingAgentUsageTotals>;
  /** The project's recent sessions, without the values restricted from this viewer. */
  listRecentForViewer(
    input: CodingAgentRecentSessionsInput & { authorization: Authorization },
    by: CodingAgentViewer,
  ): Promise<CodingAgentSession[]>;
  /**
   * The Sessions screen's rows, cut to what this viewer may see (title under
   * content visibility, cost under `cost:view`), read through the route's
   * proof so an aggregate's page spans its members (ADR-177).
   */
  listForProject(
    input: CodingAgentSessionsListInput & { authorization: Authorization },
    by: CodingAgentViewer,
  ): Promise<CodingAgentSessionListRow[]>;
  /** Queues one span's bounded session facts onto coding_agent_processing (ADR-056/069). */
  contributeSpanFacts(data: ContributeSpanFactsCommandData): Promise<void>;
  /** The Sessions lens (main's `traces.sessions`): trace's page for the viewer, enriched here. */
  readSessionGroupsForViewer(
    input: TraceSessionGroupsInput & { viewerUserId: string; authorization: Authorization },
  ): Promise<TracesSessionsPage>;
  /** Records who read an answer that names people. */
  recordPullRequestUsageRead(read: CodingAgentPullRequestUsageRead): Promise<void>;
  githubWebBase(): string;
  findOrganizationForProject(projectId: string): Promise<string | undefined>;
  getPullRequestUsage(
    pullRequest: {
      projectId: string;
      repositoryHost: string;
      repositoryFullName: string;
      prNumber: number;
    },
    by: CodingAgentCallerScope,
  ): Promise<{ usage: CodingAgentPullRequestUsage; organizationId: string }>;
  getOrganizationPullRequestUsage(
    pullRequest: {
      organizationId: string;
      repositoryHost: string;
      repositoryFullName: string;
      prNumber: number;
    },
    by: CodingAgentCallerScope,
  ): Promise<CodingAgentPullRequestUsage>;
  getPullRequestDetail(
    pullRequest: {
      projectId: string;
      repositoryHost: string;
      repositoryFullName: string;
      prNumber: number;
    },
    by: { readonly id: string; readonly impersonatorId?: string },
  ): Promise<CodingAgentPullRequestDetail>;
  getPersonalProjectPullRequestUsage(
    input: { projectId: string },
    by: { readonly id: string; readonly impersonatorId?: string },
  ): Promise<CodingAgentPersonalPullRequestUsage & { connection: CodingAgentGithubConnection }>;
  githubConnection(organizationId: string | undefined): Promise<CodingAgentGithubConnection>;
  /** The usage report's figures (ADR-156, section 10). */
  countUsage(input: {
    projectIds: readonly string[];
    since?: number;
  }): Promise<CodingAgentUsageCount>;
  /**
   * Sessions started in `[since, until)` per project, UTC day and agent; epoch milliseconds.
   * The projects are one organization's, read as one set.
   */
  findDailySessionCounts(input: {
    projectIds: readonly string[];
    since: number;
    until: number;
  }): Promise<CodingAgentDailySessionCount[]>;
}

export const CodingAgentApi = moduleApi<CodingAgentApi>()("coding-agent");
