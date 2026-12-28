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
 * Every pair the fold kept for the branch this record declared. A batch hands every event its
 * final state, which cannot tell which pair a bare declaration was kept as, so each is mapped;
 * the record's own repository facts narrow them. None: the session's (pull-request-linkage).
 */
export function pullRequestMappingTargets(
  input: { event: CodingAgentProcessingEvent; state: unknown },
  github: CodingAgentPullRequestMapping,
): PullRequestMappingTarget[] {
  const state = pullRequestMappingStateSchema.parse(input.state);
  if (input.event.type !== LOG_FACTS_CONTRIBUTED_EVENT_TYPE) return [state];
  const facts = input.event.data.facts;
  const branch = declaredFact(facts, SESSION_CONTEXT_ATTR.BRANCH);
  if (branch === "") return [state];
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
  const declared = candidates
    .map((pair) => ({ ...pair, gitBranch: pair.branch }))
    .filter((target) => shouldMapPullRequests(target, github));
  return declared.length > 0 ? declared : [state];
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

/**
 * Dedup id; host absent, owner/name lowercased, branch and tenant verbatim;
 * several pairs as a JSON array.
 */
function pullRequestMappingJobId({
  tenantId,
  targets,
}: {
  tenantId: string;
  targets: readonly PullRequestMappingTarget[];
}): string {
  const pairs = [
    ...new Set(
      targets.map((target) => {
        const repository = `${target.repositoryOwner}/${target.repositoryName}`.toLowerCase();
        return `${repository}:${target.gitBranch}`;
      }),
    ),
  ].toSorted();
  // One pair keeps the id it always had; several are JSON, so no branch name can spell them.
  return `prmap:${tenantId}:${pairs.length === 1 ? pairs[0] : JSON.stringify(pairs)}`;
}

/** Queue group (same as dedup key); enables ZRANK lookup to hit on new payloads. */
function pullRequestMappingGroupKey({
  tenantId,
  targets,
}: {
  tenantId: string;
  targets: readonly PullRequestMappingTarget[];
}): string {
  return pullRequestMappingJobId({ tenantId, targets });
}

/** Asks GitHub about each target branch; a failure is logged and a later declaration asks again. */
export function createPullRequestMappingHandler(
  github: CodingAgentPullRequestMapping,
): (
  event: CodingAgentProcessingEvent,
  context: TriggerContext<CodingAgentSessionState>,
) => Promise<void> {
  return async (event, context) => {
    const { tenantId } = context;
    const targets = pullRequestMappingTargets({ event, state: context.state }, github);
    for (const target of targets) {
      if (!shouldMapPullRequests(target, github)) continue;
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
          "pull-request mapping failed, non-fatal, a later declaration asks again",
        );
      }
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
  const targetsOf = (event: CodingAgentProcessingEvent, state: unknown) =>
    pullRequestMappingTargets({ event, state }, github);
  return {
    fold: "codingAgentSession",
    runIn: ["worker"],
    when: (event, context) =>
      targetsOf(event, context.state).some((target) => shouldMapPullRequests(target, github)),
    groupKeyFn: (event, state) =>
      pullRequestMappingGroupKey({ tenantId: event.tenantId, targets: targetsOf(event, state) }),
    ...throttledWindow<CodingAgentProcessingEvent>({
      makeId: (event, state) =>
        pullRequestMappingJobId({ tenantId: event.tenantId, targets: targetsOf(event, state) }),
      windowMs: PULL_REQUEST_MAPPING_WINDOW_MS,
      // Backlogged events can be immediately dispatchable. Keep the live TTL
      // so their identical branch re-asks still collapse after dispatch.
      shouldSurviveDispatch: true,
    }),
    handler: createPullRequestMappingHandler(github),
  };
}
