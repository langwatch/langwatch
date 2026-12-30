import {
  LANGY_WORKER_KEY_ROLE,
  LangySessionKeyScopeError,
  type LangyWorkerKeyRole,
  stripGithubCredentials,
} from "@langwatch/langy-contract";
import { createLogger } from "@langwatch/observability";
import { AggregateProjectIsReadOnlyError } from "@langwatch/project-contract";

import { LangyTurnBaseDependenciesService } from "./langy-turn-base-dependencies.service.ts";
import { type LangyTurnServiceDependencies } from "./langy-turn-shared.service.ts";
import { LangyTurnSharedService } from "./langy-turn-shared.service.ts";

/** The shared turn helpers. Stateless: one instance for the module. */
const LANGY_TURN_SHARED = LangyTurnSharedService.create();

const logger = createLogger("langwatch:langy:turn-warm");

type WarmCredentials = Awaited<
  ReturnType<LangyTurnBaseDependenciesService["resolve"]>
>["credentials"];

/** Private collaborator for the intentionally best-effort panel-open warm path. */
export class LangyTurnWarmService {
  private constructor(private readonly deps: LangyTurnServiceDependencies) {}

  static create(deps: LangyTurnServiceDependencies): LangyTurnWarmService {
    return new LangyTurnWarmService(deps);
  }

  async warmConversationWorker(args: {
    projectId: string;
    session: { user: { id: string } };
    requestedConversationId: string | null;
    modelOverride?: string;
  }): Promise<{ conversationId: string | null; warmed: boolean }> {
    const progress: { conversationId: string | null } = { conversationId: null };
    try {
      return await this.resolveAndWarm({ ...args, progress });
    } catch (error) {
      const { projectId } = args;
      if (error instanceof LangySessionKeyScopeError) {
        logger.debug(
          { error, projectId, conversationId: progress.conversationId },
          "langy warm skipped because its session key lacks scope",
        );
      } else if (error instanceof AggregateProjectIsReadOnlyError) {
        // Expected on every panel open on an aggregate; the first message carries the refusal.
        logger.debug(
          { projectId, code: error.code },
          "langy warm skipped, aggregate project refuses turns",
        );
      } else {
        logger.warn(
          { error, projectId, conversationId: progress.conversationId },
          "langy warm failed; the first message cold-starts the worker",
        );
      }

      return { conversationId: progress.conversationId, warmed: false };
    }
  }

  private async resolveAndWarm({
    projectId,
    session,
    requestedConversationId,
    modelOverride,
    progress,
  }: {
    projectId: string;
    session: { user: { id: string } };
    requestedConversationId: string | null;
    modelOverride?: string;
    progress: { conversationId: string | null };
  }): Promise<{ conversationId: string | null; warmed: boolean }> {
    const { worker } = this.deps;
    const userId = session.user.id;
    const { speculativeConversation, credentials, resolvedModel, keyRole } =
      await LangyTurnBaseDependenciesService.create().resolve({
        deps: this.deps,
        projectId,
        userId,
        session,
        requestedConversationId,
        ...(requestedConversationId ? { adoptConversationId: true } : {}),
        ...(modelOverride ? { modelOverride } : {}),
      });
    const conversationId = speculativeConversation.id;
    progress.conversationId = conversationId;
    const warmModel = modelOverride ?? resolvedModel;
    // A team turn runs on the project's key, which a speculative warm does not mint: its first
    // turn starts the worker, so no person's key ever sits in a team conversation's worker.
    if (!worker || !warmModel || keyRole === LANGY_WORKER_KEY_ROLE.TEAM) {
      return { conversationId, warmed: false };
    }

    const modelsAllowed = await this.deps.credentials.findModelsAllowed({
      projectId,
      organizationId: credentials.organizationId,
    });
    if (modelsAllowed && !modelsAllowed.includes(warmModel)) {
      return { conversationId, warmed: false };
    }

    if (credentials.githubToken) {
      const { allowed } = await this.deps.permits.check({ userId });
      if (!allowed) {
        stripGithubCredentials(credentials);
      }
    }

    // Signature parity with the turn, which sends the same list: a warm worker
    // booted without it is replaced by the first real turn.
    const disabledSkills = await this.deps.skillGates.resolveDisabled({
      userId,
      projectId,
      organizationId: credentials.organizationId,
    });
    if (disabledSkills.length > 0) {
      credentials.disabledSkillIds = disabledSkills;
    }

    const alive = await worker.probe(
      LANGY_TURN_SHARED.buildWorkerProbeArgs({
        projectId,
        actorUserId: userId,
        conversationId,
        model: warmModel,
        credentials,
        disabledSkillIds: disabledSkills,
      }),
    );
    if (alive) {
      return { conversationId, warmed: true };
    }

    await this.startWarm({
      worker,
      session,
      projectId,
      conversationId,
      credentials,
      keyRole,
      warmModel,
    });
    return { conversationId, warmed: true };
  }

  /** Mints the worker's session key and starts the warm without waiting for it. */
  private async startWarm({
    worker,
    session,
    projectId,
    conversationId,
    credentials,
    keyRole,
    warmModel,
  }: {
    worker: NonNullable<LangyTurnServiceDependencies["worker"]>;
    session: { user: { id: string } };
    projectId: string;
    conversationId: string;
    credentials: WarmCredentials;
    /** Never team: a team conversation is not warmed. */
    keyRole: Exclude<LangyWorkerKeyRole, typeof LANGY_WORKER_KEY_ROLE.TEAM>;
    warmModel: string;
  }): Promise<void> {
    // The key the turn's role names, so the worker matches it: a run's keeps the read-only ceiling.
    const isPerson = keyRole === LANGY_WORKER_KEY_ROLE.PERSON;
    const minted = await this.deps.sessionKeys.mint({
      session,
      projectId,
      organizationId: credentials.organizationId,
      ...(isPerson ? {} : { ceiling: "unattended" as const }),
      conversation: { id: conversationId },
    });
    credentials.langwatchApiKey = minted.token;
    credentials.langwatchApiKeyId = minted.apiKeyId;
    void worker
      .warm({
        projectId,
        actorUserId: session.user.id,
        conversationId,
        credentials,
        modelOverride: warmModel,
      })
      .catch((error: unknown) => {
        logger.warn(
          { error, projectId, conversationId },
          "langy warm dispatch failed; the first message cold-starts the worker",
        );
      });
  }
}
