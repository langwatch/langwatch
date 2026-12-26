import {
  type CodingAgentProcessingEvent,
  LOG_FACTS_CONTRIBUTED_EVENT_TYPE,
} from "@langwatch/coding-agent-contract";
import { createTenantId } from "@langwatch/eventing";
/**
 * @vitest-environment node
 * @unit
 * @see specs/coding-agent/pull-request-linkage.feature
 */
import { describe, expect, it, vi } from "vitest";

import {
  TestModelProviderService,
  buildTestCodingAgentProcessingPipeline,
} from "../../__tests__/fixtures/coding-agent-processing.fixture.ts";
import { TestGithubService } from "../../__tests__/fixtures/coding-agent.fixture.ts";
import { ClaudeAnswersTraceCanonicalisation } from "../../__tests__/fixtures/trace-canonicalisation.fixture.ts";
import { MAX_BRANCH_REPOSITORIES } from "../coding-agent-session-state.projection.ts";
import {
  CodingAgentSessionFoldProjection,
  type CodingAgentSessionState,
} from "../coding-agent-session.projection.ts";
import {
  createPullRequestMappingHandler,
  createPullRequestMappingSubscriber,
  shouldMapPullRequests,
} from "../pull-request-mapping.subscriber.ts";

function foldState(over: Partial<CodingAgentSessionState> = {}): CodingAgentSessionState {
  return {
    repositoryHost: "github.com",
    repositoryOwner: "acme",
    repositoryName: "widgets",
    gitBranch: "feat/linkage",
    ...over,
  } as CodingAgentSessionState;
}

const event: CodingAgentProcessingEvent = {
  id: "evt-1",
  aggregateId: "session-1",
  aggregateType: "coding_agent_session",
  tenantId: createTenantId("project-1"),
  createdAt: 1_500,
  occurredAt: 1_500,
  type: LOG_FACTS_CONTRIBUTED_EVENT_TYPE,
  version: "2025-01-01",
  data: {
    tenantId: "project-1",
    sessionId: "session-1",
    sessionKeySource: "provider",
    agent: "claude_code",
    occurredAt: 1_500,
    recordId: "rec-1",
    traceId: null,
    spanId: null,
    timeUnixMs: 1_500,
    severityNumber: 9,
    providerKind: "claude_code",
    scopeName: "com.anthropic.claude_code.events",
    facts: {},
  },
};

/** The host fact a declaration carries: github.com when it names a repository, unless given. */
function hostFact(input: {
  repositoryName: string | null;
  host?: string | null;
}): Record<string, string> {
  if (input.host === null) return {};
  if (input.host !== undefined) return { "vcs.repository.host": input.host };
  if (input.repositoryName === null) return {};
  return { "vcs.repository.host": "github.com" };
}

/** A `langwatch ingest context` declaration, from the main thread or a subagent. */
function declaration(input: {
  repositoryName: string | null;
  branch: string;
  subagentId?: string;
  /** Leaves the owner out, as a record that names only part of its repository. */
  withoutOwner?: boolean;
  /** The host fact: github.com by default when a repository is named, null to leave it out. */
  host?: string | null;
  timeMs: number;
}): CodingAgentProcessingEvent & { type: typeof LOG_FACTS_CONTRIBUTED_EVENT_TYPE } {
  const declared = {
    ...event,
    id: `evt-${input.timeMs}`,
    createdAt: input.timeMs,
    occurredAt: input.timeMs,
  } as CodingAgentProcessingEvent & { type: typeof LOG_FACTS_CONTRIBUTED_EVENT_TYPE };
  return {
    ...declared,
    data: {
      ...declared.data,
      occurredAt: input.timeMs,
      recordId: `rec-${input.timeMs}`,
      timeUnixMs: input.timeMs,
      facts: {
        "event.name": "langwatch.session_context",
        ...hostFact(input),
        ...(input.repositoryName === null
          ? {}
          : {
              ...(input.withoutOwner ? {} : { "vcs.repository.owner": "acme" }),
              "vcs.repository.name": input.repositoryName,
            }),
        "vcs.ref.head.name": input.branch,
        ...(input.subagentId === undefined ? {} : { agent_id: input.subagentId }),
      },
    },
  };
}

/** Folds the declarations with the real session projection; returns each event and its state. */
function foldDeclarations(
  declarations: readonly ReturnType<typeof declaration>[],
): { event: ReturnType<typeof declaration>; state: CodingAgentSessionState }[] {
  const projection = CodingAgentSessionFoldProjection.create({
    store: { store: async () => {}, get: async () => ({ kind: "empty" as const }) },
    traceCanonicalisation: ClaudeAnswersTraceCanonicalisation.create(),
    modelProviders: new TestModelProviderService(() => 0),
  });
  let state = projection.init();
  return declarations.map((declared) => {
    state = projection.handleCodingAgentSessionLogFactsContributed(declared, state);
    return { event: declared, state };
  });
}

function contextFor(state: CodingAgentSessionState) {
  return {
    tenantId: "project-1",
    aggregateId: "session-1",
    state,
  };
}

/** The REAL pipeline registration — `build()` only stores references. */
function registrationWith(github = TestGithubService.create()) {
  return buildTestCodingAgentProcessingPipeline(github).foldSubscribers.get("pullRequestMapping")!
    .definition;
}

describe("pullRequestMapping subscriber", () => {
  describe("given the exported production definition", () => {
    it("owns the fold, worker placement, and backlog-safe throttle policy", () => {
      const subscriber = createPullRequestMappingSubscriber(TestGithubService.create());

      expect(subscriber).toMatchObject({
        fold: "codingAgentSession",
        runIn: ["worker"],
        delay: 30_000,
        dedup: {
          ttlMs: 30_000,
          extend: false,
          replace: true,
          shouldSurviveDispatch: true,
        },
      });
    });
  });

  describe("when the same folded branch is redelivered", () => {
    it("resolves to one durable branch-mapping identity", async () => {
      const github = TestGithubService.create();
      const handler = createPullRequestMappingHandler(github);
      const state = foldState();

      await handler(event, contextFor(state));
      await handler(event, contextFor(state));

      const durable = new Map(
        github.mappingRequests.map((request) => [
          `${request.tenantId}:${request.repositoryOwner.toLowerCase()}/${request.repositoryName.toLowerCase()}:${request.headBranch}`,
          request,
        ]),
      );
      expect(github.mappingRequests).toHaveLength(2);
      expect(durable.size).toBe(1);
    });
  });

  describe("given a session whose repository host is not the instance's GitHub host", () => {
    /** @scenario "A repository on a host this instance cannot answer for never triggers a GitHub call" */
    it("requests no mapping", async () => {
      const github = TestGithubService.create();
      const requestBranchMapping = vi.spyOn(github, "requestBranchMapping");
      const handler = createPullRequestMappingHandler(github);
      const state = foldState({ repositoryHost: "gitlab.example.com" });

      expect(shouldMapPullRequests(state, github)).toBe(false);
      await handler(event, contextFor(state));

      expect(requestBranchMapping).not.toHaveBeenCalled();
    });
  });

  describe("given a session carrying a github.com repository and a branch", () => {
    /** @scenario "A folded session carrying repo and branch maps its branch's pull requests" */
    it("requests the mapping for that branch", async () => {
      const github = TestGithubService.create();
      const requestBranchMapping = vi.spyOn(github, "requestBranchMapping");
      const handler = createPullRequestMappingHandler(github);
      const state = foldState();

      expect(shouldMapPullRequests(state, github)).toBe(true);
      await handler(event, contextFor(state));

      expect(requestBranchMapping).toHaveBeenCalledWith({
        tenantId: "project-1",
        repositoryHost: "github.com",
        repositoryOwner: "acme",
        repositoryName: "widgets",
        headBranch: "feat/linkage",
      });
    });

    it("treats an unreported host as github.com", () => {
      const github = TestGithubService.create();
      expect(shouldMapPullRequests(foldState({ repositoryHost: "" }), github)).toBe(true);
    });

    // A session records whatever casing its git remote carries, and every
    // reader downstream folds the host before looking the mapping up. A gate
    // that refuses this spelling means those readers look for a row nothing
    // ever wrote, and the branch reads as having no pull request forever.
    /** @scenario "A session whose remote host casing differs still finds its pull request" */
    it("treats a differently cased github.com as github.com", () => {
      const github = TestGithubService.create();
      expect(shouldMapPullRequests(foldState({ repositoryHost: "GitHub.com" }), github)).toBe(true);
    });
  });

  describe("given a session with no git context", () => {
    it("requests no mapping", () => {
      const github = TestGithubService.create();
      for (const missing of [{ repositoryOwner: "" }, { repositoryName: "" }, { gitBranch: "" }]) {
        expect(shouldMapPullRequests(foldState(missing), github)).toBe(false);
      }
    });
  });

  describe("when the mapping fails", () => {
    it("swallows the error so the queue does not retry against the same limit", async () => {
      const github = TestGithubService.create();
      github.mappingError = new Error("GitHub rate limit reached");
      const handler = createPullRequestMappingHandler(github);

      await expect(handler(event, contextFor(foldState()))).resolves.toBeUndefined();
    });
  });

  describe("given the queue options on its pipeline registration", () => {
    it("keys the job on the project, repository and branch", () => {
      const registration = registrationWith();

      const jobId = registration.options?.makeJobId?.({
        event,
        // A session records the casing its git remote carries, and the mapping
        // service's durable claim resolves it lowercased. The key folds to
        // match, so the throttle counts the one repository the claim counts.
        foldState: foldState({
          repositoryOwner: "Acme",
          repositoryName: "Widgets",
        }),
      });

      expect(jobId).toBe("subscriber:pullRequestMapping:prmap:project-1:acme/widgets:feat/linkage");
      expect(registration.options?.runIn).toEqual(["worker"]);
    });

    /**
     * The dedup contract, pinned. A dedup key + ttl alone does NOT collapse anything: with no
     * delay the job dispatches on the first event, dispatch takes it out of staging, and every
     * later event misses the lookup and stages its own job.
     */
    it("holds a real window so one branch's events collapse into one job", () => {
      const options = registrationWith().options;

      expect(options?.delay).toBeGreaterThan(0);
      expect(options?.deduplication).toBeDefined();
      expect(options?.deduplication?.ttlMs).toBeGreaterThan(0);
      // Pinned against the newest event would defer a streaming session's job
      // forever; the deadline belongs to the event that opened the window.
      expect(options?.deduplication?.extend).toBe(false);
      expect(options?.deduplication?.replace).toBe(true);
      // The router collapses by makeJobId before staging, the queue squashes by
      // deduplication.makeId after. The two disagreeing stages duplicates.
      expect(options?.deduplication?.makeId).toBe(options?.makeJobId);
    });

    /**
     * The dedup key is queue-global; the squash it protects is conditional on
     * the existing job having a rank in the NEW payload's own group. Grouping
     * on anything but the branch — the default is per session — puts two
     * worktrees' folds in two groups, the rank lookup misses, and the script
     * reads the miss as "already dispatched". Both the key and the group must
     * name the same thing.
     *
     * The second worktree here names the repository in its remote's own casing,
     * because two clones of one repository need not agree on it and the group
     * has to fold the way the mapping service's claim does.
     *
     * @scenario "Concurrent sessions on one branch ask GitHub once"
     */
    it("groups the job on the same branch its dedup id is keyed on", () => {
      const registration = registrationWith();
      const first = { event, foldState: foldState() };
      const second = {
        event: { ...event, aggregateId: "session-2" },
        foldState: foldState({
          repositoryOwner: "Acme",
          repositoryName: "Widgets",
        }),
      };

      const groupKey = registration.options?.groupKeyFn;
      expect(groupKey).toBeDefined();
      expect(groupKey?.(first)).toBe(groupKey?.(second));
      // The dedup id embeds the same branch key the group is keyed on — the
      // subscriber prefix on the dedup id changes the string, never the unit
      // of work the two describe.
      expect(registration.options?.makeJobId?.(first)).toContain(groupKey!(first));
    });

    it("keeps a different branch in its own group", () => {
      const registration = registrationWith();
      const groupKey = registration.options?.groupKeyFn;

      expect(groupKey?.({ event, foldState: foldState() })).not.toBe(
        groupKey?.({
          event,
          foldState: foldState({ gitBranch: "feat/other" }),
        }),
      );
      // The repository folds and the branch does not: `feat/X` and `feat/x` are
      // two branches, and collapsing them would map one and leave the other
      // looking like it has no pull request.
      expect(groupKey?.({ event, foldState: foldState() })).not.toBe(
        groupKey?.({
          event,
          foldState: foldState({ gitBranch: "feat/Linkage" }),
        }),
      );
    });

    /**
     * A subscriber's ready score is the event's own `createdAt`, so a
     * backlogged group stages jobs whose `createdAt + delay` deadline has
     * already passed: they dispatch immediately and the window collapses
     * nothing. The TTL outliving dispatch is what still holds the throttle
     * there.
     *
     * @scenario "Concurrent sessions on one branch ask GitHub once"
     */
    it("holds the throttle past dispatch, for the window that already elapsed", () => {
      const options = registrationWith().options;

      expect(options?.deduplication?.shouldSurviveDispatch).toBe(true);
    });
  });

  describe("when a subagent declares a branch in another repository", () => {
    const folds = () =>
      foldDeclarations([
        declaration({ repositoryName: "widgets", branch: "main", timeMs: 1_000 }),
        declaration({
          repositoryName: "gadgets",
          branch: "feat/subagent-work",
          subagentId: "agent-a",
          timeMs: 2_000,
        }),
      ]);

    /** @scenario A subagent's branch in another repository has its pull requests mapped */
    it("requests the mapping for the subagent's repository and branch", async () => {
      const github = TestGithubService.create();
      const handler = createPullRequestMappingHandler(github);

      for (const { event: declared, state } of folds()) {
        await handler(declared, contextFor(state));
      }

      expect(github.mappingRequests).toEqual([
        {
          tenantId: "project-1",
          repositoryHost: "github.com",
          repositoryOwner: "acme",
          repositoryName: "widgets",
          headBranch: "main",
        },
        {
          tenantId: "project-1",
          repositoryHost: "github.com",
          repositoryOwner: "acme",
          repositoryName: "gadgets",
          headBranch: "feat/subagent-work",
        },
      ]);
    });

    /** @scenario A subagent's branch in another repository has its pull requests mapped */
    it("keys and groups that job on the subagent's repository and branch", () => {
      const registration = registrationWith();
      const [, subagent] = folds();
      const job = { event: subagent!.event, foldState: subagent!.state };

      expect(registration.options?.makeJobId?.(job)).toBe(
        "subscriber:pullRequestMapping:prmap:project-1:acme/gadgets:feat/subagent-work",
      );
      expect(registration.options?.groupKeyFn?.(job)).toBe(
        "prmap:project-1:acme/gadgets:feat/subagent-work",
      );
    });

    it("maps the session's own branch again on a later record that declares nothing", async () => {
      const github = TestGithubService.create();
      const handler = createPullRequestMappingHandler(github);
      const [, subagent] = folds();

      await handler(event, contextFor(subagent!.state));

      expect(github.mappingRequests.map((request) => request.repositoryName)).toEqual(["widgets"]);
    });

    it("requests no mapping for a subagent's repository on a host this instance cannot answer for", async () => {
      const github = TestGithubService.create();
      const handler = createPullRequestMappingHandler(github);
      const [first] = folds();
      const elsewhere = declaration({
        repositoryName: "gadgets",
        branch: "feat/elsewhere",
        subagentId: "agent-b",
        timeMs: 3_000,
      });
      elsewhere.data.facts["vcs.repository.host"] = "gitlab.example.com";
      const [, folded] = foldDeclarations([first!.event, elsewhere]);

      expect(
        registrationWith().options?.makeJobId?.({ event: elsewhere, foldState: folded!.state }),
      ).toBe("subscriber:pullRequestMapping:prmap:project-1:acme/widgets:main");
      await handler(elsewhere, contextFor(folded!.state));

      expect(github.mappingRequests.map((request) => request.headBranch)).toEqual(["main"]);
    });
  });
  describe("when one batch folds a declaration naming no repository, then a move", () => {
    /** Every event in a batch sees the batch's final fold state (ProjectionRouter). */
    async function mapBatch(declarations: ReturnType<typeof declaration>[]) {
      const github = TestGithubService.create();
      const handler = createPullRequestMappingHandler(github);
      const folded = foldDeclarations(declarations);
      const finalState = folded.at(-1)!.state;
      for (const { event: declared } of folded.slice(1)) {
        await handler(declared, contextFor(finalState));
      }
      return github.mappingRequests.map(
        (request) => `${request.repositoryOwner}/${request.repositoryName}:${request.headBranch}`,
      );
    }

    /** @scenario A branch declared in a batch is mapped where it was kept, never a later record's */
    it("maps a subagent's bare branch in the session's repository, as the list reads it", async () => {
      const requests = await mapBatch([
        declaration({ repositoryName: "widgets", branch: "main", timeMs: 1_000 }),
        declaration({ repositoryName: null, branch: "feat/sub", subagentId: "a", timeMs: 2_000 }),
        declaration({ repositoryName: "gadgets", branch: "main", timeMs: 3_000 }),
      ]);

      expect(requests).toEqual(["acme/gadgets:feat/sub", "acme/gadgets:main"]);
    });

    /** @scenario A branch declared in a batch is mapped where it was kept, never a later record's */
    it("maps a main-thread bare branch in the repository it was kept in", async () => {
      const requests = await mapBatch([
        declaration({ repositoryName: "widgets", branch: "main", timeMs: 1_000 }),
        declaration({ repositoryName: null, branch: "feat/next", timeMs: 2_000 }),
        declaration({ repositoryName: "gadgets", branch: "main", timeMs: 3_000 }),
      ]);

      expect(requests).toEqual(["acme/widgets:feat/next", "acme/gadgets:main"]);
    });

    /** @scenario A branch declared in a batch is mapped where it was kept, never a later record's */
    it("maps a branch whose record names only part of its repository in the pair it was kept in", async () => {
      const requests = await mapBatch([
        declaration({ repositoryName: "widgets", branch: "main", timeMs: 1_000 }),
        declaration({
          repositoryName: "gadgets",
          withoutOwner: true,
          branch: "feat/x",
          timeMs: 2_000,
        }),
        declaration({ repositoryName: "other", branch: "main", timeMs: 3_000 }),
      ]);

      expect(requests).toEqual(["acme/gadgets:feat/x", "acme/other:main"]);
    });

    /** @scenario A branch declared in a batch is mapped where it was kept, never a later record's */
    it("prefers the session's repository on its own host over a same-named one elsewhere", async () => {
      const requests = await mapBatch([
        declaration({ repositoryName: "widgets", branch: "main", timeMs: 1_000 }),
        declaration({
          repositoryName: "widgets",
          host: "gitlab.com",
          branch: "feat/x",
          subagentId: "a",
          timeMs: 2_000,
        }),
        declaration({ repositoryName: null, branch: "feat/x", subagentId: "b", timeMs: 3_000 }),
      ]);

      expect(requests).toEqual(["acme/widgets:main", "acme/widgets:feat/x"]);
    });

    /** @scenario A branch declared in a batch is mapped where it was kept, never a later record's */
    it("maps a branch declared again with its repository spelt in another case", async () => {
      const requests = await mapBatch([
        declaration({ repositoryName: "widgets", branch: "main", timeMs: 1_000 }),
        declaration({
          repositoryName: "gadgets",
          branch: "feat/sub",
          subagentId: "a",
          timeMs: 2_000,
        }),
        declaration({
          repositoryName: "Gadgets",
          branch: "feat/sub",
          subagentId: "a",
          timeMs: 3_000,
        }),
      ]);

      expect(requests).toEqual(["acme/gadgets:feat/sub", "acme/gadgets:feat/sub"]);
    });

    /** @scenario A branch declared in a batch is mapped where it was kept, never a later record's */
    it("maps a branch kept once with no host and once with github.com as one repository", async () => {
      const requests = await mapBatch([
        declaration({ repositoryName: "widgets", branch: "main", timeMs: 1_000 }),
        declaration({
          repositoryName: "gadgets",
          host: null,
          branch: "feat/sub",
          subagentId: "a",
          timeMs: 2_000,
        }),
        declaration({
          repositoryName: "gadgets",
          branch: "feat/sub",
          subagentId: "a",
          timeMs: 3_000,
        }),
      ]);

      expect(requests).toEqual(["acme/gadgets:feat/sub", "acme/gadgets:feat/sub"]);
    });

    /** @scenario A branch declared in a batch is mapped where it was kept, never a later record's */
    it("maps a branch declared with only github.com as its host where the session left it out", async () => {
      const requests = await mapBatch([
        declaration({ repositoryName: "widgets", host: null, branch: "main", timeMs: 1_000 }),
        declaration({
          repositoryName: null,
          host: "github.com",
          branch: "feat/sub",
          subagentId: "a",
          timeMs: 2_000,
        }),
      ]);

      expect(requests).toEqual(["acme/widgets:feat/sub"]);
    });
  });

  describe("when a declaration names a branch the session keeps in two repositories", () => {
    async function mapBatch(
      declarations: ReturnType<typeof declaration>[],
      github = TestGithubService.create(),
    ) {
      const handler = createPullRequestMappingHandler(github);
      const folded = foldDeclarations(declarations);
      const finalState = folded.at(-1)!.state;
      for (const { event: declared } of folded.slice(1)) {
        await handler(declared, contextFor(finalState));
      }
      return github.mappingRequests.map(
        (request) => `${request.repositoryOwner}/${request.repositoryName}:${request.headBranch}`,
      );
    }

    /** @scenario A bare branch kept in two repositories is mapped in both */
    it("maps the pair it was kept in as well as the session's", async () => {
      const requests = await mapBatch([
        declaration({ repositoryName: "widgets", branch: "main", timeMs: 1_000 }),
        declaration({ repositoryName: null, branch: "feat/x", timeMs: 2_000 }),
        declaration({ repositoryName: "gadgets", branch: "feat/x", timeMs: 3_000 }),
      ]);

      expect(requests).toEqual([
        "acme/widgets:feat/x",
        "acme/gadgets:feat/x",
        "acme/gadgets:feat/x",
      ]);
    });

    /** @scenario A bare branch kept in two repositories, neither the session's, is mapped in both */
    it("maps both pairs instead of the session's own branch", async () => {
      const requests = await mapBatch([
        declaration({ repositoryName: "gadgets", branch: "feat/x", timeMs: 1_000 }),
        declaration({ repositoryName: "tools", branch: "feat/x", timeMs: 2_000 }),
        declaration({ repositoryName: null, branch: "feat/x", timeMs: 3_000 }),
        declaration({ repositoryName: "widgets", branch: "main", timeMs: 4_000 }),
      ]);

      expect(requests).toEqual([
        "acme/tools:feat/x",
        "acme/gadgets:feat/x",
        "acme/tools:feat/x",
        "acme/widgets:main",
      ]);
    });

    /** @scenario A bare branch kept in two repositories, neither the session's, is mapped in both */
    it("still asks for the second pair when the first one's request fails", async () => {
      const github = TestGithubService.create();
      github.mappingError = new Error("GitHub is unavailable");
      const requests = await mapBatch(
        [
          declaration({ repositoryName: "gadgets", branch: "feat/x", timeMs: 1_000 }),
          declaration({ repositoryName: "tools", branch: "feat/x", timeMs: 2_000 }),
          declaration({ repositoryName: null, branch: "feat/x", timeMs: 3_000 }),
          declaration({ repositoryName: "widgets", branch: "main", timeMs: 4_000 }),
        ],
        github,
      );

      expect(requests.slice(1, 3)).toEqual(["acme/gadgets:feat/x", "acme/tools:feat/x"]);
    });

    /** @scenario A bare branch kept in two repositories is mapped in both */
    it("keys the job on every pair it maps, so neither pair's own job absorbs it", () => {
      const folded = foldDeclarations([
        declaration({ repositoryName: "gadgets", branch: "feat/x", timeMs: 1_000 }),
        declaration({ repositoryName: "tools", branch: "feat/x", timeMs: 2_000 }),
        declaration({ repositoryName: null, branch: "feat/x", timeMs: 3_000 }),
        declaration({ repositoryName: "widgets", branch: "main", timeMs: 4_000 }),
      ]);
      const bare = folded[2]!.event;
      const state = folded.at(-1)!.state;
      const options = registrationWith().options;

      expect(options?.makeJobId?.({ event: bare, foldState: state })).toBe(
        'subscriber:pullRequestMapping:prmap:project-1:["acme/gadgets:feat/x","acme/tools:feat/x"]',
      );
    });

    /** @scenario A bare branch kept in two repositories is mapped in both */
    it("never gives two different pair sets the same job id", () => {
      const jobIdOf = (declarations: ReturnType<typeof declaration>[]) => {
        const folded = foldDeclarations(declarations);
        return registrationWith().options?.makeJobId?.({
          event: folded.at(-1)!.event,
          foldState: folded.at(-1)!.state,
        });
      };
      const two = jobIdOf([
        declaration({ repositoryName: "gadgets", branch: "a", timeMs: 1_000 }),
        declaration({ repositoryName: "tools", branch: "a", timeMs: 2_000 }),
        declaration({ repositoryName: null, branch: "a", timeMs: 3_000 }),
      ]);
      const spelled = jobIdOf([
        declaration({ repositoryName: "gadgets", branch: "a|acme/tools:a", timeMs: 1_000 }),
      ]);

      expect(two).not.toBe(spelled);
    });
  });

  describe("when a session already keeps the most branch repositories it holds", () => {
    /** @scenario The newest declared branch is kept when the session holds the most pairs */
    it("maps the newly declared branch in its repository", async () => {
      const github = TestGithubService.create();
      const handler = createPullRequestMappingHandler(github);
      const earlier = Array.from({ length: MAX_BRANCH_REPOSITORIES }, (_, index) =>
        declaration({ repositoryName: "widgets", branch: `feat/${index}`, timeMs: 1_000 + index }),
      );
      const newest = declaration({
        repositoryName: "gadgets",
        branch: "feat/newest",
        subagentId: "a",
        timeMs: 9_000,
      });
      const folded = foldDeclarations([...earlier, newest]);

      await handler(newest, contextFor(folded.at(-1)!.state));

      expect(github.mappingRequests.map((request) => request.headBranch)).toEqual(["feat/newest"]);
      expect(github.mappingRequests[0]?.repositoryName).toBe("gadgets");
    });

    /** @scenario The newest declared branch is kept when the session holds the most pairs */
    it("never makes room by dropping a branch that would then be read in the session's repository", () => {
      const first = declaration({ repositoryName: "gadgets", branch: "feat/old", timeMs: 500 });
      const moved = Array.from({ length: MAX_BRANCH_REPOSITORIES - 1 }, (_, index) =>
        declaration({ repositoryName: "widgets", branch: `feat/${index}`, timeMs: 1_000 + index }),
      );
      const newest = declaration({
        repositoryName: "widgets",
        branch: "feat/newest",
        timeMs: 9_000,
      });
      const pairs = foldDeclarations([first, ...moved, newest]).at(-1)!.state.gitBranchRepositories;

      expect(pairs).toHaveLength(MAX_BRANCH_REPOSITORIES);
      expect(pairs).toContainEqual(
        expect.objectContaining({ repositoryName: "gadgets", branch: "feat/old" }),
      );
      expect(pairs.at(-1)).toMatchObject({ repositoryName: "widgets", branch: "feat/newest" });
    });

    /** @scenario The newest declared branch is kept when the session holds the most pairs */
    it("keeps every other declared pair on later folds", () => {
      const earlier = Array.from({ length: MAX_BRANCH_REPOSITORIES }, (_, index) =>
        declaration({ repositoryName: "widgets", branch: `feat/${index}`, timeMs: 1_000 + index }),
      );
      const later = [9_000, 9_001, 9_002].map((timeMs) =>
        declaration({ repositoryName: "gadgets", branch: "feat/newest", timeMs }),
      );
      const pairs = foldDeclarations([...earlier, ...later]).at(-1)!.state.gitBranchRepositories;

      expect(pairs).toHaveLength(MAX_BRANCH_REPOSITORIES);
      expect(pairs.filter((pair) => pair.repositoryName === "")).toEqual([]);
      expect(pairs.at(-1)).toMatchObject({ repositoryName: "gadgets", branch: "feat/newest" });
    });
  });
});
