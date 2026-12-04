import type { Authorization } from "@langwatch/authorization";
import {
  MAX_CODING_AGENT_SESSION_EVENTS_PAGE_SIZE,
  type CodingAgentPersonalPullRequestUsage,
  type CodingAgentPersonalPullRequestUsageInput,
  type CodingAgentPullRequestDetail,
  type CodingAgentPullRequestMappingBackfillInput,
  type CodingAgentPullRequestUsage,
  type CodingAgentPullRequestUsageInput,
  type CodingAgentRecentSessionsInput,
  type CodingAgentSession,
  type CodingAgentSessionLastTurn,
  type CodingAgentSessionCursor,
  type CodingAgentSessionEvent,
  type CodingAgentSessionEventsInput,
  type CodingAgentSessionListRow,
  type CodingAgentSessionLookupInput,
  type CodingAgentSessionsListInput,
  type CodingAgentTraceSessionLookupInput,
  type CodingAgentTracePullRequestInput,
  type CodingAgentTracePullRequestLink,
  type CodingAgentUsageCount,
  type CodingAgentDailySessionCount,
  type CodingAgentUsageTotals,
  type CodingAgentUsageTotalsInput,
} from "@langwatch/coding-agent-contract";
import type { GithubApi } from "@langwatch/github-contract";
import type { ProjectApi } from "@langwatch/project-contract";

import { CodingAgentPersonalPullRequestValuesService } from "../features/pull-requests/services/coding-agent-personal-pull-request-values.service.ts";
import { CodingAgentPullRequestAssignmentService } from "../features/pull-requests/services/coding-agent-pull-request-assignment.service.ts";
import { CodingAgentPullRequestMappingBackfillService } from "../features/pull-requests/services/coding-agent-pull-request-mapping-backfill.service.ts";
import { CodingAgentPullRequestReadService } from "../features/pull-requests/services/coding-agent-pull-request-read.service.ts";
import { CodingAgentPullRequestShareService } from "../features/pull-requests/services/coding-agent-pull-request-share.service.ts";
import { CodingAgentPullRequestUsageService } from "../features/pull-requests/services/coding-agent-pull-request-usage.service.ts";
import { CodingAgentSessionListPullRequestService } from "../features/pull-requests/services/coding-agent-session-list-pull-request.service.ts";
import { CodingAgentTracePullRequestService } from "../features/pull-requests/services/coding-agent-trace-pull-request.service.ts";
import type { CodingAgentSessionEventRepository } from "../repositories/coding-agent-session-event.repository.ts";
import type { CodingAgentSessionRepository } from "../repositories/coding-agent-session.repository.ts";
import type { CodingAgentTraceSessionRepository } from "../repositories/coding-agent-trace-session.repository.ts";
import type { SessionMetricSeriesRepository } from "../repositories/session-metric-series.repository.ts";
import type { CodingAgentClock } from "./coding-agent-clock.service.ts";
import type { CodingAgentBillingPolicy } from "./coding-agent-cost-attribution.service.ts";
import {
  type CodingAgentCumulativeMetrics,
  CodingAgentSessionPeriodUsageService,
} from "./coding-agent-session-period-usage.service.ts";
import {
  CodingAgentSessionReadService,
  type CodingAgentStoredTraces,
} from "./coding-agent-session-read.service.ts";
import type { CodingAgentCostEstimator } from "./model-catalog-cost-estimator.service.ts";

export const MAX_SESSION_EVENTS_PAGE_SIZE = MAX_CODING_AGENT_SESSION_EVENTS_PAGE_SIZE;

/**
 * The session-aggregate capability `CodingAgentModule` composes over: private to this
 * package, narrower than the public `CodingAgentApi` (no viewer-scoped params, no
 * pure derivations `CodingAgentModule` answers itself).
 */
export interface CodingAgentSessionService {
  getSessionEvents(input: CodingAgentSessionEventsInput): Promise<{
    events: CodingAgentSessionEvent[];
    nextCursor: CodingAgentSessionCursor | null;
  }>;
  findBySessionId(input: CodingAgentSessionLookupInput): Promise<CodingAgentSession | null>;
  findSessionForTrace(
    input: CodingAgentTraceSessionLookupInput,
  ): Promise<CodingAgentSession | null>;
  findLastTurnOfSession(input: {
    projectId: string;
    sessionId: string;
  }): Promise<CodingAgentSessionLastTurn | null>;
  listRecent(input: CodingAgentRecentSessionsInput): Promise<CodingAgentSession[]>;
  backfillPullRequestMappings(input: CodingAgentPullRequestMappingBackfillInput): Promise<void>;
  getUsageTotals(input: CodingAgentUsageTotalsInput): Promise<CodingAgentUsageTotals>;
  listForProject(
    input: CodingAgentSessionsListInput & { authorization: Authorization },
  ): Promise<CodingAgentSessionListRow[]>;
  linkTraceSessionsToPullRequests(
    input: CodingAgentTracePullRequestInput,
  ): Promise<CodingAgentTracePullRequestLink[]>;
  getPullRequestUsage(
    input: CodingAgentPullRequestUsageInput,
  ): Promise<CodingAgentPullRequestUsage>;
  getPullRequestDetail(
    input: CodingAgentPullRequestUsageInput,
  ): Promise<CodingAgentPullRequestDetail>;
  getForPersonalProject(
    input: CodingAgentPersonalPullRequestUsageInput,
  ): Promise<CodingAgentPersonalPullRequestUsage>;
  countUsage(input: {
    projectIds: readonly string[];
    since?: number;
  }): Promise<CodingAgentUsageCount>;
  findDailySessionCounts(input: {
    projectIds: readonly string[];
    since: number;
    until: number;
  }): Promise<CodingAgentDailySessionCount[]>;
}

/** The one public Coding Agent contract, composed from private role-specific collaborators. */
export class CodingAgentFeatureService implements CodingAgentSessionService {
  static create(options: {
    sessions: CodingAgentSessionRepository;
    traceSessions: CodingAgentTraceSessionRepository;
    metricSeries: SessionMetricSeriesRepository;
    cumulativeMetrics: CodingAgentCumulativeMetrics;
    sessionEvents: CodingAgentSessionEventRepository;
    storedTraces: CodingAgentStoredTraces;
    github: GithubApi;
    projects: ProjectApi;
    billing: CodingAgentBillingPolicy;
    clock: CodingAgentClock;
    modelProviders: CodingAgentCostEstimator;
  }): CodingAgentFeatureService {
    const sessionReads = CodingAgentSessionReadService.create({
      sessions: options.sessions,
      traceSessions: options.traceSessions,
      metricSeries: options.metricSeries,
      periodUsage: CodingAgentSessionPeriodUsageService.create({
        metricSeries: options.metricSeries,
        cumulativeMetrics: options.cumulativeMetrics,
        sessionEvents: options.sessionEvents,
      }),
      sessionEvents: options.sessionEvents,
      storedTraces: options.storedTraces,
      clock: options.clock,
    });
    const assignments = CodingAgentPullRequestAssignmentService.create();
    const shares = CodingAgentPullRequestShareService.create({ assignments });
    const usage = CodingAgentPullRequestUsageService.create({
      modelProviders: options.modelProviders,
    });
    const personalValues = CodingAgentPersonalPullRequestValuesService.create({
      assignments,
      usage,
    });
    const sessionListPullRequests = CodingAgentSessionListPullRequestService.create({
      github: options.github,
      projects: options.projects,
      assignments,
    });
    const tracePullRequests = CodingAgentTracePullRequestService.create({
      github: options.github,
      assignments,
    });
    const pullRequestReads = CodingAgentPullRequestReadService.create({
      sessions: options.sessions,
      sessionEvents: options.sessionEvents,
      sessionReads,
      github: options.github,
      projects: options.projects,
      billing: options.billing,
      clock: options.clock,
      assignments,
      shares,
      usage,
      personalValues,
      sessionListPullRequests,
    });
    const mappingBackfill = CodingAgentPullRequestMappingBackfillService.create({
      sessionReads,
      github: options.github,
      projects: options.projects,
      clock: options.clock,
    });

    return new CodingAgentFeatureService({
      sessionReads,
      pullRequestReads,
      mappingBackfill,
      tracePullRequests,
    });
  }

  private constructor(
    private readonly collaborators: {
      sessionReads: CodingAgentSessionReadService;
      pullRequestReads: CodingAgentPullRequestReadService;
      mappingBackfill: CodingAgentPullRequestMappingBackfillService;
      tracePullRequests: CodingAgentTracePullRequestService;
    },
  ) {}

  getSessionEvents(input: CodingAgentSessionEventsInput): Promise<{
    events: CodingAgentSessionEvent[];
    nextCursor: CodingAgentSessionCursor | null;
  }> {
    return this.collaborators.sessionReads.getSessionEvents(input);
  }

  findBySessionId(input: CodingAgentSessionLookupInput): Promise<CodingAgentSession | null> {
    return this.collaborators.sessionReads.findBySessionId(input);
  }

  findSessionForTrace(
    input: CodingAgentTraceSessionLookupInput,
  ): Promise<CodingAgentSession | null> {
    return this.collaborators.sessionReads.findSessionForTrace(input);
  }

  findLastTurnOfSession(input: {
    projectId: string;
    sessionId: string;
  }): Promise<CodingAgentSessionLastTurn | null> {
    return this.collaborators.sessionReads.findLastTurnOfSession(input);
  }

  listRecent(input: CodingAgentRecentSessionsInput): Promise<CodingAgentSession[]> {
    return this.collaborators.sessionReads.listRecent(input);
  }

  backfillPullRequestMappings(input: CodingAgentPullRequestMappingBackfillInput): Promise<void> {
    return this.collaborators.mappingBackfill.backfill(input);
  }

  getUsageTotals(input: CodingAgentUsageTotalsInput): Promise<CodingAgentUsageTotals> {
    return this.collaborators.sessionReads.getUsageTotals(input);
  }

  countUsage(input: {
    projectIds: readonly string[];
    since?: number;
  }): Promise<CodingAgentUsageCount> {
    return this.collaborators.sessionReads.countUsage(input);
  }

  findDailySessionCounts(input: {
    projectIds: readonly string[];
    since: number;
    until: number;
  }): Promise<CodingAgentDailySessionCount[]> {
    return this.collaborators.sessionReads.findDailySessionCounts(input);
  }

  listForProject(
    input: CodingAgentSessionsListInput & { authorization: Authorization },
  ): Promise<CodingAgentSessionListRow[]> {
    return this.collaborators.pullRequestReads.listForProject(input);
  }

  linkTraceSessionsToPullRequests(
    input: CodingAgentTracePullRequestInput,
  ): Promise<CodingAgentTracePullRequestLink[]> {
    return this.collaborators.tracePullRequests.link(input);
  }

  getPullRequestUsage(
    input: CodingAgentPullRequestUsageInput,
  ): Promise<CodingAgentPullRequestUsage> {
    return this.collaborators.pullRequestReads.getPullRequestUsage(input);
  }

  getPullRequestDetail(
    input: CodingAgentPullRequestUsageInput,
  ): Promise<CodingAgentPullRequestDetail> {
    return this.collaborators.pullRequestReads.getPullRequestDetail(input);
  }

  getForPersonalProject(
    input: CodingAgentPersonalPullRequestUsageInput,
  ): Promise<CodingAgentPersonalPullRequestUsage> {
    return this.collaborators.pullRequestReads.getForPersonalProject(input);
  }
}
