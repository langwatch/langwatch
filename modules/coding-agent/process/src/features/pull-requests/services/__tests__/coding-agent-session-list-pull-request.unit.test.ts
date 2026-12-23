/**
 * The Sessions list asks GitHub about each branch in the repository it was declared in, from
 * the row the real session fold writes.
 * @see specs/coding-agent/pull-request-linkage.feature
 */
import {
  LOG_FACTS_CONTRIBUTED_EVENT_TYPE,
  type CodingAgentSession,
  type LogFactsContributedEvent,
} from "@langwatch/coding-agent-contract";
import { createTenantId } from "@langwatch/eventing";
import { describe, expect, it } from "vitest";

import { TestModelProviderService } from "../../../../__tests__/fixtures/coding-agent-processing.fixture.ts";
import {
  TEST_NOW_MS,
  TestGithubService,
  createTestProjects,
  pullRequest,
  session,
} from "../../../../__tests__/fixtures/coding-agent.fixture.ts";
import { ClaudeAnswersTraceCanonicalisation } from "../../../../__tests__/fixtures/trace-canonicalisation.fixture.ts";
import {
  CODING_AGENT_SESSION_PROJECTION_VERSION_LATEST,
  CodingAgentSessionFoldProjection,
  type CodingAgentSessionState,
} from "../../../../eventing/coding-agent-session.projection.ts";
import { toCodingAgentSessionRow } from "../../../../rules/coding-agent-session-row-mapper.rules.ts";
import { codingAgentSessionStateFromRow } from "../../../../rules/coding-agent-session-state-mapper.rules.ts";
import { CodingAgentPullRequestAssignmentService } from "../coding-agent-pull-request-assignment.service.ts";
import {
  CodingAgentSessionListPullRequestService,
  sessionListKey,
} from "../coding-agent-session-list-pull-request.service.ts";

const TENANT_ID = "project-1";
const SESSION_ID = "session-across-repositories";
const STARTED_AT_MS = TEST_NOW_MS - 120_000;

/** A declaration with no `repositoryName` names no repository at all. */
type Declaration = { repositoryName?: string; branch?: string; subagentId?: string };

function createProjection(): CodingAgentSessionFoldProjection {
  return CodingAgentSessionFoldProjection.create({
    store: { store: async () => {}, get: async () => ({ kind: "empty" as const }) },
    traceCanonicalisation: ClaudeAnswersTraceCanonicalisation.create(),
    modelProviders: new TestModelProviderService(() => 0),
  });
}

/** Fold state cached before 00149: the session's repository and branch names, no pairs. */
function stateCachedBeforePairs(branches: string[]): CodingAgentSessionState {
  const { gitBranchRepositories: _absent, ...cached } = {
    ...createProjection().init(),
    sessionId: SESSION_ID,
    repositoryHost: "github.com",
    repositoryOwner: "acme",
    repositoryName: "widgets",
    gitBranch: branches.at(-1) ?? null,
    gitBranches: branches,
  };
  return JSON.parse(JSON.stringify(cached)) as CodingAgentSessionState;
}

/** The row the session fold writes after these `langwatch ingest context` declarations. */
function foldedSession(
  declarations: readonly Declaration[],
  restored?: CodingAgentSessionState,
): CodingAgentSession {
  const projection = createProjection();
  let state = restored ?? projection.init();
  for (const [index, declaration] of declarations.entries()) {
    state = projection.handleCodingAgentSessionLogFactsContributed(
      declarationEvent({ declaration, timeMs: STARTED_AT_MS + index * 1_000 }),
      state,
    );
  }

  return toCodingAgentSessionRow({
    state,
    tenantId: TENANT_ID,
    sessionId: SESSION_ID,
    version: CODING_AGENT_SESSION_PROJECTION_VERSION_LATEST,
  });
}

function declarationEvent({
  declaration,
  timeMs,
}: {
  declaration: Declaration;
  timeMs: number;
}): LogFactsContributedEvent {
  return {
    id: `evt-${timeMs}`,
    aggregateId: SESSION_ID,
    aggregateType: "coding_agent_session",
    createdAt: timeMs,
    occurredAt: timeMs,
    version: "2025-01-01",
    tenantId: createTenantId(TENANT_ID),
    type: LOG_FACTS_CONTRIBUTED_EVENT_TYPE,
    data: {
      tenantId: TENANT_ID,
      sessionId: SESSION_ID,
      sessionKeySource: "provider",
      agent: "claude_code",
      occurredAt: timeMs,
      recordId: `rec-${timeMs}`,
      traceId: null,
      spanId: null,
      timeUnixMs: timeMs,
      severityNumber: 9,
      providerKind: "claude_code",
      scopeName: "com.anthropic.claude_code.events",
      facts: {
        "event.name": "langwatch.session_context",
        ...(declaration.repositoryName === undefined
          ? {}
          : {
              "vcs.repository.host": "github.com",
              "vcs.repository.owner": "acme",
              "vcs.repository.name": declaration.repositoryName,
            }),
        ...(declaration.branch === undefined ? {} : { "vcs.ref.head.name": declaration.branch }),
        ...(declaration.subagentId === undefined ? {} : { agent_id: declaration.subagentId }),
      },
    },
  };
}

async function listLookups({
  sessions,
  github = new TestGithubService(),
}: {
  sessions: CodingAgentSession[];
  github?: TestGithubService;
}) {
  const service = CodingAgentSessionListPullRequestService.create({
    github,
    projects: createTestProjects(),
    assignments: CodingAgentPullRequestAssignmentService.create(),
  });
  const linked = await service.findForProject({ projectId: TENANT_ID, sessions });
  const keys = github.branchLookupInputs.flatMap((input) =>
    input.keys.map((key) => `${key.repositoryFullName}@${key.headBranch}`),
  );

  return { keys, linked };
}

describe("CodingAgentSessionListPullRequestService", () => {
  describe("when a subagent declared a branch in another repository", () => {
    /** @scenario A subagent's branch in another repository is looked up in that repository */
    it("asks GitHub about that branch in the subagent's repository and links its pull request", async () => {
      const github = new TestGithubService();
      github.pullRequests = [
        pullRequest({
          repositoryFullName: "acme/gadgets",
          headBranch: "feat/subagent-work",
          prNumber: 7,
          htmlUrl: "https://github.com/acme/gadgets/pull/7",
        }),
        pullRequest({
          repositoryFullName: "acme/widgets",
          headBranch: "feat/subagent-work",
          prNumber: 9,
          htmlUrl: "https://github.com/acme/widgets/pull/9",
        }),
      ];
      const folded = foldedSession([
        { repositoryName: "widgets", branch: "main" },
        { repositoryName: "gadgets", branch: "feat/subagent-work", subagentId: "agent-a" },
      ]);

      const { keys, linked } = await listLookups({ sessions: [folded], github });

      expect(folded.repositoryName).toBe("widgets");
      expect(keys).toEqual(["acme/widgets@main", "acme/gadgets@feat/subagent-work"]);
      expect(keys).not.toContain("acme/widgets@feat/subagent-work");
      expect(linked.get(sessionListKey(folded))).toEqual([
        expect.objectContaining({
          number: 7,
          repositoryHost: "github.com",
          repositoryFullName: "acme/gadgets",
        }),
      ]);
    });
  });

  describe("when the main thread moved to another repository", () => {
    /** @scenario A branch the main thread drove before moving repositories keeps its repository */
    it("asks GitHub about each branch in the repository it was driven in", async () => {
      const folded = foldedSession([
        { repositoryName: "widgets", branch: "feat/first" },
        { repositoryName: "gadgets", branch: "feat/second" },
      ]);

      const { keys } = await listLookups({ sessions: [folded] });

      expect(folded.repositoryName).toBe("gadgets");
      expect(keys).toEqual(["acme/widgets@feat/first", "acme/gadgets@feat/second"]);
    });
  });

  describe("when the row kept branch names only", () => {
    /** @scenario A session row that kept branch names only is looked up in the session's repository */
    it("asks GitHub about each branch in the session's repository", async () => {
      const legacy = session({
        repositoryOwner: "acme",
        repositoryName: "widgets",
        gitBranch: "feat/second",
        gitBranches: ["feat/first", "feat/second"],
      });

      const { keys } = await listLookups({ sessions: [legacy] });

      expect(legacy.gitBranchRepositories).toEqual([]);
      expect(keys).toEqual(["acme/widgets@feat/first", "acme/widgets@feat/second"]);
    });
  });

  describe("when fold state cached before the pairs existed meets a new declaration", () => {
    /** @scenario Fold state cached before branches kept their repository still folds */
    it("folds the declaration and writes the row with the pairs", () => {
      const restored = stateCachedBeforePairs(["feat/old"]);

      const folded = foldedSession([{ repositoryName: "widgets", branch: "feat/new" }], restored);

      expect(folded.gitBranches).toEqual(["feat/old", "feat/new"]);
      expect(folded.gitBranchRepositories).toEqual([
        { repositoryHost: "", repositoryOwner: "", repositoryName: "", branch: "feat/old" },
        {
          repositoryHost: "github.com",
          repositoryOwner: "acme",
          repositoryName: "widgets",
          branch: "feat/new",
        },
      ]);
    });

    it("writes a row with no pairs when the next record declares nothing", () => {
      const restored = stateCachedBeforePairs(["feat/old"]);

      const row = toCodingAgentSessionRow({
        state: restored,
        tenantId: TENANT_ID,
        sessionId: SESSION_ID,
        version: CODING_AGENT_SESSION_PROJECTION_VERSION_LATEST,
      });

      expect(row.gitBranchRepositories).toEqual([]);
    });
  });

  describe("when a subagent declares a branch name the session's repository already had", () => {
    /** @scenario An older branch keeps the session's repository when another repository declares the same name */
    it("asks GitHub about the name in both repositories", async () => {
      const folded = foldedSession(
        [{ repositoryName: "gadgets", branch: "main", subagentId: "agent-a" }],
        stateCachedBeforePairs(["main"]),
      );

      const { keys } = await listLookups({ sessions: [folded] });

      expect(keys.toSorted()).toEqual(["acme/gadgets@main", "acme/widgets@main"]);
    });
  });

  describe("when two repositories each have a pull request with the same number", () => {
    /** @scenario Pull requests with one number in two repositories are both linked */
    it("links both pull requests to the session", async () => {
      const github = new TestGithubService();
      github.pullRequests = [
        pullRequest({
          repositoryFullName: "acme/widgets",
          headBranch: "feat/first",
          prNumber: 7,
          htmlUrl: "https://github.com/acme/widgets/pull/7",
        }),
        pullRequest({
          repositoryFullName: "acme/gadgets",
          headBranch: "feat/second",
          prNumber: 7,
          htmlUrl: "https://github.com/acme/gadgets/pull/7",
        }),
      ];
      const folded = foldedSession([
        { repositoryName: "widgets", branch: "feat/first" },
        { repositoryName: "gadgets", branch: "feat/second" },
      ]);

      const { linked } = await listLookups({ sessions: [folded], github });

      expect(linked.get(sessionListKey(folded))?.map((row) => row.url)).toEqual([
        "https://github.com/acme/gadgets/pull/7",
        "https://github.com/acme/widgets/pull/7",
      ]);
    });
  });

  describe("when a session moves repositories without naming a branch", () => {
    /** @scenario A branch with no recorded repository is looked up in the session's current repository */
    it("asks GitHub about the earlier branch in the session's current repository", async () => {
      const folded = foldedSession(
        [{ repositoryName: "gadgets" }],
        stateCachedBeforePairs(["feat/old"]),
      );

      const { keys } = await listLookups({ sessions: [folded] });

      expect(folded.repositoryName).toBe("gadgets");
      expect(folded.gitBranchRepositories).toEqual([]);
      expect(keys).toEqual(["acme/gadgets@feat/old"]);
    });
  });

  describe("when a session has no repository of its own but a subagent declared one", () => {
    /** @scenario A session with no repository of its own still looks up its subagent's branch */
    it("asks GitHub about the subagent's branch in the subagent's repository", async () => {
      const github = new TestGithubService();
      github.pullRequests = [
        pullRequest({
          repositoryFullName: "acme/gadgets",
          headBranch: "feat/subagent-work",
          prNumber: 7,
          htmlUrl: "https://github.com/acme/gadgets/pull/7",
        }),
      ];
      const folded = foldedSession([
        { repositoryName: "gadgets", branch: "feat/subagent-work", subagentId: "agent-a" },
      ]);

      const { keys, linked } = await listLookups({ sessions: [folded], github });

      expect(folded.repositoryName).toBe("");
      expect(keys).toEqual(["acme/gadgets@feat/subagent-work"]);
      expect(linked.get(sessionListKey(folded))?.map((row) => row.url)).toEqual([
        "https://github.com/acme/gadgets/pull/7",
      ]);
    });
  });

  describe("when one branch was declared with no repository and later ones with theirs", () => {
    /** @scenario A branch declared with no repository is looked up in the session's, beside paired ones */
    it("asks GitHub about the bare branch in the session's repository and the others in theirs", async () => {
      const folded = foldedSession([
        { branch: "feat/bare" },
        { repositoryName: "widgets", branch: "feat/first" },
        { repositoryName: "gadgets", branch: "feat/subagent-work", subagentId: "agent-a" },
      ]);

      const { keys } = await listLookups({ sessions: [folded] });

      expect(folded.repositoryName).toBe("widgets");
      expect(folded.gitBranches).toEqual(["feat/bare", "feat/first", "feat/subagent-work"]);
      expect(keys.toSorted()).toEqual([
        "acme/gadgets@feat/subagent-work",
        "acme/widgets@feat/bare",
        "acme/widgets@feat/first",
      ]);
    });
  });

  describe("when an older image re-folded the row and dropped the pairs", () => {
    /** @scenario A row an older image re-folded never stores its branches with the wrong repository */
    it("keeps the subagent's branch out of the session's repository on the next declaration", () => {
      const declared = foldedSession([
        { repositoryName: "widgets", branch: "main" },
        { repositoryName: "gadgets", branch: "feat/subagent-work", subagentId: "agent-a" },
      ]);
      // What an older image writes back: the names it knows, the new column at its DEFAULT [].
      const refolded = codingAgentSessionStateFromRow({ ...declared, gitBranchRepositories: [] });

      const next = foldedSession([{ repositoryName: "widgets", branch: "feat/next" }], refolded);

      expect(next.gitBranchRepositories).not.toContainEqual(
        expect.objectContaining({ repositoryName: "widgets", branch: "feat/subagent-work" }),
      );
      expect(next.gitBranchRepositories).toContainEqual({
        repositoryHost: "",
        repositoryOwner: "",
        repositoryName: "",
        branch: "feat/subagent-work",
      });
      expect(next.gitBranchRepositories).toContainEqual({
        repositoryHost: "github.com",
        repositoryOwner: "acme",
        repositoryName: "widgets",
        branch: "feat/next",
      });
    });
  });
});
