import { describe, expect, it } from "vitest";

import {
  TEST_NOW_MS,
  TestBillingPolicy,
  TestClock,
  TestEvents,
  TestGithubService,
  TestMetricSeries,
  createTestProjects,
  type TestProjects,
  TestSessions,
  storedTracesFixture,
  TestTraceSessions,
  aggregateProof,
  ownProof,
  pullRequest,
  session,
} from "../../__tests__/fixtures/coding-agent.fixture.ts";
import {
  SESSIONS_LIST_LIMIT,
  SESSIONS_LIST_WINDOW_MS,
} from "../../features/pull-requests/services/coding-agent-pull-request-read.service.ts";
import { CodingAgentFeatureService } from "../coding-agent.service.ts";
import { ModelCatalogCostEstimatorService } from "../model-catalog-cost-estimator.service.ts";

const PROJECT = "project-1";
const HOUR_MS = 60 * 60 * 1000;

function serviceWith(input: {
  sessions: TestSessions;
  github?: TestGithubService;
  projects?: TestProjects;
}) {
  return CodingAgentFeatureService.create({
    sessions: input.sessions,
    traceSessions: new TestTraceSessions(),
    storedTraces: storedTracesFixture(),
    metricSeries: new TestMetricSeries(),
    sessionEvents: new TestEvents(),
    github: input.github ?? new TestGithubService(),
    projects: input.projects ?? createTestProjects(),
    billing: new TestBillingPolicy(),
    clock: new TestClock(),
    modelProviders: ModelCatalogCostEstimatorService.create(),
  });
}

function modelTotal(over: {
  sessionId: string;
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
  costUsd?: number;
}) {
  return {
    tenantId: PROJECT,
    model: "claude-opus-5-5",
    repositoryHost: "",
    repositoryOwner: "",
    repositoryName: "",
    branch: "",
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    costUsd: 0,
    ...over,
  };
}

describe("Coding Agent sessions list for a picked period", () => {
  const window = { fromMs: TEST_NOW_MS - 7 * 24 * HOUR_MS, toMs: TEST_NOW_MS };

  function longRunningSessions() {
    const sessions = new TestSessions();
    sessions.rows = [
      session({
        sessionId: "content-agent",
        startedAtMs: TEST_NOW_MS - 60 * 24 * HOUR_MS,
        lastEventOccurredAt: TEST_NOW_MS - HOUR_MS,
        inputTokens: 900_000,
        outputTokens: 850_000_000,
        cacheReadTokens: 1_600_000_000,
        cacheCreationTokens: 90_000_000,
        costUsd: 1_199,
      }),
      session({
        sessionId: "quiet-agent",
        startedAtMs: TEST_NOW_MS - 30 * 24 * HOUR_MS,
        lastEventOccurredAt: TEST_NOW_MS - 2 * HOUR_MS,
        inputTokens: 5_000,
        outputTokens: 6_000,
        costUsd: 3,
      }),
    ];
    return sessions;
  }

  /**
   * @scenario "A row's totals count only the model calls inside the picked period"
   * @scenario "A session with no model call inside the picked period reads zero"
   */
  it("sums each row's model calls inside the period in one read", async () => {
    const sessions = longRunningSessions();
    const events = new TestEvents();
    events.modelTotals = [
      modelTotal({
        sessionId: "content-agent",
        inputTokens: 400_000,
        outputTokens: 300_000_000,
        cacheReadTokens: 780_000_000,
        cacheCreationTokens: 50_000_000,
        costUsd: 700,
      }),
      modelTotal({
        sessionId: "content-agent",
        model: "claude-sonnet-5",
        inputTokens: 100_000,
        cacheReadTokens: 2_000_000,
        costUsd: 77,
      }),
    ];
    const service = serviceWithEvents({ sessions, events });

    const rows = await service.listForProject({
      projectId: PROJECT,
      usageWindow: window,
      authorization: ownProof({ projectId: PROJECT }),
    });

    expect(events.modelTotalInputs).toEqual([
      {
        tenantIds: [PROJECT],
        sessionIds: ["content-agent", "quiet-agent"],
        fromMs: window.fromMs,
        toMs: window.toMs,
      },
    ]);
    expect(rows.find((row) => row.sessionId === "content-agent")).toMatchObject({
      inputTokens: 500_000,
      outputTokens: 300_000_000,
      cacheReadTokens: 782_000_000,
      cacheCreationTokens: 50_000_000,
      costUsd: 777,
    });
    expect(rows.find((row) => row.sessionId === "quiet-agent")).toMatchObject({
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      costUsd: 0,
    });
  });

  /** @scenario "A session reported only through metrics keeps its usage for the picked period" */
  it("fills a metric-only session from its metrics inside the exact period", async () => {
    const sessions = new TestSessions();
    sessions.rows = [
      session({ sessionId: "metric-only", lastEventOccurredAt: TEST_NOW_MS - HOUR_MS }),
    ];
    const metricSeries = new TestMetricSeries();
    metricSeries.totals = [
      { sessionId: "metric-only", metricName: "claude_code.cost.usage", bucket: "", total: 4 },
      {
        sessionId: "metric-only",
        metricName: "claude_code.token.usage",
        bucket: "input",
        total: 1_200,
      },
    ];
    const service = serviceWithEvents({ sessions, events: new TestEvents(), metricSeries });

    const rows = await service.listForProject({
      projectId: PROJECT,
      usageWindow: window,
      authorization: ownProof({ projectId: PROJECT }),
    });

    expect(metricSeries.inputs).toEqual([
      { tenantId: PROJECT, sessionIds: ["metric-only"], fromMs: window.fromMs, toMs: window.toMs },
    ]);
    expect(rows[0]).toMatchObject({ costUsd: 4, inputTokens: 1_200 });
  });

  /** @scenario "A cost the model calls did not carry is filled from the period's metrics" */
  it("keeps the model calls' tokens and takes a missing cost from the metrics", async () => {
    const sessions = new TestSessions();
    sessions.rows = [
      session({ sessionId: "uncosted", lastEventOccurredAt: TEST_NOW_MS - HOUR_MS }),
    ];
    const events = new TestEvents();
    events.modelTotals = [modelTotal({ sessionId: "uncosted", inputTokens: 500 })];
    const metricSeries = new TestMetricSeries();
    metricSeries.totals = [
      { sessionId: "uncosted", metricName: "claude_code.cost.usage", bucket: "", total: 4 },
      {
        sessionId: "uncosted",
        metricName: "claude_code.token.usage",
        bucket: "input",
        total: 1_200,
      },
    ];
    const service = serviceWithEvents({ sessions, events, metricSeries });

    const rows = await service.listForProject({
      projectId: PROJECT,
      usageWindow: window,
      authorization: ownProof({ projectId: PROJECT }),
    });

    expect(rows[0]).toMatchObject({ costUsd: 4, inputTokens: 500 });
  });

  /** @scenario "A failed metrics read for a picked period fails the list" */
  it("fails rather than answering zero when the period's metrics cannot be read", async () => {
    const sessions = new TestSessions();
    sessions.rows = [
      session({ sessionId: "metric-only", lastEventOccurredAt: TEST_NOW_MS - HOUR_MS }),
    ];
    const metricSeries = new TestMetricSeries();
    metricSeries.findTotalsBySessionIds = () => Promise.reject(new Error("metrics unavailable"));
    const service = serviceWithEvents({ sessions, events: new TestEvents(), metricSeries });

    await expect(
      service.listForProject({
        projectId: PROJECT,
        usageWindow: window,
        authorization: ownProof({ projectId: PROJECT }),
      }),
    ).rejects.toThrow("metrics unavailable");
  });

  /** @scenario "Without a picked period a row carries the session's lifetime totals" */
  it("keeps the stored totals and reads no model calls without a period", async () => {
    const events = new TestEvents();
    const service = serviceWithEvents({ sessions: longRunningSessions(), events });

    const rows = await service.listForProject({
      projectId: PROJECT,
      authorization: ownProof({ projectId: PROJECT }),
    });

    expect(events.modelTotalInputs).toEqual([]);
    expect(rows.find((row) => row.sessionId === "content-agent")).toMatchObject({
      costUsd: 1_199,
      cacheReadTokens: 1_600_000_000,
    });
  });
});

function serviceWithEvents(input: {
  sessions: TestSessions;
  events: TestEvents;
  metricSeries?: TestMetricSeries;
}) {
  return CodingAgentFeatureService.create({
    sessions: input.sessions,
    traceSessions: new TestTraceSessions(),
    storedTraces: storedTracesFixture(),
    metricSeries: input.metricSeries ?? new TestMetricSeries(),
    sessionEvents: input.events,
    github: new TestGithubService(),
    projects: createTestProjects(),
    billing: new TestBillingPolicy(),
    clock: new TestClock(),
    modelProviders: ModelCatalogCostEstimatorService.create(),
  });
}

describe("Coding Agent sessions list", () => {
  /**
   * @scenario "The list answers with the sessions of the last ninety days"
   * @scenario "A row carries what a session cost in context, not only in tokens"
   * @scenario "A row is named by the title the session generated"
   * @scenario "The session's own name is the title the list shows"
   */
  it("reads one trailing ninety-day page and carries all public session facts", async () => {
    const sessions = new TestSessions();
    sessions.rows = [
      session({
        sessionId: "session-a",
        startedAtMs: TEST_NOW_MS - 5 * HOUR_MS,
        lastEventOccurredAt: TEST_NOW_MS - 4 * HOUR_MS,
        repositoryOwner: "acme",
        repositoryName: "widgets",
        gitBranch: "feat/two",
        gitBranches: ["feat/one", "feat/two"],
        title: "Add the sessions screen",
        agentVersion: "2.0.0",
        peakContextTokens: 180_000,
        compactions: 2,
        compactionTokensBefore: 170_000,
        compactionTokensAfter: 40_000,
        cacheRebuildCount: 3,
        largestCacheRebuildTokens: 90_000,
        activeTimeCliSec: 1_800,
        blockedOnUserMs: 600_000,
        inputTokens: 1_000,
        outputTokens: 2_000,
        cacheReadTokens: 3_000,
        cacheCreationTokens: 4_000,
        costUsd: 12.5,
        models: ["claude-fable-5"],
      }),
      session({
        sessionId: "session-b",
        startedAtMs: TEST_NOW_MS - 6 * HOUR_MS,
        repositoryOwner: "",
        repositoryName: "",
        gitBranch: "",
        title: "",
      }),
    ];
    const service = serviceWith({ sessions });

    const rows = await service.listForProject({
      projectId: PROJECT,
      authorization: ownProof({ projectId: PROJECT }),
    });

    expect(sessions.fencedInputs).toEqual([
      {
        authorization: expect.anything(),
        fromMs: TEST_NOW_MS - SESSIONS_LIST_WINDOW_MS,
        toMs: TEST_NOW_MS,
        limit: SESSIONS_LIST_LIMIT,
      },
    ]);
    expect(rows[0]).toMatchObject({
      sessionId: "session-a",
      title: "Add the sessions screen",
      agent: "claude_code",
      agentVersion: "2.0.0",
      repositoryHost: "github.com",
      repositoryOwner: "acme",
      repositoryName: "widgets",
      gitBranch: "feat/two",
      gitBranches: ["feat/one", "feat/two"],
      startedAtMs: TEST_NOW_MS - 5 * HOUR_MS,
      lastEventOccurredAtMs: TEST_NOW_MS - 4 * HOUR_MS,
      peakContextTokens: 180_000,
      compactions: 2,
      compactionTokensBefore: 170_000,
      compactionTokensAfter: 40_000,
      cacheRebuildCount: 3,
      largestCacheRebuildTokens: 90_000,
      activeTimeCliSec: 1_800,
      blockedOnUserMs: 600_000,
      inputTokens: 1_000,
      outputTokens: 2_000,
      cacheReadTokens: 3_000,
      cacheCreationTokens: 4_000,
      costUsd: 12.5,
      models: ["claude-fable-5"],
      pullRequests: [],
    });
    expect(rows[1]).toMatchObject({ title: null, gitBranches: [], pullRequests: [] });
  });

  /**
   * @scenario "A session that worked on two branches lists both of their pull requests"
   * @scenario "The pull requests of a whole page are looked up in one call"
   * @scenario "A session recorded before branches were remembered falls back to its last branch"
   */
  it("looks up each distinct branch once, links every driven branch in number order, and falls back to the last branch", async () => {
    const sessions = new TestSessions();
    sessions.rows = [
      session({
        sessionId: "session-a",
        repositoryOwner: "acme",
        repositoryName: "widgets",
        gitBranch: "feat/two",
        gitBranches: ["feat/one", "feat/two"],
      }),
      session({
        sessionId: "session-b",
        repositoryOwner: "acme",
        repositoryName: "widgets",
        gitBranch: "feat/one",
        gitBranches: [],
      }),
      session({
        sessionId: "session-c",
        repositoryOwner: "acme",
        repositoryName: "gadgets",
        gitBranch: "fix/crash",
        gitBranches: ["fix/crash"],
      }),
    ];
    const github = new TestGithubService();
    github.pullRequests = [
      pullRequest({
        repositoryFullName: "acme/widgets",
        headBranch: "feat/two",
        prNumber: 42,
      }),
      pullRequest({
        repositoryFullName: "acme/widgets",
        headBranch: "feat/one",
        prNumber: 11,
      }),
    ];
    const service = serviceWith({ sessions, github });

    const rows = await service.listForProject({
      projectId: PROJECT,
      authorization: ownProof({ projectId: PROJECT }),
    });

    expect(github.branchLookupInputs).toEqual([
      {
        organizationId: "organization-1",
        keys: [
          {
            repositoryHost: "github.com",
            repositoryFullName: "acme/widgets",
            headBranch: "feat/one",
          },
          {
            repositoryHost: "github.com",
            repositoryFullName: "acme/widgets",
            headBranch: "feat/two",
          },
          {
            repositoryHost: "github.com",
            repositoryFullName: "acme/gadgets",
            headBranch: "fix/crash",
          },
        ],
      },
    ]);
    expect(rows[0]?.pullRequests.map((row) => row.number)).toEqual([11, 42]);
    expect(rows[1]).toMatchObject({
      gitBranches: ["feat/one"],
      pullRequests: [{ number: 11 }],
    });
  });

  it("uses pull-request tenure rather than assigning a session to every historical pull request", async () => {
    const sessions = new TestSessions();
    sessions.rows = [
      session({
        repositoryOwner: "acme",
        repositoryName: "widgets",
        gitBranch: "feat/one",
        gitBranches: ["feat/one"],
        startedAtMs: TEST_NOW_MS - 2 * HOUR_MS,
      }),
    ];
    const github = new TestGithubService();
    github.pullRequests = [
      pullRequest({
        repositoryFullName: "acme/widgets",
        headBranch: "feat/one",
        prNumber: 5,
        prCreatedAt: new Date(TEST_NOW_MS - 40 * HOUR_MS),
        prClosedAt: new Date(TEST_NOW_MS - 30 * HOUR_MS),
        prMergedAt: new Date(TEST_NOW_MS - 30 * HOUR_MS),
      }),
      pullRequest({
        repositoryFullName: "acme/widgets",
        headBranch: "feat/one",
        prNumber: 9,
        prCreatedAt: new Date(TEST_NOW_MS - 3 * HOUR_MS),
      }),
    ];
    const service = serviceWith({ sessions, github });

    const [row] = await service.listForProject({
      projectId: PROJECT,
      authorization: ownProof({ projectId: PROJECT }),
    });

    expect(row?.pullRequests.map((pr) => pr.number)).toEqual([9]);
  });

  /** @scenario "A workspace whose organization has no GitHub connection still lists its sessions" */
  it("keeps session rows when the project has no organization", async () => {
    const sessions = new TestSessions();
    sessions.rows = [session({ repositoryOwner: "acme", repositoryName: "widgets" })];
    const projects = createTestProjects();
    projects.teamProject = null;
    const service = serviceWith({ sessions, projects });

    const rows = await service.listForProject({
      projectId: PROJECT,
      authorization: ownProof({ projectId: PROJECT }),
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]?.pullRequests).toEqual([]);
  });

  it("keeps session rows when GitHub enrichment fails", async () => {
    const sessions = new TestSessions();
    sessions.rows = [
      session({
        repositoryOwner: "acme",
        repositoryName: "widgets",
        gitBranch: "feature",
      }),
    ];
    const github = new TestGithubService();
    github.mappingError = new Error("GitHub unavailable");
    const service = serviceWith({ sessions, github });

    const rows = await service.listForProject({
      projectId: PROJECT,
      authorization: ownProof({ projectId: PROJECT }),
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]?.pullRequests).toEqual([]);
  });

  it("does not ask GitHub when no session names a repository", async () => {
    const sessions = new TestSessions();
    sessions.rows = [session({ repositoryOwner: "", repositoryName: "", gitBranch: "" })];
    const github = new TestGithubService();
    const service = serviceWith({ sessions, github });

    await service.listForProject({
      projectId: PROJECT,
      authorization: ownProof({ projectId: PROJECT }),
    });

    expect(github.branchLookupInputs).toEqual([]);
  });

  it("links trace sessions through the canonical service", async () => {
    const github = new TestGithubService();
    github.pullRequests = [
      pullRequest({
        repositoryHost: "github.com",
        repositoryFullName: "acme/widgets",
        headBranch: "feat/linkage",
        prNumber: 7,
        htmlUrl: "https://github.com/acme/widgets/pull/7",
        title: "Link sessions to pull requests",
        prCreatedAt: new Date(TEST_NOW_MS - HOUR_MS),
      }),
    ];
    const service = serviceWith({ sessions: new TestSessions(), github });

    const links = await service.linkTraceSessionsToPullRequests({
      organizationId: "organization-1",
      sessions: [
        {
          sessionId: "session-a",
          startedAtMs: TEST_NOW_MS,
          repositoryHost: "GitHub.com",
          repositoryOwner: "ACME",
          repositoryName: "Widgets",
          gitBranch: "feat/linkage",
        },
      ],
    });

    expect(github.branchLookupInputs).toEqual([
      {
        organizationId: "organization-1",
        keys: [
          {
            repositoryHost: "github.com",
            repositoryFullName: "acme/widgets",
            headBranch: "feat/linkage",
          },
        ],
      },
    ]);
    expect(links).toEqual([
      {
        sessionId: "session-a",
        pullRequest: {
          number: 7,
          htmlUrl: "https://github.com/acme/widgets/pull/7",
          title: "Link sessions to pull requests",
        },
      },
    ]);
  });

  describe("given a personal workspace with coding-agent sessions", () => {
    /** @scenario "The list answers with the sessions of the last ninety days" */
    it("asks for the trailing ninety days, one page at most", async () => {
      const sessions = new TestSessions();
      sessions.rows = [session()];
      const service = serviceWith({ sessions });

      await service.listForProject({
        projectId: PROJECT,
        authorization: ownProof({ projectId: PROJECT }),
      });

      expect(sessions.fencedInputs).toEqual([
        {
          authorization: expect.anything(),
          fromMs: TEST_NOW_MS - SESSIONS_LIST_WINDOW_MS,
          toMs: TEST_NOW_MS,
          limit: SESSIONS_LIST_LIMIT,
        },
      ]);
      expect(SESSIONS_LIST_WINDOW_MS).toBe(90 * 24 * HOUR_MS);
    });

    /** @scenario "A row carries what a session cost in context, not only in tokens" */
    it("carries the context economics, the time split and the totals", async () => {
      const sessions = new TestSessions();
      sessions.rows = [
        session({
          peakContextTokens: 180_000,
          compactions: 2,
          compactionTokensBefore: 170_000,
          compactionTokensAfter: 40_000,
          cacheRebuildCount: 3,
          largestCacheRebuildTokens: 90_000,
          activeTimeCliSec: 1_800,
          blockedOnUserMs: 600_000,
          inputTokens: 1_000,
          outputTokens: 2_000,
          cacheReadTokens: 3_000,
          cacheCreationTokens: 4_000,
          costUsd: 12.5,
          models: ["claude-fable-5"],
          agentVersion: "2.0.0",
        }),
      ];
      const service = serviceWith({ sessions });

      const [row] = await service.listForProject({
        projectId: PROJECT,
        authorization: ownProof({ projectId: PROJECT }),
      });

      expect(row).toMatchObject({
        agentVersion: "2.0.0",
        peakContextTokens: 180_000,
        compactions: 2,
        compactionTokensBefore: 170_000,
        compactionTokensAfter: 40_000,
        cacheRebuildCount: 3,
        largestCacheRebuildTokens: 90_000,
        activeTimeCliSec: 1_800,
        blockedOnUserMs: 600_000,
        inputTokens: 1_000,
        outputTokens: 2_000,
        cacheReadTokens: 3_000,
        cacheCreationTokens: 4_000,
        costUsd: 12.5,
        models: ["claude-fable-5"],
      });
    });

    /** @scenario "A row is named by the title the session generated" */
    it("names a row by its title, and says so when there is none", async () => {
      const sessions = new TestSessions();
      sessions.rows = [
        session({ title: "Add the sessions screen" }),
        session({ sessionId: "session-b", title: "" }),
      ];
      const service = serviceWith({ sessions });

      const rows = await service.listForProject({
        projectId: PROJECT,
        authorization: ownProof({ projectId: PROJECT }),
      });

      expect(rows[0]?.title).toBe("Add the sessions screen");
      // Nothing to show reads as nothing, never as an empty string, so the
      // page renders its own words for an untitled session.
      expect(rows[1]?.title).toBeNull();
    });

    /** @scenario "The session's own name is the title the list shows" */
    it("shows the one Title column the fold already resolved", async () => {
      const sessions = new TestSessions();
      sessions.rows = [
        session({ title: "pr-reviewer", titleSource: "name" }),
        session({ sessionId: "session-b", title: "", titleSource: "" }),
      ];
      const service = serviceWith({ sessions });

      const rows = await service.listForProject({
        projectId: PROJECT,
        authorization: ownProof({ projectId: PROJECT }),
      });

      expect(rows[0]?.title).toBe("pr-reviewer");
      expect(rows[1]?.title).toBeNull();
    });
  });

  describe("when a session drove more than one branch", () => {
    /** @scenario "A session that worked on two branches lists both of their pull requests" */
    it("lists a pull request per branch, by number ascending", async () => {
      const sessions = new TestSessions();
      sessions.rows = [
        session({
          repositoryOwner: "acme",
          repositoryName: "widgets",
          gitBranch: "feat/two",
          gitBranches: ["feat/one", "feat/two"],
        }),
      ];
      const github = new TestGithubService();
      github.pullRequests = [
        pullRequest({ repositoryFullName: "acme/widgets", headBranch: "feat/two", prNumber: 42 }),
        pullRequest({ repositoryFullName: "acme/widgets", headBranch: "feat/one", prNumber: 11 }),
      ];
      const service = serviceWith({ sessions, github });

      const [row] = await service.listForProject({
        projectId: PROJECT,
        authorization: ownProof({ projectId: PROJECT }),
      });

      expect(row?.pullRequests.map((pull) => pull.number)).toEqual([11, 42]);
    });

    /** @scenario "The pull requests of a whole page are looked up in one call" */
    it("looks the whole page up once, on its distinct branch keys", async () => {
      const sessions = new TestSessions();
      sessions.rows = [
        session({
          sessionId: "session-a",
          repositoryOwner: "acme",
          repositoryName: "widgets",
          gitBranch: "feat/two",
          gitBranches: ["feat/one", "feat/two"],
        }),
        session({
          sessionId: "session-b",
          repositoryOwner: "acme",
          repositoryName: "widgets",
          gitBranch: "feat/two",
          gitBranches: ["feat/one", "feat/two"],
        }),
        session({
          sessionId: "session-c",
          repositoryOwner: "acme",
          repositoryName: "gadgets",
          gitBranch: "fix/crash",
          gitBranches: ["fix/crash"],
        }),
      ];
      const github = new TestGithubService();
      const service = serviceWith({ sessions, github });

      await service.listForProject({
        projectId: PROJECT,
        authorization: ownProof({ projectId: PROJECT }),
      });

      expect(github.branchLookupInputs).toHaveLength(1);
      // Two sessions sharing a repository and branches ask once for each, and
      // the third repository joins the same call.
      expect(github.branchLookupInputs[0]?.keys).toEqual([
        {
          repositoryHost: "github.com",
          repositoryFullName: "acme/widgets",
          headBranch: "feat/one",
        },
        {
          repositoryHost: "github.com",
          repositoryFullName: "acme/widgets",
          headBranch: "feat/two",
        },
        {
          repositoryHost: "github.com",
          repositoryFullName: "acme/gadgets",
          headBranch: "fix/crash",
        },
      ]);
    });

    // A branch that hosted a merged pull request and later another one is the
    // reason the tenure rule exists: a session belongs to the era it ran in,
    // never to every pull request the branch ever had.
    it("takes the pull request whose era the session ran in", async () => {
      const sessions = new TestSessions();
      sessions.rows = [
        session({
          repositoryOwner: "acme",
          repositoryName: "widgets",
          gitBranch: "feat/one",
          gitBranches: ["feat/one"],
          startedAtMs: TEST_NOW_MS - 2 * HOUR_MS,
        }),
      ];
      const github = new TestGithubService();
      github.pullRequests = [
        pullRequest({
          repositoryFullName: "acme/widgets",
          headBranch: "feat/one",
          prNumber: 5,
          prCreatedAt: new Date(TEST_NOW_MS - 40 * HOUR_MS),
          prClosedAt: new Date(TEST_NOW_MS - 30 * HOUR_MS),
          prMergedAt: new Date(TEST_NOW_MS - 30 * HOUR_MS),
        }),
        pullRequest({
          repositoryFullName: "acme/widgets",
          headBranch: "feat/one",
          prNumber: 9,
          prCreatedAt: new Date(TEST_NOW_MS - 3 * HOUR_MS),
        }),
      ];
      const service = serviceWith({ sessions, github });

      const [row] = await service.listForProject({
        projectId: PROJECT,
        authorization: ownProof({ projectId: PROJECT }),
      });

      expect(row?.pullRequests.map((pull) => pull.number)).toEqual([9]);
    });

    /** @scenario "A session recorded before branches were remembered falls back to its last branch" */
    it("finds the pull requests of a row that has only its last branch", async () => {
      const sessions = new TestSessions();
      sessions.rows = [
        session({
          repositoryOwner: "acme",
          repositoryName: "widgets",
          gitBranches: [],
          gitBranch: "feat/one",
        }),
      ];
      const github = new TestGithubService();
      github.pullRequests = [
        pullRequest({ repositoryFullName: "acme/widgets", headBranch: "feat/one", prNumber: 11 }),
      ];
      const service = serviceWith({ sessions, github });

      const [row] = await service.listForProject({
        projectId: PROJECT,
        authorization: ownProof({ projectId: PROJECT }),
      });

      expect(github.branchLookupInputs[0]?.keys).toEqual([
        {
          repositoryHost: "github.com",
          repositoryFullName: "acme/widgets",
          headBranch: "feat/one",
        },
      ]);
      expect(row?.pullRequests.map((pull) => pull.number)).toEqual([11]);
      // The row answers with the one branch it does know about, so the page
      // never shows a session as having driven nothing.
      expect(row?.gitBranches).toEqual(["feat/one"]);
    });
  });

  describe("when the join cannot answer", () => {
    /** @scenario "A workspace whose organization has no GitHub connection still lists its sessions" */
    it("lists every session with no pull requests", async () => {
      const sessions = new TestSessions();
      sessions.rows = [session({ repositoryOwner: "acme", repositoryName: "widgets" })];
      const projects = createTestProjects();
      projects.teamProject = null;
      const github = new TestGithubService();
      const service = serviceWith({ sessions, projects, github });

      const rows = await service.listForProject({
        projectId: PROJECT,
        authorization: ownProof({ projectId: PROJECT }),
      });

      expect(rows).toHaveLength(1);
      expect(rows[0]?.pullRequests).toEqual([]);
      expect(github.branchLookupInputs).toEqual([]);
    });

    it("lists the sessions anyway when the lookup fails", async () => {
      const sessions = new TestSessions();
      sessions.rows = [session({ repositoryOwner: "acme", repositoryName: "widgets" })];
      const github = new TestGithubService();
      github.mappingError = new Error("mapping unavailable");
      const service = serviceWith({ sessions, github });

      const rows = await service.listForProject({
        projectId: PROJECT,
        authorization: ownProof({ projectId: PROJECT }),
      });

      expect(rows).toHaveLength(1);
      expect(rows[0]?.pullRequests).toEqual([]);
    });

    it("asks nothing when no session names a repository", async () => {
      const sessions = new TestSessions();
      sessions.rows = [
        session({ repositoryOwner: "", repositoryName: "", gitBranch: "", gitBranches: [] }),
      ];
      const github = new TestGithubService();
      const service = serviceWith({ sessions, github });

      const rows = await service.listForProject({
        projectId: PROJECT,
        authorization: ownProof({ projectId: PROJECT }),
      });

      expect(rows[0]?.pullRequests).toEqual([]);
      expect(github.branchLookupInputs).toEqual([]);
    });
  });

  describe("given an aggregate reading two members through shared grants", () => {
    /**
     * @see specs/governance/aggregate-project.feature
     * @scenario "The aggregate's Sessions page lists its members' sessions under their windows"
     */
    it("lists both members' sessions newest first, none before a grant's start", async () => {
      const sessions = new TestSessions();
      sessions.recentRowsByTenant.set("member-a", [
        session({
          tenantId: "member-a",
          sessionId: "a-old",
          startedAtMs: TEST_NOW_MS - 9 * HOUR_MS,
        }),
        session({
          tenantId: "member-a",
          sessionId: "a-new",
          startedAtMs: TEST_NOW_MS - 1 * HOUR_MS,
        }),
      ]);
      sessions.recentRowsByTenant.set("member-b", [
        session({
          tenantId: "member-b",
          sessionId: "b-before",
          startedAtMs: TEST_NOW_MS - 6 * HOUR_MS,
        }),
        session({
          tenantId: "member-b",
          sessionId: "b-after",
          startedAtMs: TEST_NOW_MS - 2 * HOUR_MS,
        }),
      ]);
      const service = serviceWith({ sessions });

      const rows = await service.listForProject({
        projectId: "aggregate",
        authorization: aggregateProof({
          projectId: "aggregate",
          members: [
            { projectId: "member-a", from: 0 },
            { projectId: "member-b", from: TEST_NOW_MS - 4 * HOUR_MS },
          ],
        }),
      });

      expect(rows.map((row) => row.sessionId)).toEqual(["a-new", "b-after", "a-old"]);
    });

    /**
     * @see specs/governance/aggregate-project.feature
     * @scenario "Two member projects' sessions that share an id stay two rows on the aggregate's Sessions page"
     */
    it("keeps the same session id from two members as two rows, each with its own project and pull requests", async () => {
      const sessions = new TestSessions();
      sessions.recentRowsByTenant.set("member-a", [
        session({
          tenantId: "member-a",
          sessionId: "shared",
          startedAtMs: TEST_NOW_MS - 1 * HOUR_MS,
          repositoryOwner: "acme",
          repositoryName: "widgets",
          gitBranch: "feat/a",
          gitBranches: ["feat/a"],
          costUsd: 1.5,
        }),
      ]);
      sessions.recentRowsByTenant.set("member-b", [
        session({
          tenantId: "member-b",
          sessionId: "shared",
          startedAtMs: TEST_NOW_MS - 2 * HOUR_MS,
          repositoryOwner: "acme",
          repositoryName: "gadgets",
          gitBranch: "feat/b",
          gitBranches: ["feat/b"],
          costUsd: 7.25,
        }),
      ]);
      const github = new TestGithubService();
      github.pullRequests = [
        pullRequest({ repositoryFullName: "acme/widgets", headBranch: "feat/a", prNumber: 11 }),
        pullRequest({ repositoryFullName: "acme/gadgets", headBranch: "feat/b", prNumber: 22 }),
      ];
      const projects = createTestProjects();
      projects.projectNames.set("member-a", "Alice's workspace");
      projects.projectNames.set("member-b", "Bob's workspace");
      const service = serviceWith({ sessions, github, projects });

      const rows = await service.listForProject({
        projectId: "aggregate",
        authorization: aggregateProof({
          projectId: "aggregate",
          members: [
            { projectId: "member-a", from: 0 },
            { projectId: "member-b", from: 0 },
          ],
        }),
      });

      expect(
        rows.map((row) => ({
          tenantId: row.tenantId,
          projectName: row.projectName,
          sessionId: row.sessionId,
          repositoryName: row.repositoryName,
          costUsd: row.costUsd,
          pullRequests: row.pullRequests.map((pull) => pull.number),
        })),
      ).toEqual([
        {
          tenantId: "member-a",
          projectName: "Alice's workspace",
          sessionId: "shared",
          repositoryName: "widgets",
          costUsd: 1.5,
          pullRequests: [11],
        },
        {
          tenantId: "member-b",
          projectName: "Bob's workspace",
          sessionId: "shared",
          repositoryName: "gadgets",
          costUsd: 7.25,
          pullRequests: [22],
        },
      ]);
      // One name lookup for the page, over each member once.
      expect(projects.nameLookups).toEqual([{ projectIds: ["member-a", "member-b"] }]);
    });

    /**
     * @see specs/governance/aggregate-project.feature
     * @scenario "A member project the name lookup cannot find is named by its id"
     */
    it("names a member by its id when the lookup has no name for it", async () => {
      const sessions = new TestSessions();
      sessions.recentRowsByTenant.set("member-a", [
        session({ tenantId: "member-a", sessionId: "a-1" }),
      ]);
      const projects = createTestProjects();
      const service = serviceWith({ sessions, projects });

      const rows = await service.listForProject({
        projectId: "aggregate",
        authorization: aggregateProof({
          projectId: "aggregate",
          members: [{ projectId: "member-a", from: 0 }],
        }),
      });

      expect(rows.map((row) => [row.tenantId, row.projectName])).toEqual([
        ["member-a", "member-a"],
      ]);
    });
  });
});
