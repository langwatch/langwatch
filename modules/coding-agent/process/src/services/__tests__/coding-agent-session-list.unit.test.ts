import type {
  CodingAgentSession,
  CodingAgentSessionEventRecord,
  CodingAgentSessionMetricSeriesRecord,
} from "@langwatch/coding-agent-contract";
import { describe, expect, it, onTestFinished, vi } from "vitest";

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
  cumulativeMetricsFixture,
  storedTracesFixture,
  TestTraceSessions,
  aggregateProof,
  ownProof,
  pullRequest,
  session,
  sessionEventRecord,
} from "../../__tests__/fixtures/coding-agent.fixture.ts";
import { installMetrics } from "../../__tests__/fixtures/installed-metrics.fixture.ts";
import { SESSIONS_LIST_LIMIT } from "../../features/pull-requests/services/coding-agent-pull-request-read.service.ts";
import { MemoryCodingAgentRepositories } from "../../repositories/memory/memory.coding-agent.repositories.ts";
import type { CodingAgentCumulativeMetrics } from "../coding-agent-session-period-usage.service.ts";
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
    cumulativeMetrics: cumulativeMetricsFixture(),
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

/** The read service over the memory session, event and metric stores. */
async function listOver(input: {
  sessions: CodingAgentSession[];
  cumulativeMetrics?: CodingAgentCumulativeMetrics;
}) {
  const { sessions, traceSessions, sessionEvents, metricSeries } =
    MemoryCodingAgentRepositories.create();
  for (const row of input.sessions) await sessions.upsert(row, 30, []);
  const service = CodingAgentFeatureService.create({
    sessions,
    traceSessions,
    cumulativeMetrics: input.cumulativeMetrics ?? cumulativeMetricsFixture(),
    storedTraces: storedTracesFixture(),
    metricSeries,
    sessionEvents,
    github: new TestGithubService(),
    projects: createTestProjects(),
    billing: new TestBillingPolicy(),
    clock: new TestClock(),
    modelProviders: ModelCatalogCostEstimatorService.create(),
  });
  const list = async (usageWindow?: { fromMs: number; toMs: number }) => {
    const rows = await service.listForProject({
      projectId: PROJECT,
      usageWindow,
      authorization: ownProof({ projectId: PROJECT }),
    });
    return new Map(rows.map((row) => [row.sessionId, row]));
  };
  return { list, sessionEvents, metricSeries };
}

describe("Coding Agent sessions list for a picked period", () => {
  const window = { fromMs: TEST_NOW_MS - 7 * 24 * HOUR_MS, toMs: TEST_NOW_MS };
  const BEFORE_MS = window.fromMs - HOUR_MS;
  const INSIDE_MS = window.fromMs + HOUR_MS;
  const AFTER_MS = window.toMs + HOUR_MS;

  function longRunningSessions() {
    return [
      session({
        tenantId: PROJECT,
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
        tenantId: PROJECT,
        sessionId: "quiet-agent",
        startedAtMs: TEST_NOW_MS - 30 * 24 * HOUR_MS,
        lastEventOccurredAt: TEST_NOW_MS - 2 * HOUR_MS,
        inputTokens: 5_000,
        outputTokens: 6_000,
        costUsd: 3,
      }),
    ];
  }

  function oneSession(sessionId: string) {
    return [
      session({
        tenantId: PROJECT,
        sessionId,
        startedAtMs: TEST_NOW_MS - 30 * 24 * HOUR_MS,
        lastEventOccurredAt: TEST_NOW_MS - HOUR_MS,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheCreationTokens: 0,
        costUsd: 0,
      }),
    ];
  }

  function modelCall(over: Partial<CodingAgentSessionEventRecord>) {
    return sessionEventRecord({
      tenantId: PROJECT,
      recordId: `call-${over.sessionId}-${over.timeUnixMs}-${over.model}`,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      costUsd: 0,
      ...over,
    });
  }

  function metric(over: Partial<CodingAgentSessionMetricSeriesRecord> & { seriesId: string }) {
    return {
      tenantId: PROJECT,
      sessionId: "metric-only",
      metricName: "claude_code.token.usage",
      metricUnit: "tokens",
      agent: "claude_code",
      attributes: { type: "input" },
      value: 0,
      dataPointCount: 1,
      asOfUnixMs: INSIDE_MS,
      ...over,
    };
  }

  /**
   * @scenario "A row's totals count only the model calls inside the picked period"
   * @scenario "A session with no model call inside the picked period reads zero"
   */
  it("sums each row's model calls inside the period in one read", async () => {
    const { list, sessionEvents } = await listOver({ sessions: longRunningSessions() });
    await sessionEvents.ensure(
      [
        modelCall({
          sessionId: "content-agent",
          timeUnixMs: BEFORE_MS,
          inputTokens: 9,
          costUsd: 9,
        }),
        modelCall({ sessionId: "content-agent", timeUnixMs: AFTER_MS, inputTokens: 9, costUsd: 9 }),
        modelCall({ sessionId: "quiet-agent", timeUnixMs: BEFORE_MS, inputTokens: 9, costUsd: 9 }),
        modelCall({
          sessionId: "content-agent",
          timeUnixMs: INSIDE_MS,
          model: "claude-opus-5-5",
          inputTokens: 400_000,
          outputTokens: 300_000_000,
          cacheReadTokens: 780_000_000,
          cacheCreationTokens: 50_000_000,
          costUsd: 700,
        }),
        modelCall({
          sessionId: "content-agent",
          timeUnixMs: INSIDE_MS,
          model: "claude-sonnet-5",
          inputTokens: 100_000,
          cacheReadTokens: 2_000_000,
          costUsd: 77,
        }),
      ],
      30,
    );
    const reads = vi.spyOn(sessionEvents, "sumTokensByModelPerSession");

    const rows = await list(window);

    expect(reads).toHaveBeenCalledOnce();
    expect(rows.get("content-agent")).toMatchObject({
      inputTokens: 500_000,
      outputTokens: 300_000_000,
      cacheReadTokens: 782_000_000,
      cacheCreationTokens: 50_000_000,
      costUsd: 777,
    });
    expect(rows.get("quiet-agent")).toMatchObject({
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      costUsd: 0,
    });
  });

  /** @scenario "A session reported only through metrics keeps its usage for the picked period" */
  it("fills a metric-only session from its metrics inside the exact period", async () => {
    const { list, metricSeries } = await listOver({ sessions: oneSession("metric-only") });
    await metricSeries.ensure(
      [
        metric({ seriesId: "before", value: 500, asOfUnixMs: BEFORE_MS }),
        metric({ seriesId: "inside-1", value: 1_000 }),
        metric({ seriesId: "inside-2", value: 200 }),
        metric({ seriesId: "after", value: 700, asOfUnixMs: AFTER_MS }),
      ],
      30,
    );

    const rows = await list(window);

    expect(rows.get("metric-only")).toMatchObject({ inputTokens: 1_200 });
  });

  /** @scenario "A cumulative metric counts only what it grew by inside the picked period" */
  it("shows what a running total grew by, not the total itself", async () => {
    const { metrics, recordRunningCost, stop } = await installMetrics();
    onTestFinished(stop);
    const seriesId = await recordRunningCost({
      tenantId: PROJECT,
      sessionId: "metric-only",
      totals: [
        { atMs: TEST_NOW_MS - 30 * 24 * HOUR_MS, costUsd: 60 },
        { atMs: BEFORE_MS, costUsd: 100 },
        { atMs: INSIDE_MS, costUsd: 101 },
        { atMs: INSIDE_MS + HOUR_MS, costUsd: 104 },
        { atMs: AFTER_MS, costUsd: 190 },
      ],
    });
    const { list, metricSeries } = await listOver({
      sessions: oneSession("metric-only"),
      cumulativeMetrics: metrics,
    });
    await metricSeries.ensure(
      [
        metric({ seriesId, metricName: "claude_code.cost.usage", attributes: {}, value: 104 }),
        metric({ seriesId: "delta-tokens", value: 1_200 }),
      ],
      30,
    );

    const rows = await list(window);

    expect(rows.get("metric-only")).toMatchObject({ costUsd: 4, inputTokens: 1_200 });
  });

  /** @scenario "A cost the model calls did not carry is filled from the period's metrics" */
  it("keeps the model calls' tokens and takes a missing cost from the metrics", async () => {
    const { list, sessionEvents, metricSeries } = await listOver({
      sessions: oneSession("uncosted"),
    });
    await sessionEvents.ensure(
      [modelCall({ sessionId: "uncosted", timeUnixMs: INSIDE_MS, inputTokens: 500 })],
      30,
    );
    await metricSeries.ensure(
      [
        metric({
          sessionId: "uncosted",
          seriesId: "cost",
          metricName: "claude_code.cost.usage",
          attributes: {},
          value: 4,
        }),
        metric({ sessionId: "uncosted", seriesId: "tokens", value: 1_200 }),
      ],
      30,
    );

    const rows = await list(window);

    expect(rows.get("uncosted")).toMatchObject({ costUsd: 4, inputTokens: 500 });
  });

  /** @scenario "A failed metrics read for a picked period fails the list" */
  it("fails rather than answering zero when the period's metrics cannot be read", async () => {
    const { list } = await listOver({
      sessions: oneSession("metric-only"),
      cumulativeMetrics: cumulativeMetricsFixture({
        findCumulativeIncreases: () => Promise.reject(new Error("metrics unavailable")),
      }),
    });

    await expect(list(window)).rejects.toThrow("metrics unavailable");
  });

  /** @scenario "Without a picked period a row carries the session's lifetime totals" */
  it("sums the lifetime from the model calls and keeps a stored total above that sum", async () => {
    const { list, sessionEvents } = await listOver({ sessions: longRunningSessions() });
    await sessionEvents.ensure(
      [
        modelCall({ sessionId: "content-agent", timeUnixMs: INSIDE_MS, costUsd: 5 }),
        modelCall({
          sessionId: "quiet-agent",
          timeUnixMs: BEFORE_MS,
          inputTokens: 7_000,
          costUsd: 8,
        }),
        modelCall({
          sessionId: "quiet-agent",
          timeUnixMs: INSIDE_MS,
          inputTokens: 1_000,
          costUsd: 2,
        }),
      ],
      30,
    );
    const rows = await list();

    // Older than its call log: the stored totals stay.
    expect(rows.get("content-agent")).toMatchObject({
      costUsd: 1_199,
      cacheReadTokens: 1_600_000_000,
    });
    // The calls add up to more than the stored row held: the calls win.
    expect(rows.get("quiet-agent")).toMatchObject({
      inputTokens: 8_000,
      outputTokens: 6_000,
      costUsd: 10,
    });
  });

  /** @scenario "A wider period never shows less than a narrower one" */
  it("never shows a session cheaper with no period than for the last thirty days", async () => {
    const thirtyDays = { fromMs: TEST_NOW_MS - 30 * 24 * HOUR_MS, toMs: TEST_NOW_MS };
    const { list, sessionEvents } = await listOver({
      // The stored row folded from spans priced lower than the calls the agent billed.
      sessions: [
        session({
          tenantId: PROJECT,
          sessionId: "hardening",
          startedAtMs: TEST_NOW_MS - 60 * 24 * HOUR_MS,
          lastEventOccurredAt: TEST_NOW_MS - HOUR_MS,
          inputTokens: 1_000,
          outputTokens: 2_000,
          cacheReadTokens: 120_000_000,
          cacheCreationTokens: 3_000_000,
          costUsd: 89.4,
        }),
      ],
    });
    await sessionEvents.ensure(
      [
        modelCall({
          sessionId: "hardening",
          timeUnixMs: TEST_NOW_MS - 45 * 24 * HOUR_MS,
          cacheReadTokens: 2_000_000,
          costUsd: 3.2,
        }),
        modelCall({
          sessionId: "hardening",
          timeUnixMs: TEST_NOW_MS - 2 * HOUR_MS,
          inputTokens: 1_100,
          outputTokens: 2_100,
          cacheReadTokens: 121_000_000,
          cacheCreationTokens: 3_100_000,
          costUsd: 109.36,
        }),
      ],
      30,
    );

    const lifetime = (await list()).get("hardening");
    const recent = (await list(thirtyDays)).get("hardening");

    expect(recent?.costUsd).toBeCloseTo(109.36);
    expect(lifetime?.costUsd).toBeCloseTo(112.56);
    for (const field of [
      "costUsd",
      "inputTokens",
      "outputTokens",
      "cacheReadTokens",
      "cacheCreationTokens",
    ] as const) {
      expect(lifetime?.[field]).toBeGreaterThanOrEqual(recent?.[field] ?? Number.NaN);
    }
  });

  /** @scenario "A wider period never shows less than a narrower one" */
  it("counts a metric-only session's recent metrics with no period, weeks after it started", async () => {
    const thirtyDays = { fromMs: TEST_NOW_MS - 30 * 24 * HOUR_MS, toMs: TEST_NOW_MS };
    const { list, metricSeries } = await listOver({ sessions: oneSession("metric-only") });
    await metricSeries.ensure([metric({ seriesId: "recent", value: 1_200 })], 30);

    const lifetime = (await list()).get("metric-only");
    const recent = (await list(thirtyDays)).get("metric-only");

    expect(recent?.inputTokens).toBe(1_200);
    expect(lifetime?.inputTokens).toBe(1_200);
  });
});

describe("Coding Agent sessions list", () => {
  /**
   * @scenario "With no period picked the list answers every retained session"
   * @scenario "A row carries what a session cost in context, not only in tokens"
   * @scenario "A row is named by the title the session generated"
   * @scenario "The session's own name is the title the list shows"
   */
  it("reads one all-time page and carries all public session facts", async () => {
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
        lastEventOccurredAt: TEST_NOW_MS - 6 * HOUR_MS,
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
    /** @scenario "With no period picked the list answers every retained session" */
    it("lists a session started months ago, and no more sessions than one page holds", async () => {
      const { list } = await listOver({
        sessions: [
          session({
            tenantId: PROJECT,
            sessionId: "months-old",
            startedAtMs: TEST_NOW_MS - 95 * 24 * HOUR_MS,
            lastEventOccurredAt: TEST_NOW_MS - 95 * 24 * HOUR_MS + HOUR_MS,
          }),
          ...Array.from({ length: SESSIONS_LIST_LIMIT }, (_, index) =>
            session({
              tenantId: PROJECT,
              sessionId: `recent-${index}`,
              startedAtMs: TEST_NOW_MS - 2 * HOUR_MS,
              lastEventOccurredAt: TEST_NOW_MS - HOUR_MS - index,
            }),
          ),
        ],
      });

      const rows = await list();

      expect(rows.size).toBe(SESSIONS_LIST_LIMIT);
      expect(rows.has("months-old")).toBe(false);

      const { list: listFew } = await listOver({
        sessions: [
          session({
            tenantId: PROJECT,
            sessionId: "months-old",
            startedAtMs: TEST_NOW_MS - 95 * 24 * HOUR_MS,
            lastEventOccurredAt: TEST_NOW_MS - 95 * 24 * HOUR_MS + HOUR_MS,
          }),
        ],
      });
      expect([...(await listFew()).keys()]).toEqual(["months-old"]);
    });

    /** @scenario "A picked period lists the sessions active inside it" */
    it("lists a session still working that started before the period, not one that stopped before it", async () => {
      const { list } = await listOver({
        sessions: [
          session({
            tenantId: PROJECT,
            sessionId: "still-working",
            startedAtMs: TEST_NOW_MS - 95 * 24 * HOUR_MS,
            lastEventOccurredAt: TEST_NOW_MS - HOUR_MS,
          }),
          session({
            tenantId: PROJECT,
            sessionId: "stopped",
            startedAtMs: TEST_NOW_MS - 20 * 24 * HOUR_MS,
            lastEventOccurredAt: TEST_NOW_MS - 19 * 24 * HOUR_MS,
          }),
        ],
      });

      const lastWeek = await list({ fromMs: TEST_NOW_MS - 7 * 24 * HOUR_MS, toMs: TEST_NOW_MS });
      const allTime = await list();

      expect([...lastWeek.keys()]).toEqual(["still-working"]);
      expect([...allTime.keys()].toSorted()).toEqual(["still-working", "stopped"]);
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
          lastEventOccurredAt: TEST_NOW_MS - 9 * HOUR_MS + 1_000,
        }),
        session({
          tenantId: "member-a",
          sessionId: "a-new",
          startedAtMs: TEST_NOW_MS - 1 * HOUR_MS,
          lastEventOccurredAt: TEST_NOW_MS - 1 * HOUR_MS + 1_000,
        }),
      ]);
      sessions.recentRowsByTenant.set("member-b", [
        session({
          tenantId: "member-b",
          sessionId: "b-before",
          startedAtMs: TEST_NOW_MS - 6 * HOUR_MS,
          lastEventOccurredAt: TEST_NOW_MS - 6 * HOUR_MS + 1_000,
        }),
        session({
          tenantId: "member-b",
          sessionId: "b-after",
          startedAtMs: TEST_NOW_MS - 2 * HOUR_MS,
          lastEventOccurredAt: TEST_NOW_MS - 2 * HOUR_MS + 1_000,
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
