import type {
  CodingAgentSession,
  CodingAgentSessionBranchRecord,
} from "@langwatch/coding-agent-contract";
import type { GithubApi, GithubPullRequest } from "@langwatch/github-contract";
/**
 * @vitest-environment node
 * @unit
 * @see specs/coding-agent/pull-request-linkage.feature
 */
import { describe, expect, it, vi, type Mock } from "vitest";

import {
  TestClock,
  TestEvents,
  TestGithubService,
  TestMetricSeries,
  createTestProjects,
  TestSessions,
  cumulativeMetricsFixture,
  storedTracesFixture,
  TestTraceSessions,
  branchSession,
  pullRequest,
  session,
} from "../../../../__tests__/fixtures/coding-agent.fixture.ts";
import type { SessionModelTotalsRow } from "../../../../repositories/coding-agent-session-event.repository.ts";
import type { CodingAgentBillingPolicy } from "../../../../services/coding-agent-cost-attribution.service.ts";
import { CodingAgentFeatureService } from "../../../../services/coding-agent.service.ts";
import { ModelCatalogCostEstimatorService } from "../../../../services/model-catalog-cost-estimator.service.ts";

const HOUR = 60 * 60 * 1000;
const NOW = Date.UTC(2026, 5, 1);

function pullRequestRow(over: Partial<GithubPullRequest> = {}): GithubPullRequest {
  return pullRequest({
    organizationId: "org-1",
    repositoryFullName: "acme/widgets",
    headBranch: "feat/linkage",
    prNumber: 7,
    title: "Link sessions to pull requests",
    prCreatedAt: new Date(NOW - 10 * HOUR),
    prUpdatedAt: new Date(NOW - 10 * HOUR),
    mappedAt: new Date(NOW - 10 * HOUR),
    lastCheckedAt: new Date(NOW),
    ...over,
  });
}

function sessionRow(
  over: Partial<CodingAgentSessionBranchRecord> = {},
): CodingAgentSessionBranchRecord {
  return branchSession({
    sessionId: "session-a",
    tenantId: "project-1",
    startedAtMs: NOW - 5 * HOUR,
    lastEventOccurredAtMs: 0,
    inputTokens: 100,
    outputTokens: 50,
    cacheReadTokens: 20,
    cacheCreationTokens: 10,
    costUsd: 1.5,
    agent: "claude_code",
    models: ["claude-fable-5"],
    userId: "user-abc",
    gitBranch: "feat/linkage",
    gitBranches: [],
    title: "Fix the flaky fold test",
    ...over,
  });
}

/** One row of the personal page's own session read, as ClickHouse returns it. */
function personalSessionRow(over: Partial<CodingAgentSession> = {}): CodingAgentSession {
  return session({
    tenantId: "project-1",
    sessionId: "session-a",
    startedAtMs: NOW - 5 * HOUR,
    lastEventOccurredAt: 0,
    agent: "claude_code",
    repositoryHost: "github.com",
    repositoryOwner: "acme",
    repositoryName: "widgets",
    gitBranch: "feat/linkage",
    gitBranches: [],
    inputTokens: 100,
    outputTokens: 50,
    cacheReadTokens: 20,
    cacheCreationTokens: 10,
    costUsd: 1.5,
    models: ["claude-opus-5"],
    ...over,
  });
}

/** One (session, model) total, as the per-call fact table returns it. */
function modelTotalsRow(over: Partial<SessionModelTotalsRow> = {}): SessionModelTotalsRow {
  return {
    tenantId: "project-1",
    sessionId: "session-a",
    model: "claude-fable-5",
    repositoryHost: "",
    repositoryOwner: "",
    repositoryName: "",
    branch: "",
    inputTokens: 100,
    outputTokens: 50,
    cacheReadTokens: 20,
    cacheCreationTokens: 10,
    costUsd: 1.5,
    aiUnits: 0,
    ...over,
  };
}

/** The same row stamped on the mapping's own repository. */
function stampedTotalsRow(over: Partial<SessionModelTotalsRow> = {}): SessionModelTotalsRow {
  return modelTotalsRow({
    repositoryHost: "github.com",
    repositoryOwner: "acme",
    repositoryName: "widgets",
    branch: "feat/linkage",
    ...over,
  });
}

/** Nothing is bundled unless a case says so. */
const allBilled = async () => false;

/**
 * The mapping lookup answering only for the spelling it was asked about, so a key the
 * service failed to fold produces a visibly empty result rather than being quietly
 * forgiven.
 */
function findAllByBranchesLike(rows: GithubPullRequest[]) {
  return vi.fn(
    async ({
      repositoryHost,
      repositoryFullName,
      headBranches,
    }: {
      repositoryHost: string;
      repositoryFullName: string;
      headBranches: readonly string[];
    }) =>
      rows.filter(
        (row) =>
          row.repositoryHost === repositoryHost &&
          row.repositoryFullName === repositoryFullName.toLowerCase() &&
          headBranches.includes(row.headBranch),
      ),
  );
}

class FunctionBillingPolicy implements CodingAgentBillingPolicy {
  constructor(
    private readonly isNonBillable: (input: { sourceType: string }) => Promise<boolean>,
  ) {}

  isSourceNonBillable(input: { sourceType: string }): Promise<boolean> {
    return this.isNonBillable(input);
  }
}

function serviceWith({
  pullRequests,
  sessions,
  modelTotals = [],
  stampedSessions = [],
  sessionsById = [],
  isSourceNonBillable = allBilled,
}: {
  pullRequests: GithubPullRequest[];
  sessions: CodingAgentSessionBranchRecord[];
  modelTotals?: SessionModelTotalsRow[];
  /** What the stamped-branch discovery read answers. */
  stampedSessions?: { tenantId: string; sessionId: string }[];
  /** What the by-id session read answers for the stamp-only discoveries. */
  sessionsById?: CodingAgentSessionBranchRecord[];
  isSourceNonBillable?: (params: {
    organizationId: string;
    sourceType: string;
  }) => Promise<boolean>;
}) {
  const sessionRepository = new TestSessions();
  sessionRepository.branchRows = sessions;
  sessionRepository.bySessionIdRows = sessionsById;
  const findByRepositoryBranch = vi.spyOn(sessionRepository, "findByRepositoryBranch");
  const findBySessionIds = vi.spyOn(sessionRepository, "findBySessionIds");
  const events = new TestEvents();
  events.modelTotals = modelTotals;
  events.stampedSessions = stampedSessions;
  const sumTokensByModelPerSession = vi.spyOn(events, "sumTokensByModelPerSession");
  const findSessionsByStampedBranch = vi.spyOn(events, "findSessionsByStampedBranch");
  const github = new TestGithubService();
  github.pullRequests = pullRequests;
  const billing = new FunctionBillingPolicy(async ({ sourceType }) =>
    isSourceNonBillable({ organizationId: "org-1", sourceType }),
  );
  const service = CodingAgentFeatureService.create({
    sessions: sessionRepository,
    traceSessions: new TestTraceSessions(),
    cumulativeMetrics: cumulativeMetricsFixture(),
    storedTraces: storedTracesFixture(),
    metricSeries: new TestMetricSeries(),
    sessionEvents: events,
    github,
    projects: createTestProjects(),
    billing,
    clock: new TestClock(NOW),
    modelProviders: ModelCatalogCostEstimatorService.create(),
  });
  return {
    service,
    findByRepositoryBranch,
    findBySessionIds,
    sumTokensByModelPerSession,
    findSessionsByStampedBranch,
  };
}

/** A personal workspace: named by the person who owns it, never linked. */
const PERSONAL_PROJECT = {
  slug: "riley-personal",
  contributorLabel: "Riley Chase",
  isLinkable: false,
};

/** A shared project: named by itself, and its name opens its traces. */
const SHARED_PROJECT = {
  slug: "gateway",
  contributorLabel: "Gateway",
  isLinkable: true,
};

const QUERY = {
  organizationId: "org-1",
  repositoryHost: "github.com",
  repositoryFullName: "acme/widgets",
  prNumber: 7,
  permittedProjectIds: ["project-1"],
  costProjectIds: ["project-1"],
  projects: { "project-1": PERSONAL_PROJECT },
};

const PERSONAL_QUERY = {
  projectId: "project-1",
  permittedProjectIds: ["project-1"],
  costProjectIds: ["project-1"],
  projects: { "project-1": PERSONAL_PROJECT },
};

/** Both projects readable: the caller's own workspace and a shared project. */
const BOTH_PROJECTS = {
  permittedProjectIds: ["project-1", "project-2"],
  costProjectIds: ["project-1", "project-2"],
  projects: { "project-1": PERSONAL_PROJECT, "project-2": SHARED_PROJECT },
};

/**
 * The personal page's two reads wired separately: `personalSessions` is what
 * DISCOVERS the pull requests, `sessions` is the organization-wide read that
 * PRICES them. Keeping them distinct is the whole point of the split.
 */
function personalServiceWith({
  pullRequests,
  personalSessions,
  organizationSessions = [],
  modelTotals = [],
  isSourceNonBillable = allBilled,
  findAllByBranches = vi.fn<GithubApi["findAllByBranches"]>().mockResolvedValue(pullRequests),
}: {
  pullRequests: GithubPullRequest[];
  personalSessions: CodingAgentSession[];
  organizationSessions?: CodingAgentSessionBranchRecord[];
  modelTotals?: SessionModelTotalsRow[];
  isSourceNonBillable?: (params: {
    organizationId: string;
    sourceType: string;
  }) => Promise<boolean>;
  // Typed from the contract, not `ReturnType<typeof vi.fn>`: the assertions
  // below name the exact lookup input, and an untyped mock would accept any
  // call shape at all.
  findAllByBranches?: Mock<GithubApi["findAllByBranches"]>;
}) {
  const sessionRepository = new TestSessions();
  sessionRepository.recentRowsByTenant.set("project-1", personalSessions);
  sessionRepository.branchRows = organizationSessions;
  const findByRepositoryBranch = vi.spyOn(sessionRepository, "findByRepositoryBranch");
  const events = new TestEvents();
  events.modelTotals = modelTotals;
  const github = new TestGithubService();
  github.pullRequests = pullRequests;
  const branchLookup = findAllByBranches;
  github.findAllByBranches = branchLookup;
  const service = CodingAgentFeatureService.create({
    sessions: sessionRepository,
    traceSessions: new TestTraceSessions(),
    cumulativeMetrics: cumulativeMetricsFixture(),
    storedTraces: storedTracesFixture(),
    metricSeries: new TestMetricSeries(),
    sessionEvents: events,
    github,
    projects: createTestProjects(),
    billing: new FunctionBillingPolicy(async ({ sourceType }) =>
      isSourceNonBillable({ organizationId: "org-1", sourceType }),
    ),
    clock: new TestClock(NOW),
    modelProviders: ModelCatalogCostEstimatorService.create(),
  });
  return { service, findByRepositoryBranch, findAllByBranches };
}

describe("PullRequestUsageService", () => {
  describe("given a pull request with sessions that have titles and transcripts", () => {
    /** @scenario "The usage response never carries content" */
    it("carries numbers, names and branch names only", async () => {
      const { service } = serviceWith({
        pullRequests: [pullRequestRow()],
        sessions: [sessionRow()],
      });

      const usage = await service.getPullRequestUsage(QUERY);

      // The response's own key set, pinned. A field added here without being
      // added to this list is a field nobody decided to disclose.
      expect(Object.keys(usage).toSorted()).toEqual([
        "modelBreakdown",
        "pullRequest",
        "rows",
        "totals",
      ]);
      expect(Object.keys(usage.pullRequest).toSorted()).toEqual([
        "authorLogin",
        "headBranch",
        "htmlUrl",
        "isDraft",
        "prClosedAtMs",
        "prCreatedAtMs",
        "prMergedAtMs",
        "prNumber",
        "repositoryFullName",
        "repositoryHost",
        "state",
      ]);
      expect(Object.keys(usage.rows[0]!).toSorted()).toEqual([
        "agent",
        "billedCostUsd",
        "cacheCreationTokens",
        "cacheReadTokens",
        "contributorIsProject",
        "contributorLabel",
        "costUsd",
        "inputTokens",
        "models",
        "nonBilledCostUsd",
        "outputTokens",
        "projectId",
        "projectSlug",
        "sessionsCount",
        "totalTokens",
      ]);
      expect(Object.keys(usage.totals).toSorted()).toEqual([
        "billedCostUsd",
        "cacheCreationTokens",
        "cacheReadTokens",
        "costUsd",
        "inputTokens",
        "nonBilledCostUsd",
        "outputTokens",
        "sessionsCount",
        "totalTokens",
      ]);
      // Not even the pull request's own GitHub title rides along, and no
      // session id leaks a handle onto the transcript.
      expect(JSON.stringify(usage)).not.toContain("Link sessions to pull");
      expect(JSON.stringify(usage)).not.toContain("session-a");
    });
  });

  // One person's agent can report a different id about itself from one session
  // to the next, and that id names nobody either way, so keying rows on it
  // showed one contributor twice with their work divided between the rows.
  describe("given one project whose sessions report two agent identities", () => {
    /** @scenario "One contributor and agent make one row, whatever the agent calls its user" */
    it("makes one row per project and agent, never one per reported identity", async () => {
      const { service } = serviceWith({
        pullRequests: [pullRequestRow()],
        sessions: [
          sessionRow({ sessionId: "s1", userId: "user-abc" }),
          sessionRow({ sessionId: "s2", userId: "user-abc" }),
          sessionRow({
            sessionId: "s3",
            userId: "user-xyz",
            models: ["gpt-5-mini"],
          }),
          sessionRow({ sessionId: "s4", userId: "user-xyz", agent: "codex" }),
        ],
      });

      const usage = await service.getPullRequestUsage(QUERY);

      expect(usage.rows.map((row) => [row.contributorLabel, row.agent])).toEqual([
        ["Riley Chase", "claude_code"],
        ["Riley Chase", "codex"],
      ]);
      expect(usage.rows.find((row) => row.agent === "claude_code")?.sessionsCount).toBe(3);
      expect(JSON.stringify(usage)).not.toContain("user-abc");
      expect(usage.totals.sessionsCount).toBe(4);
      expect(usage.totals.totalTokens).toBe(4 * 180);
      expect(usage.totals.costUsd).toBeCloseTo(6);
    });
  });

  describe("given a pull request worked on in a personal workspace and a shared project", () => {
    /** @scenario "A personal workspace is named by the person whose work it is" */
    it("names the personal workspace by its owner and never links it", async () => {
      const { service } = serviceWith({
        pullRequests: [pullRequestRow()],
        sessions: [sessionRow({ tenantId: "project-1" })],
      });

      const usage = await service.getPullRequestUsage(QUERY);

      expect(usage.rows[0]?.contributorLabel).toBe("Riley Chase");
      expect(usage.rows[0]?.contributorIsProject).toBe(false);
      expect(usage.rows[0]?.projectSlug).toBe("riley-personal");
    });

    /** @scenario "A shared project is named by the project the work ran in" */
    it("names a shared project by itself and offers its slug to link to", async () => {
      const { service } = serviceWith({
        pullRequests: [pullRequestRow()],
        sessions: [sessionRow({ tenantId: "project-2" })],
      });

      const usage = await service.getPullRequestUsage({
        ...QUERY,
        ...BOTH_PROJECTS,
      });

      expect(usage.rows[0]?.contributorLabel).toBe("Gateway");
      expect(usage.rows[0]?.contributorIsProject).toBe(true);
      expect(usage.rows[0]?.projectSlug).toBe("gateway");
    });
  });

  describe("given a session that ran after the pull request was merged", () => {
    it("leaves it out of the rollup", async () => {
      const { service } = serviceWith({
        pullRequests: [
          pullRequestRow({
            prClosedAt: new Date(NOW - 4 * HOUR),
            prMergedAt: new Date(NOW - 4 * HOUR),
          }),
        ],
        sessions: [
          sessionRow({ sessionId: "before", startedAtMs: NOW - 5 * HOUR }),
          sessionRow({ sessionId: "after", startedAtMs: NOW - HOUR }),
        ],
      });

      const usage = await service.getPullRequestUsage(QUERY);

      expect(usage.totals.sessionsCount).toBe(1);
    });
  });

  describe("given a session that drove this branch and then moved to another", () => {
    /** @scenario "A session that moved to another branch counts toward the pull request it drove first" */
    it("counts its tokens and cost toward the pull request it drove", async () => {
      const { service } = serviceWith({
        pullRequests: [pullRequestRow()],
        sessions: [
          sessionRow({
            sessionId: "moved-on",
            // The branch read matched on the set, so the row arrives naming a
            // branch this pull request never had.
            gitBranch: "feat/next",
            gitBranches: ["feat/linkage", "feat/next"],
          }),
        ],
      });

      const usage = await service.getPullRequestUsage(QUERY);

      expect(usage.totals.sessionsCount).toBe(1);
      expect(usage.totals.totalTokens).toBe(180);
      expect(usage.totals.costUsd).toBe(1.5);
    });
  });

  describe("given a caller who may view no project at all", () => {
    it("reads no sessions and answers with empty totals", async () => {
      const { service, findByRepositoryBranch } = serviceWith({
        pullRequests: [pullRequestRow()],
        sessions: [sessionRow()],
      });

      const usage = await service.getPullRequestUsage({
        ...QUERY,
        permittedProjectIds: [],
        costProjectIds: [],
      });

      expect(usage.rows).toEqual([]);
      expect(usage.totals.sessionsCount).toBe(0);
      expect(findByRepositoryBranch).not.toHaveBeenCalled();
    });
  });

  describe("given a project the caller may view but not price", () => {
    it("returns its tokens with no cost", async () => {
      const { service } = serviceWith({
        pullRequests: [pullRequestRow()],
        sessions: [sessionRow()],
      });

      const usage = await service.getPullRequestUsage({
        ...QUERY,
        costProjectIds: [],
      });

      expect(usage.rows[0]?.totalTokens).toBe(180);
      expect(usage.rows[0]?.costUsd).toBeNull();
      expect(usage.totals.costUsd).toBeNull();
    });
  });

  // A session stores whatever casing the git remote carries, and a host is case insensitive,
  // so `GitHub.com` and `github.com` are one repository. Fold only the repository half of
  // the group key and they become two: the reader sees the repository twice with its usage
  // split between the rows, and the group whose host is not already lower case matches no
  // mapping row, so every one of its branches is reported as having no pull request.
  describe("given one repository whose sessions report the host with different casing", () => {
    /** @scenario "One repository reported with two host spellings stays one repository" */
    it("lists it once, with every session, under the mapping's own spelling", async () => {
      const { service, findAllByBranches } = personalServiceWith({
        pullRequests: [pullRequestRow()],
        findAllByBranches: findAllByBranchesLike([pullRequestRow()]),
        personalSessions: [
          personalSessionRow({ sessionId: "s1" }),
          personalSessionRow({
            sessionId: "s2",
            repositoryHost: "GitHub.com",
            repositoryOwner: "ACME",
            repositoryName: "Widgets",
          }),
        ],
        organizationSessions: [sessionRow({ sessionId: "s1" }), sessionRow({ sessionId: "s2" })],
      });

      const usage = await service.getForPersonalProject(PERSONAL_QUERY);

      expect(findAllByBranches).toHaveBeenCalledTimes(1);
      expect(findAllByBranches).toHaveBeenCalledWith(
        expect.objectContaining({
          repositoryHost: "github.com",
          repositoryFullName: "acme/widgets",
        }),
      );
      expect(usage.rows).toHaveLength(1);
      expect(usage.rows[0]?.sessionsCount).toBe(2);
      expect(usage.rows[0]?.costUsd).toBeCloseTo(3.0);
      expect(usage.unlinked).toEqual([]);
    });
  });

  describe("when reading sessions", () => {
    it("bounds the partition scan on the session start time", async () => {
      const { service, findByRepositoryBranch } = serviceWith({
        pullRequests: [pullRequestRow()],
        sessions: [sessionRow()],
      });

      await service.getPullRequestUsage(QUERY);

      expect(findByRepositoryBranch).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantIds: ["project-1"],
          repositoryOwner: "acme",
          repositoryName: "widgets",
          branches: ["feat/linkage"],
          startedAtFromMs: expect.any(Number),
        }),
      );
      const call = findByRepositoryBranch.mock.calls[0]![0] as {
        startedAtFromMs: number;
      };
      expect(call.startedAtFromMs).toBeLessThan(NOW);
    });
  });

  describe("given a pull request whose sessions logged no per-call model data", () => {
    /** @scenario "A pull request reports its models even without per-call data" */
    it("reports the models its sessions recorded", async () => {
      const { service } = personalServiceWith({
        pullRequests: [pullRequestRow()],
        personalSessions: [personalSessionRow({ sessionId: "mine" })],
        organizationSessions: [
          sessionRow({ sessionId: "mine", models: ["claude-opus-5"] }),
          sessionRow({
            sessionId: "theirs",
            models: ["claude-opus-5", "gpt-5"],
          }),
        ],
        // The per-call table is fed by a carrier these sessions never used.
        modelTotals: [],
      });

      const usage = await service.getForPersonalProject(PERSONAL_QUERY);

      expect(
        usage.rows[0]?.modelBreakdown.map((each) => ({
          model: each.model,
          tokensKnown: each.tokensKnown,
        })),
      ).toEqual([
        { model: "claude-opus-5", tokensKnown: false },
        { model: "gpt-5", tokensKnown: false },
      ]);
    });

    /** @scenario "Per-call model data wins over the recorded names" */
    it("still reports the per-call breakdown when there is one", async () => {
      const { service } = personalServiceWith({
        pullRequests: [pullRequestRow()],
        personalSessions: [personalSessionRow({ sessionId: "mine" })],
        organizationSessions: [sessionRow({ sessionId: "mine", models: ["claude-opus-5"] })],
        modelTotals: [modelTotalsRow({ sessionId: "mine", model: "claude-opus-5" })],
      });

      const usage = await service.getForPersonalProject(PERSONAL_QUERY);

      expect(usage.rows[0]?.modelBreakdown).toEqual([
        expect.objectContaining({ model: "claude-opus-5", tokensKnown: true }),
      ]);
    });
  });

  describe("given a branch with no pull request whose sessions ran a model", () => {
    /** @scenario "A branch rollup carries the models its sessions ran" */
    it("reports them on the branch rollup", async () => {
      const { service } = personalServiceWith({
        pullRequests: [],
        personalSessions: [
          personalSessionRow({ sessionId: "mine", models: ["claude-opus-5"] }),
          personalSessionRow({
            sessionId: "mine-2",
            models: ["claude-opus-5", "claude-haiku-4-5-20251001"],
          }),
        ],
      });

      const usage = await service.getForPersonalProject(PERSONAL_QUERY);

      expect(usage.unlinked[0]?.modelBreakdown.map((each) => each.model)).toEqual([
        "claude-haiku-4-5-20251001",
        "claude-opus-5",
      ]);
    });

    /** @scenario "A branch whose sessions recorded no model reports none" */
    it("reports no models when its sessions recorded none", async () => {
      const { service } = personalServiceWith({
        pullRequests: [],
        personalSessions: [personalSessionRow({ sessionId: "mine", models: [] })],
      });

      const usage = await service.getForPersonalProject(PERSONAL_QUERY);

      expect(usage.unlinked[0]?.modelBreakdown).toEqual([]);
    });
  });

  describe("given a session whose subagent drove a branch in another repository", () => {
    const branchRepository = (repositoryName: string, branch: string) => ({
      repositoryHost: "github.com",
      repositoryOwner: "acme",
      repositoryName,
      branch,
    });
    const gadgetsPullRequest = pullRequestRow({
      prNumber: 4,
      repositoryFullName: "acme/gadgets",
      headBranch: "feat/sub",
      htmlUrl: "https://github.com/acme/gadgets/pull/4",
    });
    function subagentSession({ stampedOn = "gadgets" }: { stampedOn?: string } = {}) {
      return personalServiceWith({
        pullRequests: [gadgetsPullRequest],
        findAllByBranches: findAllByBranchesLike([gadgetsPullRequest]),
        personalSessions: [
          personalSessionRow({
            sessionId: "mine",
            gitBranch: "main",
            gitBranches: ["main", "feat/sub"],
            gitBranchRepositories: [
              branchRepository("widgets", "main"),
              branchRepository("gadgets", "feat/sub"),
            ],
          }),
        ],
        organizationSessions: [
          sessionRow({ sessionId: "mine", gitBranch: "main", gitBranches: ["main", "feat/sub"] }),
        ],
        modelTotals: [
          stampedOn === "gadgets"
            ? stampedTotalsRow({ sessionId: "mine", repositoryName: "gadgets", branch: "feat/sub" })
            : stampedTotalsRow({ sessionId: "mine", repositoryName: "widgets", branch: "main" }),
        ],
      });
    }

    /** @scenario "The pull requests page lists a subagent's pull request in another repository" */
    it("lists the pull request in the repository the branch was declared in", async () => {
      const { service } = subagentSession();

      const usage = await service.getForPersonalProject(PERSONAL_QUERY);

      expect(usage.rows.map((row) => `${row.repositoryFullName}#${row.prNumber}`)).toEqual([
        "acme/gadgets#4",
      ]);
      expect(usage.rows[0]?.totalTokens).toBe(180);
    });

    /** @scenario "The pull requests page lists a subagent's pull request in another repository" */
    it("does not also count the session as unlinked work in its own repository", async () => {
      const { service } = subagentSession();

      const usage = await service.getForPersonalProject(PERSONAL_QUERY);

      expect(usage.unlinked).toEqual([]);
    });

    /** @scenario "The pull requests page lists a subagent's pull request in another repository" */
    it("keeps the session as unlinked work when the other pull request takes none of it", async () => {
      const { service } = subagentSession({ stampedOn: "widgets" });

      const usage = await service.getForPersonalProject(PERSONAL_QUERY);

      expect(usage.rows.map((row) => [row.prNumber, row.totalTokens])).toEqual([[4, 0]]);
      expect(usage.unlinked.map((row) => [row.repositoryFullName, row.headBranch])).toEqual([
        ["acme/widgets", "main"],
      ]);
    });

    /** @scenario "The pull requests page lists a subagent's pull request in another repository" */
    it("does not let another project's session with the same id hide this one's unlinked work", async () => {
      const { service } = personalServiceWith({
        pullRequests: [gadgetsPullRequest],
        findAllByBranches: findAllByBranchesLike([gadgetsPullRequest]),
        personalSessions: [
          personalSessionRow({
            sessionId: "mine",
            gitBranch: "main",
            gitBranches: ["main", "feat/sub"],
            gitBranchRepositories: [
              branchRepository("widgets", "main"),
              branchRepository("gadgets", "feat/sub"),
            ],
          }),
        ],
        organizationSessions: [
          sessionRow({ sessionId: "mine", gitBranch: "main", gitBranches: ["main", "feat/sub"] }),
          sessionRow({ tenantId: "project-2", sessionId: "mine", gitBranch: "feat/sub" }),
        ],
        modelTotals: [
          stampedTotalsRow({ sessionId: "mine", repositoryName: "widgets", branch: "main" }),
          stampedTotalsRow({
            tenantId: "project-2",
            sessionId: "mine",
            repositoryName: "gadgets",
            branch: "feat/sub",
          }),
        ],
      });

      const usage = await service.getForPersonalProject({ ...PERSONAL_QUERY, ...BOTH_PROJECTS });

      expect(usage.unlinked.map((row) => [row.repositoryFullName, row.headBranch])).toEqual([
        ["acme/widgets", "main"],
      ]);
    });
  });

  describe("given a personal session that drove two branches", () => {
    /** @scenario "The personal page discovers pull requests from every branch a session drove" */
    it("lists a row for each branch's pull request, not only the last one", async () => {
      const { service, findAllByBranches } = personalServiceWith({
        pullRequests: [
          pullRequestRow(),
          pullRequestRow({
            prNumber: 8,
            headBranch: "feat/next",
            htmlUrl: "https://github.com/acme/widgets/pull/8",
            prCreatedAt: new Date(NOW - 8 * HOUR),
          }),
        ],
        personalSessions: [
          personalSessionRow({
            sessionId: "mine",
            gitBranch: "feat/next",
            gitBranches: ["feat/linkage", "feat/next"],
          }),
        ],
        organizationSessions: [
          sessionRow({
            sessionId: "mine",
            gitBranch: "feat/next",
            gitBranches: ["feat/linkage", "feat/next"],
          }),
        ],
      });

      const usage = await service.getForPersonalProject(PERSONAL_QUERY);

      expect(findAllByBranches).toHaveBeenCalledWith(
        expect.objectContaining({
          headBranches: ["feat/linkage", "feat/next"],
        }),
      );
      expect(usage.rows.map((row) => row.prNumber).toSorted((a, b) => a - b)).toEqual([7, 8]);
      // With no stamped facts, the whole session prices under the pull
      // request it opened first; the other row is discovered but reports the
      // work that was stamped on it, which is none.
      expect(usage.rows.find((row) => row.prNumber === 7)?.totalTokens).toBe(180);
      expect(usage.rows.find((row) => row.prNumber === 8)?.totalTokens).toBe(0);
    });

    /** @scenario "A discovered pull request with no stamped work still dates itself" */
    it("dates a row with no stamped work by the pull request, not the epoch", async () => {
      const { service } = personalServiceWith({
        pullRequests: [
          pullRequestRow(),
          pullRequestRow({
            prNumber: 8,
            headBranch: "feat/next",
            htmlUrl: "https://github.com/acme/widgets/pull/8",
            prCreatedAt: new Date(NOW - 8 * HOUR),
            prUpdatedAt: new Date(NOW - 2 * HOUR),
          }),
        ],
        personalSessions: [
          personalSessionRow({
            sessionId: "mine",
            gitBranch: "feat/next",
            gitBranches: ["feat/linkage", "feat/next"],
          }),
        ],
        organizationSessions: [
          sessionRow({
            sessionId: "mine",
            gitBranch: "feat/next",
            gitBranches: ["feat/linkage", "feat/next"],
          }),
        ],
        // Every stamped token lands on the first branch, so the second pull
        // request is discovered with no share of its own.
        modelTotals: [stampedTotalsRow({ sessionId: "mine" })],
      });

      const usage = await service.getForPersonalProject(PERSONAL_QUERY);

      const empty = usage.rows.find((row) => row.prNumber === 8);
      expect(empty?.totalTokens).toBe(0);
      expect(empty?.costUsd).toBeNull();
      expect(empty?.lastActivityAtMs).toBe(NOW - 2 * HOUR);
    });
  });

  describe("given a pull request whose sessions ran in two projects", () => {
    /** @scenario "A listed pull request counts every project the viewer may read" */
    it("counts every project the viewer may read on the personal row", async () => {
      const { service, findByRepositoryBranch } = personalServiceWith({
        pullRequests: [pullRequestRow()],
        personalSessions: [personalSessionRow({ sessionId: "mine" })],
        organizationSessions: [
          sessionRow({ sessionId: "mine", tenantId: "project-1" }),
          sessionRow({ sessionId: "theirs", tenantId: "project-2" }),
        ],
      });

      const usage = await service.getForPersonalProject({
        ...PERSONAL_QUERY,
        ...BOTH_PROJECTS,
      });

      expect(findByRepositoryBranch).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantIds: ["project-1", "project-2"],
        }),
      );
      expect(usage.rows[0]?.sessionsCount).toBe(2);
      expect(usage.rows[0]?.totalTokens).toBe(2 * 180);
      expect(usage.rows[0]?.costUsd).toBeCloseTo(3.0);
    });

    /** @scenario "A project the viewer may not read is absent from the row and its totals" */
    it("leaves a project the viewer may not read out of the row and its totals", async () => {
      const { service, findByRepositoryBranch } = personalServiceWith({
        pullRequests: [pullRequestRow()],
        personalSessions: [personalSessionRow({ sessionId: "mine" })],
        // The read is scoped to the permitted projects, so a hidden project's
        // sessions never come back at all.
        organizationSessions: [sessionRow({ sessionId: "mine", tenantId: "project-1" })],
      });

      const usage = await service.getForPersonalProject(PERSONAL_QUERY);

      expect(findByRepositoryBranch).toHaveBeenCalledWith(
        expect.objectContaining({ tenantIds: ["project-1"] }),
      );
      expect(usage.rows[0]?.sessionsCount).toBe(1);
      expect(usage.rows[0]?.costUsd).toBeCloseTo(1.5);
    });

    /** @scenario "The drawer names who worked on the pull request" */
    it("names each contributor once and how many sessions they ran", async () => {
      const { service } = personalServiceWith({
        pullRequests: [pullRequestRow()],
        personalSessions: [personalSessionRow({ sessionId: "mine" })],
        organizationSessions: [
          sessionRow({
            sessionId: "s1",
            tenantId: "project-1",
            userId: "riley",
          }),
          // The same person on a second agent, which the summary counts under
          // the one name rather than listing them twice.
          sessionRow({
            sessionId: "s2",
            tenantId: "project-1",
            userId: "riley-2",
            agent: "codex",
          }),
          sessionRow({
            sessionId: "s3",
            tenantId: "project-2",
            userId: "reviewer",
          }),
        ],
      });

      const usage = await service.getForPersonalProject({
        ...PERSONAL_QUERY,
        ...BOTH_PROJECTS,
      });

      expect(usage.rows[0]?.contributorsSummary).toEqual([
        {
          contributorLabel: "Riley Chase",
          projectId: "project-1",
          projectSlug: "riley-personal",
          contributorIsProject: false,
          sessionsCount: 2,
        },
        {
          contributorLabel: "Gateway",
          projectId: "project-2",
          projectSlug: "gateway",
          contributorIsProject: true,
          sessionsCount: 1,
        },
      ]);
    });
  });

  describe("given a branch with no pull request", () => {
    /** @scenario "Branches with no pull request stay the viewer's own work" */
    it("reports only the viewer's own sessions", async () => {
      const { service } = personalServiceWith({
        pullRequests: [],
        personalSessions: [personalSessionRow({ sessionId: "mine", gitBranch: "feat/orphan" })],
        // Would be counted if the branch rollup went organization-wide.
        organizationSessions: [sessionRow({ sessionId: "theirs", tenantId: "project-2" })],
      });

      const usage = await service.getForPersonalProject({
        ...PERSONAL_QUERY,
        ...BOTH_PROJECTS,
      });

      expect(usage.unlinked).toHaveLength(1);
      expect(usage.unlinked[0]?.sessionsCount).toBe(1);
      expect(usage.unlinked[0]?.costUsd).toBeCloseTo(1.5);
    });
  });

  // "Last update" is the page's own answer rather than GitHub's: when the work
  // this row prices last ran. It follows the same split as the numbers beside
  // it, organization-wide for a pull request and personal for a branch.
  describe("given a pull request whose sessions ran at different times", () => {
    /** @scenario "A pull request's last update is the latest session across every counted project" */
    it("takes the last update from the most recent session in any counted project", async () => {
      const { service } = personalServiceWith({
        pullRequests: [pullRequestRow()],
        personalSessions: [personalSessionRow({ sessionId: "mine" })],
        organizationSessions: [
          sessionRow({
            sessionId: "mine",
            tenantId: "project-1",
            startedAtMs: NOW - 5 * HOUR,
          }),
          sessionRow({
            sessionId: "theirs",
            tenantId: "project-2",
            startedAtMs: NOW - HOUR,
          }),
        ],
      });

      const usage = await service.getForPersonalProject({
        ...PERSONAL_QUERY,
        ...BOTH_PROJECTS,
      });

      expect(usage.rows[0]?.lastActivityAtMs).toBe(NOW - HOUR);
    });

    /** @scenario "A pull request's last update is the latest session across every counted project" */
    it("counts a long session by when it last ran rather than when it started", async () => {
      const { service } = personalServiceWith({
        pullRequests: [pullRequestRow()],
        personalSessions: [personalSessionRow({ sessionId: "long" })],
        organizationSessions: [
          sessionRow({
            sessionId: "long",
            startedAtMs: NOW - 6 * HOUR,
            lastEventOccurredAtMs: NOW - HOUR / 2,
          }),
          sessionRow({ sessionId: "short", startedAtMs: NOW - 2 * HOUR }),
        ],
      });

      const usage = await service.getForPersonalProject(PERSONAL_QUERY);

      expect(usage.rows[0]?.lastActivityAtMs).toBe(NOW - HOUR / 2);
    });
  });

  describe("given a branch with no pull request whose sessions ran at different times", () => {
    /** @scenario "A branch's last update is the latest of its own sessions" */
    it("takes the last update from the viewer's own most recent session on it", async () => {
      const { service } = personalServiceWith({
        pullRequests: [],
        personalSessions: [
          personalSessionRow({
            sessionId: "older",
            gitBranch: "feat/orphan",
            startedAtMs: NOW - 8 * HOUR,
          }),
          personalSessionRow({
            sessionId: "newer",
            gitBranch: "feat/orphan",
            startedAtMs: NOW - 2 * HOUR,
          }),
        ],
        // A teammate working more recently in a project the viewer may read:
        // the branch rollup is personal, so it must not move the answer.
        organizationSessions: [
          sessionRow({
            sessionId: "theirs",
            tenantId: "project-2",
            gitBranch: "feat/orphan",
            startedAtMs: NOW - HOUR,
          }),
        ],
      });

      const usage = await service.getForPersonalProject({
        ...PERSONAL_QUERY,
        ...BOTH_PROJECTS,
      });

      expect(usage.unlinked).toHaveLength(1);
      expect(usage.unlinked[0]?.lastActivityAtMs).toBe(NOW - 2 * HOUR);
    });
  });

  describe("when the read resolves which projects to count", () => {
    /** @scenario "The viewer never chooses which projects are counted" */
    it("counts the projects it was handed and never a repository name from the request", async () => {
      const { service, findByRepositoryBranch } = serviceWith({
        pullRequests: [pullRequestRow()],
        sessions: [sessionRow()],
      });

      await service.getPullRequestUsage({
        ...QUERY,
        permittedProjectIds: ["project-1"],
        costProjectIds: [],
      });

      // The query object carries no project list of its own: `tenantIds` is
      // exactly the resolved permission cut, so a caller cannot widen it.
      const call = findByRepositoryBranch.mock.calls[0]![0] as {
        tenantIds: string[];
      };
      expect(call.tenantIds).toEqual(["project-1"]);
    });
  });

  describe("given an assistant covered by a bundled plan", () => {
    /** @scenario "A bundled assistant's cost is reported as not billed" */
    it("reports the whole cost as not billed and still totals the list price", async () => {
      const { service } = serviceWith({
        pullRequests: [pullRequestRow()],
        sessions: [sessionRow()],
        isSourceNonBillable: async () => true,
      });

      const usage = await service.getPullRequestUsage(QUERY);

      expect(usage.totals.nonBilledCostUsd).toBeCloseTo(1.5);
      expect(usage.totals.billedCostUsd).toBe(0);
      expect(usage.totals.costUsd).toBeCloseTo(1.5);
    });

    /** @scenario "An assistant billed per token reports its cost as billed" */
    it("reports a per-token assistant's cost as billed", async () => {
      const { service } = serviceWith({
        pullRequests: [pullRequestRow()],
        sessions: [sessionRow()],
      });

      const usage = await service.getPullRequestUsage(QUERY);

      expect(usage.totals.billedCostUsd).toBeCloseTo(1.5);
      expect(usage.totals.nonBilledCostUsd).toBe(0);
    });

    /** @scenario "Two assistants on one pull request split its cost between them" */
    it("splits the cost between a bundled assistant and a per-token one", async () => {
      const { service } = serviceWith({
        pullRequests: [pullRequestRow()],
        sessions: [
          sessionRow({ sessionId: "s1", agent: "claude_code", costUsd: 2 }),
          sessionRow({ sessionId: "s2", agent: "gemini_cli", costUsd: 3 }),
        ],
        isSourceNonBillable: async ({ sourceType }) => sourceType === "gemini",
      });

      const usage = await service.getPullRequestUsage(QUERY);

      expect(usage.totals.billedCostUsd).toBeCloseTo(2);
      expect(usage.totals.nonBilledCostUsd).toBeCloseTo(3);
      expect(usage.totals.costUsd).toBeCloseTo(5);
    });

    /** @scenario "The billable lookup for a Grok session asks with the catalogue slug" */
    it("asks the billable question of Grok's catalogue slug and applies the answer to its cost", async () => {
      const askedSources: string[] = [];
      const { service } = serviceWith({
        pullRequests: [pullRequestRow()],
        sessions: [sessionRow({ agent: "grok", costUsd: 2 })],
        isSourceNonBillable: async ({ sourceType }) => {
          askedSources.push(sourceType);
          return sourceType === "grok";
        },
      });

      const usage = await service.getPullRequestUsage(QUERY);

      // The ingest key's source type is "grok_cli"; the catalogue, and so the lookup, says "grok".
      expect(askedSources).toEqual(["grok"]);
      expect(usage.totals.nonBilledCostUsd).toBeCloseTo(2);
      expect(usage.totals.billedCostUsd).toBe(0);
    });

    /** @scenario "A pi session's billable lookup resolves through the catalogue slug, not the key's source type" */
    it("asks the billable question of pi's catalogue slug and applies the answer to its cost", async () => {
      const askedSources: string[] = [];
      const { service } = serviceWith({
        pullRequests: [pullRequestRow()],
        sessions: [sessionRow({ agent: "pi", costUsd: 2 })],
        isSourceNonBillable: async ({ sourceType }) => {
          askedSources.push(sourceType);
          return sourceType === "pi";
        },
      });

      const usage = await service.getPullRequestUsage(QUERY);

      // The ingest key's source type is "pi_cli"; the catalogue, and so the lookup, says "pi".
      expect(askedSources).toEqual(["pi"]);
      expect(usage.totals.nonBilledCostUsd).toBeCloseTo(2);
      expect(usage.totals.billedCostUsd).toBe(0);
    });

    /** @scenario "A viewer who may not price a project sees neither half of its cost" */
    it("leaves every half of the cost absent for a project the viewer may not price", async () => {
      const { service } = serviceWith({
        pullRequests: [pullRequestRow()],
        sessions: [sessionRow()],
        isSourceNonBillable: async () => true,
      });

      const usage = await service.getPullRequestUsage({
        ...QUERY,
        costProjectIds: [],
      });

      expect(usage.rows[0]?.costUsd).toBeNull();
      expect(usage.rows[0]?.billedCostUsd).toBeNull();
      expect(usage.rows[0]?.nonBilledCostUsd).toBeNull();
      expect(usage.totals.billedCostUsd).toBeNull();
      expect(usage.totals.nonBilledCostUsd).toBeNull();
    });
  });

  describe("given a pull request whose sessions called two models", () => {
    /** @scenario "The row reports each model's tokens and cost" */
    it("reports each model's own tokens and cost", async () => {
      const { service, sumTokensByModelPerSession } = serviceWith({
        pullRequests: [pullRequestRow()],
        sessions: [sessionRow({ sessionId: "s1" })],
        modelTotals: [
          modelTotalsRow({ sessionId: "s1", model: "claude-fable-5" }),
          modelTotalsRow({
            sessionId: "s1",
            model: "gpt-5-mini",
            inputTokens: 1,
            outputTokens: 1,
            cacheReadTokens: 1,
            cacheCreationTokens: 1,
            costUsd: 0.25,
          }),
          // Another pull request's session: never counted here.
          modelTotalsRow({ sessionId: "elsewhere", model: "claude-fable-5" }),
        ],
      });

      const usage = await service.getPullRequestUsage(QUERY);

      expect(sumTokensByModelPerSession).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantIds: ["project-1"],
          sessionIds: ["s1"],
          fromMs: expect.any(Number),
        }),
      );
      expect(usage.modelBreakdown).toEqual([
        {
          model: "claude-fable-5",
          inputTokens: 100,
          outputTokens: 50,
          cacheReadTokens: 20,
          cacheCreationTokens: 10,
          totalTokens: 180,
          costUsd: 1.5,
          tokensKnown: true,
          aiUnits: 0,
        },
        {
          model: "gpt-5-mini",
          inputTokens: 1,
          outputTokens: 1,
          cacheReadTokens: 1,
          cacheCreationTokens: 1,
          totalTokens: 4,
          costUsd: 0.25,
          tokensKnown: true,
          aiUnits: 0,
        },
      ]);
    });

    /** @scenario "A model's cost is absent when no permitted project may be priced" */
    it("reports a model's tokens with no cost when nothing may be priced", async () => {
      const { service } = serviceWith({
        pullRequests: [pullRequestRow()],
        sessions: [sessionRow({ sessionId: "s1" })],
        modelTotals: [modelTotalsRow({ sessionId: "s1" })],
      });

      const usage = await service.getPullRequestUsage({
        ...QUERY,
        costProjectIds: [],
      });

      expect(usage.modelBreakdown[0]?.totalTokens).toBe(180);
      expect(usage.modelBreakdown[0]?.costUsd).toBeNull();
    });
  });

  describe("when the pull request detail is read", () => {
    /** @scenario "The detail carries its contributors, models and sessions" */
    it("carries the totals, the contributors, the models and the sessions newest first", async () => {
      const { service } = serviceWith({
        pullRequests: [pullRequestRow()],
        sessions: [
          sessionRow({ sessionId: "older", startedAtMs: NOW - 8 * HOUR }),
          sessionRow({ sessionId: "newer", startedAtMs: NOW - 2 * HOUR }),
        ],
        modelTotals: [modelTotalsRow({ sessionId: "newer" })],
      });

      const detail = await service.getPullRequestDetail(QUERY);

      expect(detail.pullRequest.title).toBe("Link sessions to pull requests");
      expect(detail.totals.sessionsCount).toBe(2);
      expect(detail.contributors[0]?.contributorLabel).toBe("Riley Chase");
      expect(detail.modelBreakdown[0]?.model).toBe("claude-fable-5");
      expect(detail.sessions.map((s) => s.sessionId)).toEqual(["newer", "older"]);
    });

    /** @scenario "The sessions list names each session by its generated title" */
    it("names each session by its title, alongside its facts", async () => {
      const { service } = serviceWith({
        pullRequests: [pullRequestRow()],
        sessions: [sessionRow(), sessionRow({ sessionId: "session-b", title: "" })],
      });

      const detail = await service.getPullRequestDetail(QUERY);

      // Both fixtures started at the same moment, so sort order says nothing
      // about which is which. Each is found by its sessionId instead.
      const titled = detail.sessions.find((s) => s.sessionId === "session-a");
      const untitled = detail.sessions.find((s) => s.sessionId === "session-b");

      expect(titled?.title).toBe("Fix the flaky fold test");
      // A session that never generated one says so with null rather than an
      // empty string, so a reader renders absence instead of a blank cell.
      expect(untitled?.title).toBeNull();

      // The session row's own key set, pinned. Anything else added here would
      // be a disclosure nobody decided on; the title is the one piece of
      // conversation-derived content on the payload, and the read boundary
      // decides whether this reader gets it.
      expect(Object.keys(detail.sessions[0]!).toSorted()).toEqual([
        "agent",
        "contributorIsProject",
        "contributorLabel",
        "costUsd",
        "projectId",
        "projectSlug",
        "sessionId",
        "startedAtMs",
        "title",
        "totalTokens",
      ]);
    });
  });

  describe("given a session whose fact rows stamp work on two pull requests", () => {
    // One session, two branches, each with its own live pull request. The
    // stamps put a fifth of the event tokens on the first branch and the rest
    // on the second, so the cumulative totals split 20/80.
    const splitFixture = () => ({
      pullRequests: [
        pullRequestRow(),
        pullRequestRow({
          prNumber: 8,
          headBranch: "feat/next",
          htmlUrl: "https://github.com/acme/widgets/pull/8",
          prCreatedAt: new Date(NOW - 8 * HOUR),
        }),
      ],
      sessions: [sessionRow({ gitBranches: ["feat/linkage", "feat/next"] })],
      modelTotals: [
        stampedTotalsRow({
          inputTokens: 20,
          outputTokens: 10,
          cacheReadTokens: 4,
          cacheCreationTokens: 2,
          costUsd: 0.2,
        }),
        stampedTotalsRow({
          branch: "feat/next",
          inputTokens: 80,
          outputTokens: 40,
          cacheReadTokens: 16,
          cacheCreationTokens: 8,
          costUsd: 0.8,
        }),
      ],
    });

    /** @scenario "A session that drove two pull requests splits its cost between them" */
    it("prices each pull request by the share of tokens stamped on it", async () => {
      const first = await serviceWith(splitFixture()).service.getPullRequestUsage(QUERY);
      const second = await serviceWith(splitFixture()).service.getPullRequestUsage({
        ...QUERY,
        prNumber: 8,
      });

      expect(first.totals.inputTokens).toBe(20);
      expect(first.totals.outputTokens).toBe(10);
      expect(first.totals.cacheReadTokens).toBe(4);
      expect(first.totals.cacheCreationTokens).toBe(2);
      expect(first.totals.costUsd).toBeCloseTo(0.3, 10);

      expect(second.totals.inputTokens).toBe(80);
      expect(second.totals.outputTokens).toBe(40);
      expect(second.totals.cacheReadTokens).toBe(16);
      expect(second.totals.cacheCreationTokens).toBe(8);
      expect(second.totals.costUsd).toBeCloseTo(1.2, 10);

      // The two shares partition the session's own cumulative totals.
      expect(first.totals.totalTokens + second.totals.totalTokens).toBe(180);
    });

    /** @scenario "The model breakdown reports only the pull request's own calls" */
    it("keeps each pull request's model breakdown to its own stamped calls", async () => {
      const fixture = splitFixture();
      fixture.modelTotals[1] = {
        ...fixture.modelTotals[1]!,
        model: "claude-opus-5",
      };

      const first = await serviceWith(fixture).service.getPullRequestUsage(QUERY);
      const second = await serviceWith(fixture).service.getPullRequestUsage({
        ...QUERY,
        prNumber: 8,
      });

      expect(first.modelBreakdown.map((m) => m.model)).toEqual(["claude-fable-5"]);
      expect(second.modelBreakdown.map((m) => m.model)).toEqual(["claude-opus-5"]);
    });
  });

  describe("given a session too small to divide between two pull requests", () => {
    // One input token and nothing else, stamped half on each branch. Rounding
    // each share on its own would report that token twice.
    const oneTokenFixture = () => ({
      pullRequests: [
        pullRequestRow(),
        pullRequestRow({
          prNumber: 8,
          headBranch: "feat/next",
          htmlUrl: "https://github.com/acme/widgets/pull/8",
          prCreatedAt: new Date(NOW - 8 * HOUR),
        }),
      ],
      sessions: [
        sessionRow({
          gitBranches: ["feat/linkage", "feat/next"],
          inputTokens: 1,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheCreationTokens: 0,
          costUsd: 0.02,
        }),
      ],
      modelTotals: [
        stampedTotalsRow({
          inputTokens: 1,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheCreationTokens: 0,
          costUsd: 0.01,
        }),
        stampedTotalsRow({
          branch: "feat/next",
          inputTokens: 1,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheCreationTokens: 0,
          costUsd: 0.01,
        }),
      ],
    });

    /** @scenario "A session too small to divide is never counted twice" */
    it("hands the one token to a single pull request, never to both", async () => {
      const first = await serviceWith(oneTokenFixture()).service.getPullRequestUsage(QUERY);
      const second = await serviceWith(oneTokenFixture()).service.getPullRequestUsage({
        ...QUERY,
        prNumber: 8,
      });

      expect(first.totals.totalTokens + second.totals.totalTokens).toBe(1);
      // Cost is a currency amount, so it stays exact and splits evenly.
      expect(first.totals.costUsd).toBeCloseTo(0.01, 10);
      expect(second.totals.costUsd).toBeCloseTo(0.01, 10);
    });
  });

  describe("given a session whose fact rows report cost but no token counts", () => {
    // Some agents price a call without telling us its token counts. The
    // stamps still have to decide where the money lands, so the ratio falls
    // back to cost rather than the whole session dropping to the legacy rule.
    const costOnlyFixture = () => ({
      pullRequests: [
        pullRequestRow(),
        pullRequestRow({
          prNumber: 8,
          headBranch: "feat/next",
          htmlUrl: "https://github.com/acme/widgets/pull/8",
          prCreatedAt: new Date(NOW - 8 * HOUR),
        }),
      ],
      sessions: [sessionRow({ gitBranches: ["feat/linkage", "feat/next"] })],
      modelTotals: [
        stampedTotalsRow({
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheCreationTokens: 0,
          costUsd: 0.2,
        }),
        stampedTotalsRow({
          branch: "feat/next",
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheCreationTokens: 0,
          costUsd: 0.8,
        }),
      ],
    });

    /** @scenario "A session that priced its calls without reporting tokens splits by cost" */
    it("splits the session by the cost stamped on each branch", async () => {
      const first = await serviceWith(costOnlyFixture()).service.getPullRequestUsage(QUERY);
      const second = await serviceWith(costOnlyFixture()).service.getPullRequestUsage({
        ...QUERY,
        prNumber: 8,
      });

      expect(first.totals.costUsd).toBeCloseTo(0.3, 10);
      expect(first.totals.inputTokens).toBe(20);
      expect(second.totals.costUsd).toBeCloseTo(1.2, 10);
      expect(second.totals.inputTokens).toBe(80);

      // The two shares still partition the session's own cumulative totals.
      expect(first.totals.totalTokens + second.totals.totalTokens).toBe(180);
    });
  });

  describe("given a branch that hosted a merged pull request and later a new one", () => {
    // One branch, two eras: the first pull request merged an hour before the
    // session started, the second opened before it. The stamps name the
    // branch, so the era decides which of the two they belong to.
    const recycledFixture = () => ({
      pullRequests: [
        pullRequestRow({
          state: "closed",
          prClosedAt: new Date(NOW - 9 * HOUR),
          prMergedAt: new Date(NOW - 9 * HOUR),
        }),
        pullRequestRow({
          prNumber: 9,
          htmlUrl: "https://github.com/acme/widgets/pull/9",
          prCreatedAt: new Date(NOW - 8 * HOUR),
        }),
      ],
      sessions: [sessionRow()],
      modelTotals: [stampedTotalsRow()],
    });

    /** @scenario "Two pull requests on one branch split by era, not by double counting" */
    it("counts the stamped tokens toward the branch's tenure winner only", async () => {
      const merged = await serviceWith(recycledFixture()).service.getPullRequestUsage(QUERY);
      const successor = await serviceWith(recycledFixture()).service.getPullRequestUsage({
        ...QUERY,
        prNumber: 9,
      });

      expect(merged.totals.sessionsCount).toBe(0);
      expect(merged.totals.totalTokens).toBe(0);
      expect(merged.totals.costUsd).toBeNull();

      expect(successor.totals.sessionsCount).toBe(1);
      expect(successor.totals.totalTokens).toBe(180);
      expect(successor.totals.costUsd).toBeCloseTo(1.5, 10);
    });
  });

  describe("given a session whose fact rows carry no stamped context", () => {
    const legacyFixture = () => ({
      pullRequests: [
        pullRequestRow(),
        pullRequestRow({
          prNumber: 8,
          headBranch: "feat/next",
          htmlUrl: "https://github.com/acme/widgets/pull/8",
          prCreatedAt: new Date(NOW - 8 * HOUR),
        }),
      ],
      sessions: [sessionRow({ gitBranches: ["feat/linkage", "feat/next"] })],
    });

    /** @scenario "Tokens stamped with no context follow the legacy whole-session rule" */
    it("lands the whole total on the first-opened pull request alone", async () => {
      const fixture = { ...legacyFixture(), modelTotals: [modelTotalsRow()] };

      const first = await serviceWith(fixture).service.getPullRequestUsage(QUERY);
      const second = await serviceWith(fixture).service.getPullRequestUsage({
        ...QUERY,
        prNumber: 8,
      });

      expect(first.totals.totalTokens).toBe(180);
      expect(second.totals.totalTokens).toBe(0);
      expect(second.rows).toHaveLength(0);
    });

    /** @scenario "A session with no fact rows at all keeps the legacy rule whole" */
    it("prices a session that logged no per-call facts under the legacy rule", async () => {
      const fixture = { ...legacyFixture(), modelTotals: [] };

      const first = await serviceWith(fixture).service.getPullRequestUsage(QUERY);
      const second = await serviceWith(fixture).service.getPullRequestUsage({
        ...QUERY,
        prNumber: 8,
      });

      expect(first.totals.totalTokens).toBe(180);
      expect(second.totals.totalTokens).toBe(0);
    });
  });

  describe("given a session whose stamps span two repositories", () => {
    /** @scenario "Tokens stamped on another repository stay out of this one" */
    it("counts only this repository's stamped share toward its pull request", async () => {
      const { service } = serviceWith({
        pullRequests: [pullRequestRow()],
        sessions: [sessionRow()],
        modelTotals: [
          stampedTotalsRow({
            inputTokens: 50,
            outputTokens: 25,
            cacheReadTokens: 10,
            cacheCreationTokens: 5,
          }),
          stampedTotalsRow({
            repositoryOwner: "other",
            repositoryName: "gadgets",
            branch: "feat/elsewhere",
            inputTokens: 50,
            outputTokens: 25,
            cacheReadTokens: 10,
            cacheCreationTokens: 5,
          }),
        ],
      });

      const usage = await service.getPullRequestUsage(QUERY);

      expect(usage.totals.inputTokens).toBe(50);
      expect(usage.totals.outputTokens).toBe(25);
      expect(usage.totals.totalTokens).toBe(90);
      expect(usage.totals.costUsd).toBeCloseTo(0.75, 10);
    });
  });

  describe("given a session whose row moved on to another repository", () => {
    /** @scenario "A session found only by its stamps still counts toward the pull request" */
    it("finds the session through its stamps and counts its stamped share", async () => {
      const movedOn = sessionRow({
        sessionId: "moved-on",
        gitBranch: "feat/elsewhere",
        gitBranches: ["feat/linkage", "feat/elsewhere"],
      });
      const { service, findBySessionIds } = serviceWith({
        pullRequests: [pullRequestRow()],
        sessions: [],
        stampedSessions: [{ tenantId: "project-1", sessionId: "moved-on" }],
        sessionsById: [movedOn],
        modelTotals: [stampedTotalsRow({ sessionId: "moved-on" })],
      });

      const usage = await service.getPullRequestUsage(QUERY);

      expect(findBySessionIds).toHaveBeenCalledWith(
        expect.objectContaining({ sessionIds: ["moved-on"] }),
      );
      expect(usage.totals.totalTokens).toBe(180);
    });

    /** @scenario "The unstamped bucket is priced only where the session's row lives" */
    it("leaves a stamp-discovered session's unstamped tokens out of this repository", async () => {
      const movedOn = sessionRow({
        sessionId: "moved-on",
        gitBranch: "feat/elsewhere",
        gitBranches: ["feat/linkage", "feat/elsewhere"],
      });
      const { service } = serviceWith({
        pullRequests: [pullRequestRow()],
        sessions: [],
        stampedSessions: [{ tenantId: "project-1", sessionId: "moved-on" }],
        sessionsById: [movedOn],
        modelTotals: [
          // Half the event tokens stamped here, half unstamped: only the
          // stamped half may be priced under this repository's pull request.
          stampedTotalsRow({
            sessionId: "moved-on",
            inputTokens: 50,
            outputTokens: 25,
            cacheReadTokens: 10,
            cacheCreationTokens: 5,
          }),
          modelTotalsRow({
            sessionId: "moved-on",
            inputTokens: 50,
            outputTokens: 25,
            cacheReadTokens: 10,
            cacheCreationTokens: 5,
          }),
        ],
      });

      const usage = await service.getPullRequestUsage(QUERY);

      expect(usage.totals.totalTokens).toBe(90);
    });
  });
});
