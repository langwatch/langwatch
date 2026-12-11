import { RUN_KEY_MAX_REMAINING_MS, type ApiKeyApi } from "@langwatch/api-key-contract";
import {
  LANGY_TEAM_KEY_PERMISSIONS,
  LangyCredentialResolutionError,
  langyEgressAllowlistSchema,
  type LangyConversationVisibility,
  type LangyCredentialSession,
  type LangyMirrorTier,
  type LangyWorkerCredentials,
  ensureGatewayV1BaseUrl,
  resolveActingGithubLogin,
  resolveLangyMirrorTier,
} from "@langwatch/langy-contract";
import { z } from "zod";

import type { LangyCredentialRepository } from "../repositories/langy-credential.repository.ts";
import type { LangyTeamAccessService } from "./langy-team-access.service.ts";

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
  /** Mints a team turn's key: nobody's, held to its project. */
  teamKeys: Pick<ApiKeyApi, "mintRunKey">;
  teamAccess: Pick<LangyTeamAccessService, "isTeamMember">;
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
    visibility = "private",
  }: {
    projectId: string;
    session: LangyCredentialSession;
    mintSessionKey?: boolean;
    /** False for an unattended turn, which may read LangWatch and reach nothing else. */
    mintGithubToken?: boolean;
    repositoryFullName?: string;
    /**
     * A team turn runs on the scope's key, a private one on the person's (ADR-232 decision 8).
     * Absent means `private`: today's callers keep the person's own access.
     */
    visibility?: LangyConversationVisibility;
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
      ? await this.mintTurnKey({
          projectId,
          organizationId: project.organizationId,
          session,
          visibility,
        })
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

  private mintTurnKey({
    projectId,
    organizationId,
    session,
    visibility,
  }: {
    projectId: string;
    organizationId: string;
    session: LangyCredentialSession;
    visibility: LangyConversationVisibility;
  }): Promise<{ token: string; apiKeyId?: string }> {
    if (visibility === "team") return this.mintTeamKey({ projectId, userId: session.user.id });

    return this.mintSessionKey({ projectId, organizationId, session });
  }

  /**
   * A team turn's key: no person owns it, and it reads and writes in its project and nowhere else
   * (ADR-232 decision 8). Asked only by a team member, checked here so no caller can widen a
   * person's access by calling a turn a team turn.
   */
  private async mintTeamKey({
    projectId,
    userId,
  }: {
    projectId: string;
    userId: string;
  }): Promise<{ token: string }> {
    if (!(await this.deps.teamAccess.isTeamMember({ userId, projectId }))) {
      throw new LangyCredentialResolutionError(
        "Only a member of this project's team can ask in a team conversation. Ask in a private conversation instead.",
      );
    }

    try {
      const token = await this.deps.teamKeys.mintRunKey({
        userId: null,
        projectId,
        permissions: [...LANGY_TEAM_KEY_PERMISSIONS],
        minRemainingMs: RUN_KEY_MAX_REMAINING_MS,
      });

      return { token };
    } catch (error) {
      this.deps.errors?.report(error, {
        projectId,
        userId,
        context: "mintRunKey:LangyCredentialService.getOrProvision",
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
