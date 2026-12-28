import {
  LANGY_WORKER_KEY_ROLE,
  type LangyCredentials,
  type LangyWorkerKeyRole,
  stripGithubCredentials,
} from "@langwatch/langy-contract";

import { langyPrCapReachedNote } from "../../../rules/langy-ci-follow-up.rules.ts";
import type { AskTeam } from "../../../services/langy-team-read-gate.service.ts";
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
  credentials: LangyCredentials;
  /** The key the turn runs on, decided once per turn (ADR-232 decision 8). */
  keyRole: LangyWorkerKeyRole;
  /** The turn's one team answer: the team key is minted on it, never on a second ask. */
  team: AskTeam;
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
 * a running worker's key (a team, read-only or GitHub turn): skipped means "mint its own".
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
    const needsOwnKey = Boolean(args.credentials.githubToken) || !isPersonTurn(args);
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

  /** Mints the key the turn's role names. */
  async ensure(
    args: LangyTurnWorkerAccessArgs,
    probeWorker: () => Promise<boolean>,
  ): Promise<void> {
    switch (args.keyRole) {
      case LANGY_WORKER_KEY_ROLE.PERSON:
        // Only a person's turn borrows a running worker's key: the worker keeps a person's key.
        if (await probeWorker()) return;
        return this.mintSessionKey({ args, readOnly: false });
      case LANGY_WORKER_KEY_ROLE.READ_ONLY:
        return this.mintSessionKey({ args, readOnly: true });
      case LANGY_WORKER_KEY_ROLE.TEAM:
        return this.mintTeamKey(args);
      default: {
        // A role missing at run time (an old caller, a cast) must not start a keyless worker.
        const unknownRole: never = args.keyRole;
        throw new Error(`Langy turn has no known key role (got ${String(unknownRole)})`);
      }
    }
  }

  /** Rides in the handoff, so a redelivery never recovers a person's key for this turn. */
  private async mintTeamKey(args: LangyTurnWorkerAccessArgs): Promise<void> {
    const minted = await this.deps.credentials.mintTeamTurnKey({
      projectId: args.projectId,
      organizationId: args.credentials.organizationId,
      userId: args.userId,
      conversation: { id: args.conversation.id, turnId: args.turnId },
      team: await args.team(),
    });
    args.credentials.langwatchApiKey = minted.token;
    delete args.credentials.langwatchApiKeyId;
  }

  private async mintSessionKey({
    args,
    readOnly,
  }: {
    args: LangyTurnWorkerAccessArgs;
    readOnly: boolean;
  }): Promise<void> {
    const minted = await this.deps.sessionKeys.mint({
      session: args.session,
      projectId: args.projectId,
      organizationId: args.credentials.organizationId,
      ...(readOnly ? { ceiling: "unattended" as const } : {}),
      holdKey: args.holdKey,
      heldKeyMinRemainingMs: args.unattended?.heldKeyMinRemainingMs,
      conversation: { id: args.conversation.id, turnId: args.turnId },
      ...(args.credentials.startedByApiKeyId
        ? { requestingApiKeyId: args.credentials.startedByApiKeyId }
        : {}),
    });
    args.credentials.langwatchApiKey = minted.token;
    args.credentials.langwatchApiKeyId = minted.apiKeyId;
    args.attempt.retainSessionKey(minted.apiKeyId, args.holdKey);
  }
}

function isPersonTurn(args: Pick<LangyTurnWorkerAccessArgs, "keyRole">): boolean {
  return args.keyRole === LANGY_WORKER_KEY_ROLE.PERSON;
}
