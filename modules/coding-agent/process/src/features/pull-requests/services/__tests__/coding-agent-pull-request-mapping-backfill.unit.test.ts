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
  cumulativeMetricsFixture,
  storedTracesFixture,
  TestTraceSessions,
  session,
} from "../../../../__tests__/fixtures/coding-agent.fixture.ts";
import { CodingAgentFeatureService } from "../../../../services/coding-agent.service.ts";
import { ModelCatalogCostEstimatorService } from "../../../../services/model-catalog-cost-estimator.service.ts";
import {
  PULL_REQUEST_MAPPING_BACKFILL_BRANCH_CAP,
  PULL_REQUEST_MAPPING_BACKFILL_SESSIONS_PER_PROJECT,
  PULL_REQUEST_MAPPING_BACKFILL_WINDOW_MS,
} from "../coding-agent-pull-request-mapping-backfill.service.ts";

function serviceWith(input: {
  sessions: TestSessions;
  github: TestGithubService;
  projects: TestProjects;
}) {
  return CodingAgentFeatureService.create({
    sessions: input.sessions,
    traceSessions: new TestTraceSessions(),
    cumulativeMetrics: cumulativeMetricsFixture(),
    storedTraces: storedTracesFixture(),
    metricSeries: new TestMetricSeries(),
    sessionEvents: new TestEvents(),
    github: input.github,
    projects: input.projects,
    billing: new TestBillingPolicy(),
    clock: new TestClock(),
    modelProviders: ModelCatalogCostEstimatorService.create(),
  });
}

describe("Coding Agent installation backfill", () => {
  /** @scenario "Connecting GitHub backfills recent branches" */
  it("reads each organization project in its bounded recent window and asks GitHub once per canonical branch", async () => {
    const sessions = new TestSessions();
    sessions.recentRowsByTenant.set("project-a", [
      session({
        tenantId: "project-a",
        repositoryHost: "GitHub.COM",
        repositoryOwner: "acme",
        repositoryName: "widgets",
        gitBranch: "feature",
      }),
      session({
        tenantId: "project-a",
        repositoryHost: "github.com",
        repositoryOwner: "ACME",
        repositoryName: "Widgets",
        gitBranch: "feature",
      }),
      session({
        tenantId: "project-a",
        repositoryHost: "github.example.test",
        repositoryOwner: "acme",
        repositoryName: "ignored",
        gitBranch: "feature",
      }),
    ]);
    sessions.recentRowsByTenant.set("project-b", [
      session({
        tenantId: "project-b",
        repositoryHost: "github.com",
        repositoryOwner: "acme",
        repositoryName: "widgets",
        gitBranch: "feature",
      }),
      session({
        tenantId: "project-b",
        repositoryOwner: "",
        repositoryName: "",
        gitBranch: "",
      }),
    ]);
    const projects = createTestProjects();
    projects.projects = [{ id: "project-a" }, { id: "project-b" }];
    const github = new TestGithubService();
    const service = serviceWith({ sessions, projects, github });

    await service.backfillPullRequestMappings({ organizationId: "organization-1" });

    expect(sessions.recentInputs).toEqual([
      {
        tenantId: "project-a",
        fromMs: TEST_NOW_MS - PULL_REQUEST_MAPPING_BACKFILL_WINDOW_MS,
        toMs: TEST_NOW_MS,
        limit: PULL_REQUEST_MAPPING_BACKFILL_SESSIONS_PER_PROJECT,
        shouldIncludeRemoved: true,
      },
      {
        tenantId: "project-b",
        fromMs: TEST_NOW_MS - PULL_REQUEST_MAPPING_BACKFILL_WINDOW_MS,
        toMs: TEST_NOW_MS,
        limit: PULL_REQUEST_MAPPING_BACKFILL_SESSIONS_PER_PROJECT,
        shouldIncludeRemoved: true,
      },
    ]);
    expect(github.mappingRequests).toEqual([
      {
        tenantId: "project-a",
        repositoryHost: "github.com",
        repositoryOwner: "acme",
        repositoryName: "widgets",
        headBranch: "feature",
      },
    ]);
    expect(PULL_REQUEST_MAPPING_BACKFILL_BRANCH_CAP).toBe(500);
  });

  /** @scenario "a completed GitHub installation backfills recent session branches" */
  it("contains a mapping failure so GitHub installation remains non-blocking", async () => {
    const sessions = new TestSessions();
    sessions.rows = [
      session({
        repositoryOwner: "acme",
        repositoryName: "widgets",
        gitBranch: "feature",
      }),
    ];
    const projects = createTestProjects();
    projects.projects = [{ id: "project-1" }];
    const github = new TestGithubService();
    github.mappingError = new Error("GitHub rate limited");
    const service = serviceWith({ sessions, projects, github });

    await expect(
      service.backfillPullRequestMappings({ organizationId: "organization-1" }),
    ).resolves.toBeUndefined();

    expect(github.mappingRequests).toHaveLength(1);
  });

  /** @scenario Connecting GitHub backfills the branches a session's subagents declared */
  it("also maps each branch a subagent declared in another repository", async () => {
    const sessions = new TestSessions();
    sessions.rows = [
      session({
        repositoryOwner: "acme",
        repositoryName: "widgets",
        gitBranch: "main",
        gitBranches: ["main", "feat/subagent-work", "feat/unknown"],
        gitBranchRepositories: [
          {
            repositoryHost: "github.com",
            repositoryOwner: "acme",
            repositoryName: "widgets",
            branch: "main",
          },
          {
            repositoryHost: "github.com",
            repositoryOwner: "acme",
            repositoryName: "gadgets",
            branch: "feat/subagent-work",
          },
          {
            repositoryHost: "gitlab.example.com",
            repositoryOwner: "acme",
            repositoryName: "elsewhere",
            branch: "feat/elsewhere",
          },
          { repositoryHost: "", repositoryOwner: "", repositoryName: "", branch: "feat/unknown" },
        ],
      }),
    ];
    const projects = createTestProjects();
    projects.projects = [{ id: "project-1" }];
    const github = new TestGithubService();
    const service = serviceWith({ sessions, projects, github });

    await service.backfillPullRequestMappings({ organizationId: "organization-1" });

    expect(
      github.mappingRequests.map(
        (request) => `${request.repositoryOwner}/${request.repositoryName}@${request.headBranch}`,
      ),
    ).toEqual(["acme/widgets@main", "acme/gadgets@feat/subagent-work"]);
  });
});
