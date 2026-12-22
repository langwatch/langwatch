import {
  type CodingAgentProcessingEvent,
  LOG_FACTS_CONTRIBUTED_EVENT_TYPE,
  SESSION_CONTEXT_ATTR,
} from "@langwatch/coding-agent-contract";
import { throttledWindow, type SubscriberSpec, type TriggerContext } from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import { z } from "zod";

import { contextUsageKey } from "../rules/coding-agent-session-usage-key.rules.ts";
import type { CodingAgentSessionState } from "./coding-agent-session.projection.ts";

/** GitHub demand path; answers two questions for the mapping subscriber. */
export interface CodingAgentPullRequestMapping {
  /** Whether this instance's GitHub App can answer for that repository host. */
  canMapRepositoryHost(repositoryHost: string): boolean;

  /** The host as the GitHub module compares it: a host left out is the instance's GitHub host. */
  normalizeRepositoryHost(repositoryHost: string): string;

  /** Asks the organization's connection which pull requests host this branch. */
  requestBranchMapping(input: {
    tenantId: string;
    repositoryHost: string;
    repositoryOwner: string;
    repositoryName: string;
    headBranch: string;
  }): Promise<void>;
}

const logger = createLogger("langwatch:coding-agent-processing:pull-request-mapping");

/** Window for branch mapping job; deduplicates session's event stream (30 seconds). */
const PULL_REQUEST_MAPPING_WINDOW_MS = 30 * 1000;

const pullRequestMappingStateSchema = z.object({
  repositoryHost: z.string().nullable(),
  repositoryOwner: z.string().nullable(),
  repositoryName: z.string().nullable(),
  gitBranch: z.string().nullable(),
  // Absent from fold state cached before 00149.
  gitBranchRepositories: z
    .array(
      z.object({
        repositoryHost: z.string(),
        repositoryOwner: z.string(),
        repositoryName: z.string(),
        branch: z.string(),
      }),
    )
    .optional()
    .default([]),
});
type PullRequestMappingState = z.infer<typeof pullRequestMappingStateSchema>;

/** One repository and branch to map. */
type PullRequestMappingTarget = Pick<
  PullRequestMappingState,
  "repositoryHost" | "repositoryOwner" | "repositoryName" | "gitBranch"
>;

/** A declared fact's string value, or "" when the record does not carry it. */
const declaredFact = (facts: Record<string, unknown>, key: string): string => {
  const value = facts[key];
  return typeof value === "string" ? value : "";
};

type KeptPair = PullRequestMappingState["gitBranchRepositories"][number];

/** Which parts of a pair an identity comparison reads. */
type IdentityFields = { host: boolean; owner: boolean; name: boolean; branch: boolean };
const REPOSITORY: IdentityFields = { host: true, owner: true, name: true, branch: false };

/** A kept pair with an unknown repository reads as the session's, as the Sessions list reads it. */
function asListReadsIt(pair: KeptPair, state: PullRequestMappingState): KeptPair {
  if (pair.repositoryOwner !== "" && pair.repositoryName !== "") return pair;
  return {
    repositoryHost: state.repositoryHost ?? "",
    repositoryOwner: state.repositoryOwner ?? "",
    repositoryName: state.repositoryName ?? "",
    branch: pair.branch,
  };
}

/**
 * The branch this record declared, in the pair the fold kept. A batch hands every event its final
 * state, so only the record's own repository facts pick the pair; naming none takes the branch's
 * one pair, or its pair in the session's repository. Else the session's (pull-request-linkage).
 */
export function pullRequestMappingTarget(
  input: { event: CodingAgentProcessingEvent; state: unknown },
  github: CodingAgentPullRequestMapping,
): PullRequestMappingTarget {
  const state = pullRequestMappingStateSchema.parse(input.state);
  if (input.event.type !== LOG_FACTS_CONTRIBUTED_EVENT_TYPE) return state;
  const facts = input.event.data.facts;
  const branch = declaredFact(facts, SESSION_CONTEXT_ATTR.BRANCH);
  if (branch === "") return state;
  const owner = declaredFact(facts, SESSION_CONTEXT_ATTR.REPOSITORY_OWNER);
  const name = declaredFact(facts, SESSION_CONTEXT_ATTR.REPOSITORY_NAME);
  const host = declaredFact(facts, SESSION_CONTEXT_ATTR.REPOSITORY_HOST);
  // Every identity comparison below goes through `identityOf`: the stored key (contextUsageKey)
  // over the normalised host, so case and an omitted github.com never split one repository.
  const identityOf = (pair: KeptPair, fields: IdentityFields): string =>
    contextUsageKey({
      repositoryHost: fields.host ? github.normalizeRepositoryHost(pair.repositoryHost) : "",
      repositoryOwner: fields.owner ? pair.repositoryOwner : "",
      repositoryName: fields.name ? pair.repositoryName : "",
      branch: fields.branch ? pair.branch : "",
    });
  const declaredRecord = {
    repositoryHost: host,
    repositoryOwner: owner,
    repositoryName: name,
    branch,
  };
  // A field the record leaves out matches any kept pair.
  const declaredFields = {
    host: host !== "",
    owner: owner !== "",
    name: name !== "",
    branch: true,
  };
  const declaredKey = identityOf(declaredRecord, declaredFields);
  // One candidate per repository, so a pair kept under two spellings is not ambiguous.
  const candidates = [
    ...new Map(
      state.gitBranchRepositories
        .map((pair) => asListReadsIt(pair, state))
        .filter((pair) => identityOf(pair, declaredFields) === declaredKey)
        .map((pair) => [identityOf(pair, REPOSITORY), pair] as const),
    ).values(),
  ];
  const sessionRepository = identityOf(
    {
      repositoryHost: state.repositoryHost ?? "",
      repositoryOwner: state.repositoryOwner ?? "",
      repositoryName: state.repositoryName ?? "",
      branch: "",
    },
    REPOSITORY,
  );
  const kept =
    candidates.find((pair) => identityOf(pair, REPOSITORY) === sessionRepository) ??
    (candidates.length === 1 ? candidates[0] : undefined);
  if (kept === undefined) return state;
  const declared = { ...kept, gitBranch: kept.branch };
  return shouldMapPullRequests(declared, github) ? declared : state;
}

/**
 * Pure hot-path guard: most sessions carry no git context (only agents with a
 * companion emitter report it), so this rejects the majority before any job
 * is staged. A repository on another host is rejected too — no GitHub call can answer for it.
 */
export function shouldMapPullRequests(
  input: {
    repositoryHost?: string | null;
    repositoryOwner?: string | null;
    repositoryName?: string | null;
    gitBranch?: string | null;
  },
  github: CodingAgentPullRequestMapping,
): boolean {
  if (!github.canMapRepositoryHost(input.repositoryHost ?? "")) return false;
  return Boolean(
    input.repositoryOwner &&
    input.repositoryName &&
    input.gitBranch &&
    input.repositoryOwner.length > 0 &&
    input.repositoryName.length > 0 &&
    input.gitBranch.length > 0,
  );
}

/** Dedup id; host absent, owner/name lowercased, branch and tenant verbatim. */
function pullRequestMappingJobId({
  tenantId,
  state,
}: {
  tenantId: string;
  state: PullRequestMappingTarget;
}): string {
  const repository = `${state.repositoryOwner}/${state.repositoryName}`.toLowerCase();
  return `prmap:${tenantId}:${repository}:${state.gitBranch}`;
}

/** Queue group (same as dedup key); enables ZRANK lookup to hit on new payloads. */
function pullRequestMappingGroupKey({
  tenantId,
  state,
}: {
  tenantId: string;
  state: PullRequestMappingTarget;
}): string {
  return pullRequestMappingJobId({ tenantId, state });
}

/** Handler asks GitHub which PRs hosted the fold's target branch; errors logged/swallowed. */
export function createPullRequestMappingHandler(
  github: CodingAgentPullRequestMapping,
): (
  event: CodingAgentProcessingEvent,
  context: TriggerContext<CodingAgentSessionState>,
) => Promise<void> {
  return async (event, context) => {
    const { tenantId } = context;
    const target = pullRequestMappingTarget({ event, state: context.state }, github);
    if (!shouldMapPullRequests(target, github)) return;

    try {
      await github.requestBranchMapping({
        tenantId,
        repositoryHost: target.repositoryHost ?? "",
        repositoryOwner: target.repositoryOwner!,
        repositoryName: target.repositoryName!,
        headBranch: target.gitBranch!,
      });
    } catch (error) {
      logger.warn(
        {
          error,
          tenantId,
          repositoryOwner: target.repositoryOwner,
          repositoryName: target.repositoryName,
          gitBranch: target.gitBranch,
        },
        "pull-request mapping failed, non-fatal, the next fold retries it",
      );
    }
  };
}

/** The production fold subscriber, shared by composition and policy tests. */
export function createPullRequestMappingSubscriber(
  github: CodingAgentPullRequestMapping,
): SubscriberSpec<CodingAgentProcessingEvent, CodingAgentSessionState> & {
  fold: "codingAgentSession";
  map?: never;
} {
  const targetOf = (event: CodingAgentProcessingEvent, state: unknown) =>
    pullRequestMappingTarget({ event, state }, github);
  return {
    fold: "codingAgentSession",
    runIn: ["worker"],
    when: (event, context) => shouldMapPullRequests(targetOf(event, context.state), github),
    groupKeyFn: (event, state) =>
      pullRequestMappingGroupKey({ tenantId: event.tenantId, state: targetOf(event, state) }),
    ...throttledWindow<CodingAgentProcessingEvent>({
      makeId: (event, state) =>
        pullRequestMappingJobId({ tenantId: event.tenantId, state: targetOf(event, state) }),
      windowMs: PULL_REQUEST_MAPPING_WINDOW_MS,
      // Backlogged events can be immediately dispatchable. Keep the live TTL
      // so their identical branch re-asks still collapse after dispatch.
      shouldSurviveDispatch: true,
    }),
    handler: createPullRequestMappingHandler(github),
  };
}
