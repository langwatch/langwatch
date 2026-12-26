/**
 * @unit
 * The pull request page lists a session whose subagent's work was stamped on its repository,
 * though the session's own row lives in another repository.
 * @see specs/coding-agent/pull-request-linkage.feature
 */
import { describe, expect, it } from "vitest";

import {
  TEST_NOW_MS,
  TestBillingPolicy,
  TestClock,
  TestEvents,
  TestGithubService,
  TestMetricSeries,
  TestTraceSessions,
  createTestProjects,
  cumulativeMetricsFixture,
  pullRequest,
  session,
  storedTracesFixture,
} from "../../../../__tests__/fixtures/coding-agent.fixture.ts";
import { MemoryCodingAgentSessionRepository } from "../../../../repositories/memory/memory.coding-agent-session.repository.ts";
import { MemoryCodingAgentDatabase } from "../../../../repositories/memory/memory.coding-agent.database.ts";
import { CodingAgentFeatureService } from "../../../../services/coding-agent.service.ts";
import { ModelCatalogCostEstimatorService } from "../../../../services/model-catalog-cost-estimator.service.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const WIDGETS = {
  repositoryHost: "github.com",
  repositoryOwner: "acme",
  repositoryName: "widgets",
};
const GADGETS = {
  repositoryHost: "github.com",
  repositoryOwner: "acme",
  repositoryName: "gadgets",
};

/** A Claude Code session in acme/widgets whose subagent declared feat/sub in acme/gadgets. */
function subagentSession() {
  return session({
    tenantId: "project-1",
    sessionId: "with-subagent",
    agent: "claude_code",
    startedAtMs: TEST_NOW_MS - 2 * DAY_MS,
    lastEventOccurredAt: TEST_NOW_MS - DAY_MS,
    ...WIDGETS,
    gitBranch: "main",
    gitBranches: ["main", "feat/sub"],
    gitBranchRepositories: [
      { ...WIDGETS, branch: "main" },
      { ...GADGETS, branch: "feat/sub" },
    ],
    inputTokens: 100,
    outputTokens: 50,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    costUsd: 3,
    usageByContext: [],
    title: "Subagent work",
  });
}

async function readGadgetsPage({ stamped }: { stamped: boolean }) {
  const memory = MemoryCodingAgentDatabase.create();
  const sessions = MemoryCodingAgentSessionRepository.create(memory);
  await sessions.upsert(subagentSession(), 30, []);
  const events = new TestEvents();
  // What the subagent's model calls left behind: unstamped rows, or rows stamped on gadgets.
  const stamp = stamped
    ? { ...GADGETS, branch: "feat/sub" }
    : { repositoryHost: "", repositoryOwner: "", repositoryName: "", branch: "" };
  events.modelTotals = [
    {
      tenantId: "project-1",
      sessionId: "with-subagent",
      model: "claude-sonnet",
      ...stamp,
      inputTokens: 100,
      outputTokens: 50,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      costUsd: 3,
    },
  ];
  events.stampedSessions = stamped ? [{ tenantId: "project-1", sessionId: "with-subagent" }] : [];
  const github = new TestGithubService();
  github.pullRequests = [
    pullRequest({
      repositoryFullName: "acme/gadgets",
      headBranch: "feat/sub",
      prNumber: 7,
      htmlUrl: "https://github.com/acme/gadgets/pull/7",
      prCreatedAt: new Date(TEST_NOW_MS - DAY_MS),
    }),
  ];
  const service = CodingAgentFeatureService.create({
    sessions,
    traceSessions: new TestTraceSessions(),
    cumulativeMetrics: cumulativeMetricsFixture(),
    storedTraces: storedTracesFixture(),
    metricSeries: new TestMetricSeries(),
    sessionEvents: events,
    github,
    projects: createTestProjects(),
    billing: new TestBillingPolicy(),
    clock: new TestClock(),
    modelProviders: ModelCatalogCostEstimatorService.create(),
  });

  return service.getPullRequestDetail({
    organizationId: "organization-1",
    repositoryHost: "github.com",
    repositoryFullName: "acme/gadgets",
    prNumber: 7,
    permittedProjectIds: ["project-1"],
    costProjectIds: ["project-1"],
    projects: {
      "project-1": { slug: "personal", contributorLabel: "Ada", isLinkable: false },
    },
  });
}

describe("Coding Agent pull request detail", () => {
  describe("given a session in acme/widgets whose subagent declared feat/sub in acme/gadgets", () => {
    describe("when its subagent's calls were stamped on acme/gadgets", () => {
      /** @scenario "A pull request lists a subagent's session from another repository" */
      it("lists the session on the gadgets pull request", async () => {
        const detail = await readGadgetsPage({ stamped: true });
        expect(detail.sessions.map((row) => row.sessionId)).toEqual(["with-subagent"]);
      });
    });

    describe("when its subagent's calls carry no stamp", () => {
      /** @scenario "A subagent's unstamped work stays with the session's own repository" */
      it("leaves the session off the gadgets pull request", async () => {
        const detail = await readGadgetsPage({ stamped: false });
        expect(detail.sessions).toEqual([]);
      });
    });
  });
});
