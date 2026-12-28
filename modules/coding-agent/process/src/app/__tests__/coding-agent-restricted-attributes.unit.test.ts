/**
 * @vitest-environment node
 * The session reads of the installed module, under a rule on an attribute they repeat.
 * @see modules/coding-agent/specs/coding-agent-restricted-attributes.feature
 */
import type { AuditLogApi } from "@langwatch/audit-log-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import type { GovernanceRestApi } from "@langwatch/enterprise-governance-contract";
import type { MetricApi } from "@langwatch/metric-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { ResourceScope } from "@langwatch/process";
import { ScopedSecrets } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Protections, TraceApi } from "@langwatch/trace-contract";
import type { UserApi } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import {
  createTestProjects,
  cumulativeMetricsFixture,
  ownProof,
  session,
  sessionEventRecord,
  TEST_NOW_MS,
  TestGithubService,
} from "../../__tests__/fixtures/coding-agent.fixture.ts";
import { MemoryCodingAgentRepositories } from "../../repositories/memory/memory.coding-agent.repositories.ts";
import { CodingAgentModule } from "../coding-agent.app.ts";

const PROJECT = "project-1";
const VIEWER = { id: "viewer-1" };
const authorization = ownProof({ projectId: PROJECT });
const WITHHELD = { code: "trace_attribute_values_withheld", httpStatus: 403 };
const STORED = session({
  tenantId: PROJECT,
  sessionId: "session-1",
  gitBranch: "main",
  gitBranches: ["main"],
  models: ["model-1"],
  title: "Fix the flaky test",
  titleSource: "agent",
  modelCalls: 4,
  startedAtMs: TEST_NOW_MS - 60_000,
  lastEventOccurredAt: TEST_NOW_MS - 1_000,
});

async function appHiding(...patterns: string[]) {
  const protections: Protections = {
    canSeeCapturedInput: true,
    canSeeCapturedOutput: true,
    canSeeCosts: true,
    hiddenAttributes: patterns.map((pattern) => ({ pattern, visibleTo: "Admins" })),
  };
  const repositories = MemoryCodingAgentRepositories.create();
  await repositories.sessions.upsert(STORED, 30, []);
  await repositories.sessionEvents.ensure([sessionEventRecord({ model: "model-1" })], 30);
  await repositories.traceSessions.ensure(
    [
      {
        tenantId: PROJECT,
        traceId: "trace-1",
        sessionId: "session-1",
        occurredAtMs: TEST_NOW_MS - 30_000,
      },
    ],
    30,
  );
  return CodingAgentModule.create({
    dependencies: {
      github: new TestGithubService(),
      projects: createTestProjects({ getOrganizationId: async () => "organization-1" }),
      traces: createApiFixture<TraceApi>({
        resolveViewerProtections: async () => protections,
        resolveApiKeyProtections: async () => protections,
        findExistingTraceIds: async ({ traceIds }) => [...traceIds],
      }),
      metrics: createApiFixture<MetricApi>(cumulativeMetricsFixture()),
      retention: createApiFixture<DataRetentionApi>({}),
      authz: createApiFixture<AuthzApi>({}),
      organizations: createApiFixture<OrganizationApi>({}),
      users: createApiFixture<UserApi>({}),
      governance: createApiFixture<GovernanceRestApi>({ isSourceBilled: async () => false }),
      auditLog: createApiFixture<AuditLogApi>({}),
    },
    config: { foldCacheTtlSeconds: 300 },
    repositories,
    resources: new ResourceScope(),
    secrets: new ScopedSecrets(async (_handle, build) => build(undefined)),
  });
}

type App = Awaited<ReturnType<typeof appHiding>>;
const READS = {
  "recent sessions": (app: App) =>
    app.listRecentForViewer(
      {
        projectId: PROJECT,
        fromMs: TEST_NOW_MS - 120_000,
        toMs: TEST_NOW_MS,
        limit: 10,
        authorization,
      },
      VIEWER,
    ),
  "the sessions list": (app: App) =>
    app.listForProject({ projectId: PROJECT, authorization }, VIEWER),
  "a session's last turn": (app: App) =>
    app.findLastTurnForViewer(
      { projectId: PROJECT, sessionId: "session-1", authorization },
      VIEWER,
    ),
  "a session's events": async (app: App) =>
    (
      await app.readSessionEventsPage({
        projectId: PROJECT,
        sessionId: "session-1",
        limit: 10,
        kinds: undefined,
        from: TEST_NOW_MS - 120_000,
        to: TEST_NOW_MS,
        principal: { type: "apiKey", id: "key-1" },
        authorization,
      })
    ).events,
};

describe("given a rule on the branch and the model", () => {
  const RULES = ["vcs.ref.head.name", "metadata.model"];

  /** @scenario "A session leaves out the fields copied from a restricted attribute" */
  it("leaves both out of the recent sessions and of a trace's session", async () => {
    const app = await appHiding(...RULES);
    const [recent] = await READS["recent sessions"](app);
    const ofTrace = await app.findSessionForTraceForViewer(
      { projectId: PROJECT, traceId: "trace-1", authorization },
      VIEWER,
    );

    for (const read of [recent, ofTrace]) {
      expect(read).toMatchObject({
        sessionId: "session-1",
        gitBranch: "",
        gitBranches: [],
        models: [],
        title: "Fix the flaky test",
        modelCalls: 4,
      });
    }
  });

  /** @scenario "A session leaves out the fields copied from a restricted attribute" */
  it("leaves both, and the pull requests found by the branch, out of the sessions list", async () => {
    const [row] = await READS["the sessions list"](await appHiding(...RULES));

    expect(row).toMatchObject({
      sessionId: "session-1",
      gitBranch: "",
      gitBranches: [],
      models: [],
      pullRequests: [],
      title: "Fix the flaky test",
    });
  });

  /** @scenario "A session's events leave out the fields copied from a restricted attribute" */
  it("leaves the model out of each event a key reads, and keeps its tokens", async () => {
    const [event] = await READS["a session's events"](await appHiding(...RULES));

    expect(event).toMatchObject({ sessionId: "session-1", model: "", inputTokens: 1 });
  });
});

describe("given a rule on the session's title", () => {
  /** @scenario "A session leaves out the fields copied from a restricted attribute" */
  it("names no session", async () => {
    const app = await appHiding("langwatch.session.title");

    expect((await READS["the sessions list"](app))[0]?.title).toBeNull();
    expect((await READS["recent sessions"](app))[0]).toMatchObject({ title: "", titleSource: "" });
  });
});

describe("given a rule on the conversation id", () => {
  /** @scenario "A read that names sessions is refused when their id is restricted" */
  it.each(Object.entries(READS))("refuses %s", async (_name, read) => {
    await expect(read(await appHiding("gen_ai.conversation.id"))).rejects.toMatchObject(WITHHELD);
  });

  /** @scenario "A read that names sessions is refused when their id is restricted" */
  it("still opens a trace's session, without its id", async () => {
    const app = await appHiding("gen_ai.conversation.id");
    const read = app.findSessionForTraceForViewer(
      { projectId: PROJECT, traceId: "trace-1", authorization },
      VIEWER,
    );

    await expect(read).resolves.toMatchObject({ sessionId: "", modelCalls: 4 });
  });
});

describe("given no rule the viewer is outside of", () => {
  /** @scenario "A session leaves out the fields copied from a restricted attribute" */
  it("reads every field as recorded", async () => {
    const app = await appHiding();

    expect((await READS["recent sessions"](app))[0]).toMatchObject({
      gitBranch: "main",
      models: ["model-1"],
    });
    expect((await READS["a session's events"](app))[0]).toMatchObject({ model: "model-1" });
    await expect(READS["a session's last turn"](app)).resolves.toMatchObject({
      traceId: "trace-1",
    });
  });
});
