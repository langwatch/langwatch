import {
  LANGY_TEAM_API_KEY_NAME,
  RUN_KEY_MAX_REMAINING_MS,
  type ApiKeyApi,
} from "@langwatch/api-key-contract";
import {
  LANGY_TEAM_KEY_PERMISSIONS,
  LangyCredentialResolutionError,
  langyEgressAllowlistSchema,
  type LangyCredentialSession,
  type LangyMirrorTier,
  type LangyWorkerCredentials,
  ensureGatewayV1BaseUrl,
  resolveActingGithubLogin,
  resolveLangyMirrorTier,
} from "@langwatch/langy-contract";
import { nowInstant, toDate } from "@langwatch/time";
import { z } from "zod";

import type { LangyCredentialRepository } from "../repositories/langy-credential.repository.ts";
import type { LangyDeleteConfirmationRepository } from "../repositories/langy-delete-confirmation.repository.ts";
import { LANGY_TEAM_READ, type LangyTeamReadAnswer } from "./langy-team-read-gate.service.ts";

/** A team conversation's key outlives every turn that starts on it and expires on its own. */
const TEAM_KEY_LIFETIME_MS = 6 * 60 * 60 * 1000;

const virtualKeyConfigSchema = z
  .object({ modelsAllowed: z.array(z.string()).nullable().default(null) })
  .passthrough();

export interface LangySessionKeyMintingService {
  mint(input: {
    session: LangyCredentialSession;
    projectId: string;
    organizationId: string;
    ceiling?: "full" | "unattended";
  }): Promise<{ token: string; apiKeyId: string }>;
  revokeManaged(input: {
    apiKeyId: string;
    projectId: string;
  }): Promise<"revoked" | "already_revoked" | "not_found" | "refused">;
}

export interface LangyVirtualKeyService {
  provision(input: {
    projectId: string;
    organizationId: string;
    actorUserId: string;
  }): Promise<string>;
}

export interface LangyGithubService {
  readonly enabled: boolean;
  /** Empty where the integration mints nothing for this organization or repository. */
  findTurnTokens(input: {
    organizationId: string;
    repositoryFullName?: string;
  }): Promise<{ token: string; repoScopeKey: string }[]>;
}

export interface LangyCredentialRuntimeService {
  readonly workerCallbackUrl: string | undefined;
  readonly workerGatewayBaseUrl: string | undefined;
  readonly mirrorProjectId: string | undefined;
}

export interface LangyCredentialErrorReporter {
  report(error: unknown, input: { projectId: string; userId: string; context: string }): void;
}

type LangyCredentialServiceOptions = {
  repository: LangyCredentialRepository;
  sessionKeys: LangySessionKeyMintingService;
  /** Mints a team conversation's key: no person's, held to its project. */
  teamKeys: Pick<ApiKeyApi, "createHeld">;
  /** Where that key's conversation is written, so a delete it asks for shows its card there. */
  teamKeyBindings: Pick<LangyDeleteConfirmationRepository, "saveKeyBinding">;
  virtualKeys: LangyVirtualKeyService;
  github: LangyGithubService;
  runtime: LangyCredentialRuntimeService;
  errors?: LangyCredentialErrorReporter;
};

/** Coordinates the worker credential envelope from injected feature ports. */
export class LangyCredentialService {
  private constructor(private readonly deps: LangyCredentialServiceOptions) {}

  static create(options: LangyCredentialServiceOptions): LangyCredentialService {
    return new LangyCredentialService(options);
  }

  async getOrProvision({
    projectId,
    session,
    mintSessionKey = true,
    mintGithubToken = true,
    repositoryFullName,
  }: {
    projectId: string;
    session: LangyCredentialSession;
    mintSessionKey?: boolean;
    /** False for an unattended turn, which may read LangWatch and reach nothing else. */
    mintGithubToken?: boolean;
    repositoryFullName?: string;
  }): Promise<LangyWorkerCredentials> {
    const project = await this.deps.repository.getProject(projectId);

    const langwatchEndpoint = this.deps.runtime.workerCallbackUrl;
    const gatewayBaseUrl = this.deps.runtime.workerGatewayBaseUrl;
    if (!langwatchEndpoint) {
      throw new Error("Langy worker callback origin is not configured");
    }

    if (!gatewayBaseUrl) {
      throw new Error("Langy gateway base URL is not configured");
    }

    const sessionKey = mintSessionKey
      ? await this.mintSessionKey({ projectId, organizationId: project.organizationId, session })
      : null;

    const llmVirtualKey = await this.deps.virtualKeys.provision({
      projectId,
      organizationId: project.organizationId,
      actorUserId: session.user.id,
    });

    const github = mintGithubToken
      ? await this.tryMintGithubToken({
          projectId,
          organizationId: project.organizationId,
          session,
          ...(repositoryFullName ? { repositoryFullName } : {}),
        })
      : {};

    return {
      ...(sessionKey?.token ? { langwatchApiKey: sessionKey.token } : {}),
      ...(sessionKey?.apiKeyId ? { langwatchApiKeyId: sessionKey.apiKeyId } : {}),
      llmVirtualKey,
      langwatchEndpoint,
      gatewayBaseUrl: ensureGatewayV1BaseUrl(gatewayBaseUrl),
      organizationId: project.organizationId,
      ...github,
    };
  }

  /**
   * The session-scoped API key this turn runs under. A scope refusal is the caller's to act on, so
   * it keeps its own message; every other failure is reported and answered generically.
   */
  private async mintSessionKey({
    projectId,
    organizationId,
    session,
  }: {
    projectId: string;
    organizationId: string;
    session: LangyCredentialSession;
  }): Promise<{ token: string; apiKeyId: string }> {
    try {
      const minted = await this.deps.sessionKeys.mint({ session, projectId, organizationId });

      return { token: minted.token, apiKeyId: minted.apiKeyId };
    } catch (error) {
      if (error instanceof Error && error.name === "LangySessionKeyScopeError") {
        throw new LangyCredentialResolutionError(error.message);
      }

      this.deps.errors?.report(error, {
        projectId,
        userId: session.user.id,
        context: "mintLangySessionApiKey:LangyCredentialService.getOrProvision",
      });

      throw new LangyCredentialResolutionError(
        `Failed to mint a Langy session key for project ${projectId}.`,
      );
    }
  }

  /**
   * A team turn's key: no person owns it, and it reads and writes in its project and nowhere else
   * (ADR-232 decision 8). Minted only on the turn's live team answer, so a team turn never widens
   * a person's access. One key per conversation: a delete it asks for shows its card there.
   */
  async mintTeamTurnKey({
    projectId,
    organizationId,
    userId,
    conversation,
    team,
  }: {
    projectId: string;
    organizationId: string;
    userId: string;
    conversation: { id: string; turnId: string };
    /** The turn's one team answer: anything but member is refused. */
    team: LangyTeamReadAnswer;
  }): Promise<{ token: string }> {
    if (team !== LANGY_TEAM_READ.MEMBER) {
      throw new LangyCredentialResolutionError(
        "Only a member of this project's team can ask in a team conversation. Ask in a private conversation instead.",
      );
    }

    try {
      const { token, apiKeyId } = await this.deps.teamKeys.createHeld({
        holdKey: `langy-team-conversation:${projectId}:${conversation.id}`,
        minRemainingMs: RUN_KEY_MAX_REMAINING_MS,
        key: {
          isSystemManaged: true,
          name: LANGY_TEAM_API_KEY_NAME,
          description:
            "Short-lived key for one Langy team conversation. Reads and writes in this project " +
            "only and expires by itself.",
          userId: null,
          createdByUserId: null,
          organizationId,
          permissionMode: "restricted",
          permissions: [...LANGY_TEAM_KEY_PERMISSIONS],
          bindings: [{ role: "CUSTOM", scopeType: "PROJECT", scopeId: projectId }],
          expiresAt: toDate(nowInstant().add({ milliseconds: TEAM_KEY_LIFETIME_MS })),
        },
      });
      // The key is not handed out unbound: the delete gate shows its card in that conversation.
      await this.deps.teamKeyBindings.saveKeyBinding({
        apiKeyId,
        binding: { projectId, conversationId: conversation.id, turnId: conversation.turnId },
        ttlSeconds: TEAM_KEY_LIFETIME_MS / 1000,
      });

      return { token };
    } catch (error) {
      this.deps.errors?.report(error, {
        projectId,
        userId,
        context: "createHeld:LangyCredentialService.mintTeamTurnKey",
      });

      throw new LangyCredentialResolutionError(
        `Failed to mint a Langy team key for project ${projectId}.`,
      );
    }
  }

  /**
   * The GitHub half of a turn's credentials, best-effort: the integration may be off, may decline
   * to mint, or may fail, and none of those stops a turn that has everything else it needs.
   */
  private async tryMintGithubToken({
    projectId,
    organizationId,
    session,
    repositoryFullName,
  }: {
    projectId: string;
    organizationId: string;
    session: LangyCredentialSession;
    repositoryFullName?: string;
  }): Promise<{ githubToken?: string; githubLogin?: string; githubRepoScopeKey?: string }> {
    if (!this.deps.github.enabled) {
      return {};
    }

    try {
      const [minted] = await this.deps.github.findTurnTokens({
        organizationId,
        ...(repositoryFullName ? { repositoryFullName } : {}),
      });
      if (!minted) {
        return {};
      }

      const githubLogin = resolveActingGithubLogin(session);

      return {
        githubToken: minted.token,
        githubRepoScopeKey: minted.repoScopeKey,
        ...(githubLogin ? { githubLogin } : {}),
      };
    } catch (error) {
      this.deps.errors?.report(error, {
        projectId,
        userId: session.user.id,
        context: "findTurnTokens:LangyCredentialService.getOrProvision",
      });

      return {};
    }
  }

  async findModelsAllowedForProject(projectId: string): Promise<string[] | null> {
    let project: { organizationId: string };
    try {
      project = await this.deps.repository.getProject(projectId);
    } catch (error) {
      if (LangyCredentialResolutionError.is(error)) return null;
      throw error;
    }

    return this.findModelsAllowed({
      projectId,
      organizationId: project.organizationId,
    });
  }

  revokeWorkerSessionKey(input: {
    apiKeyId: string;
    projectId: string;
  }): Promise<"revoked" | "already_revoked" | "not_found" | "refused"> {
    return this.deps.sessionKeys.revokeManaged(input);
  }

  async findModelsAllowed(input: {
    projectId: string;
    organizationId: string;
  }): Promise<string[] | null> {
    const [config] = await this.deps.repository.findVirtualKeyConfigs(input);
    if (config == null) {
      return null;
    }

    const allowed = virtualKeyConfigSchema.parse(config ?? {}).modelsAllowed;

    return allowed && allowed.length > 0 ? allowed : null;
  }

  async resolveMirrorTier({ projectId }: { projectId: string }): Promise<LangyMirrorTier> {
    return resolveLangyMirrorTier(
      { projectId },
      { LANGY_MIRROR_PROJECT_ID: this.deps.runtime.mirrorProjectId },
    );
  }

  async findEgressAllowlist({ projectId }: { projectId: string }): Promise<string[] | null> {
    const [value] = await this.deps.repository.findEgressAllowlists(projectId);
    if (value == null) {
      return null;
    }

    const parsed = langyEgressAllowlistSchema.parse(value);

    return parsed.length > 0 ? parsed : null;
  }

  async setEgressAllowlist({
    projectId,
    allowlist,
  }: {
    projectId: string;
    allowlist: string[];
  }): Promise<string[]> {
    const normalized = allowlist.map((host) => host.trim().replace(/\.$/, "").toLowerCase());
    await this.deps.repository.saveEgressAllowlist(
      projectId,
      normalized.length > 0 ? normalized : null,
    );

    return normalized;
  }
}
