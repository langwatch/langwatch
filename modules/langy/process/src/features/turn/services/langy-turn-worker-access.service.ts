import {
  LANGY_CONVERSATION_VISIBILITY,
  type LangyConversationVisibility,
  type LangyCredentials,
  stripGithubCredentials,
} from "@langwatch/langy-contract";

import { langyPrCapReachedNote } from "../../../rules/langy-ci-follow-up.rules.ts";
import type { LangyTurnAttemptService } from "./langy-turn-attempt.service.ts";
import {
  type LangyTurnServiceDependencies,
  type StartConversationTurnInput,
  LangyTurnSharedService,
} from "./langy-turn-shared.service.ts";

/** The shared turn helpers. Stateless: one instance for the module. */
const LANGY_TURN_SHARED = LangyTurnSharedService.create();

/** What one prepared turn tells the worker-access decision. */
type LangyTurnWorkerAccessArgs = {
  projectId: string;
  userId: string;
  session: StartConversationTurnInput["session"];
  readOnly: boolean;
  /** A team turn runs on the project's key, a private one on the person's (ADR-232 decision 8). */
  visibility: LangyConversationVisibility;
  credentials: LangyCredentials;
  worker: NonNullable<LangyTurnServiceDependencies["worker"]>;
  turnModel: string;
  conversation: { id: string };
  turnId: string;
  holdKey?: string;
  unattended?: Pick<NonNullable<StartConversationTurnInput["unattended"]>, "heldKeyMinRemainingMs">;
  attempt: Pick<LangyTurnAttemptService, "retainSessionKey">;
};

/**
 * The worker probe started ahead of the turn's reads, or skipped for a turn that may not borrow
 * a running worker's key: skipped means "mint its own", not "no worker".
 */
export type LangyEarlyWorkerProbe =
  | { kind: "skipped" }
  | { kind: "started"; alive: Promise<boolean> };

type LangyTurnWorkerAccessOptions = Pick<
  LangyTurnServiceDependencies,
  "credentials" | "sessionKeys" | "permits" | "perDayPrCap"
>;

/**
 * What a turn's worker reaches with: a running worker's key, the project's team key, or a fresh
 * session key of the person's own, and a GitHub token only while the pull request cap allows.
 */
export class LangyTurnWorkerAccessService {
  static create(options: LangyTurnWorkerAccessOptions): LangyTurnWorkerAccessService {
    return new LangyTurnWorkerAccessService(options);
  }

  private constructor(private readonly deps: LangyTurnWorkerAccessOptions) {}

  earlyProbe(
    args: LangyTurnWorkerAccessArgs,
    disabledSkillIds: Promise<string[]>,
  ): LangyEarlyWorkerProbe {
    const needsOwnKey = Boolean(args.credentials.githubToken) || args.readOnly || isTeamTurn(args);
    if (needsOwnKey) return { kind: "skipped" };
    return { kind: "started", alive: this.probe(args, disabledSkillIds) };
  }

  /** Reads today's opened pull requests; only one that opened counts (the PR count subscriber). */
  async checkPrCap(
    args: Pick<LangyTurnWorkerAccessArgs, "credentials" | "userId">,
  ): Promise<string> {
    if (!args.credentials.githubToken) return "";
    const permit = await this.deps.permits.check({ userId: args.userId });
    if (permit.allowed) return "";
    stripGithubCredentials(args.credentials);
    return langyPrCapReachedNote({ perDayPrCap: this.deps.perDayPrCap, resetAt: permit.resetAt });
  }

  async probe(
    args: LangyTurnWorkerAccessArgs,
    disabledSkillIds: Promise<string[]> | string[],
  ): Promise<boolean> {
    return args.worker.probe(
      LANGY_TURN_SHARED.buildWorkerProbeArgs({
        projectId: args.projectId,
        actorUserId: args.userId,
        conversationId: args.conversation.id,
        model: args.turnModel,
        credentials: args.credentials,
        disabledSkillIds: await disabledSkillIds,
      }),
    );
  }

  async ensure(
    args: LangyTurnWorkerAccessArgs,
    probeWorker: () => Promise<boolean>,
  ): Promise<void> {
    // A read-only or team turn never borrows a running worker's key, which may be a person's.
    if (!args.readOnly && !isTeamTurn(args) && (await probeWorker())) return;
    // The read-only ceiling wins over team: the team key can write, so a read-only team turn
    // (a CI follow-up, an unattended run) keeps the read-only key minted below.
    if (isTeamTurn(args) && !args.readOnly) {
      // Rides in the handoff, so a redelivery never recovers a person's key for this turn.
      const minted = await this.deps.credentials.mintTeamTurnKey({
        projectId: args.projectId,
        userId: args.userId,
      });
      args.credentials.langwatchApiKey = minted.token;
      delete args.credentials.langwatchApiKeyId;
      return;
    }

    const minted = await this.deps.sessionKeys.mint({
      session: args.session,
      projectId: args.projectId,
      organizationId: args.credentials.organizationId,
      ...(args.readOnly ? { ceiling: "unattended" as const } : {}),
      holdKey: args.holdKey,
      heldKeyMinRemainingMs: args.unattended?.heldKeyMinRemainingMs,
      conversation: { id: args.conversation.id, turnId: args.turnId },
    });
    args.credentials.langwatchApiKey = minted.token;
    args.credentials.langwatchApiKeyId = minted.apiKeyId;
    args.attempt.retainSessionKey(minted.apiKeyId, args.holdKey);
  }
}

function isTeamTurn(args: Pick<LangyTurnWorkerAccessArgs, "visibility">): boolean {
  return args.visibility === LANGY_CONVERSATION_VISIBILITY.TEAM;
}
