/**
 * Rotating and re-scoping the CLI sessions a device grant minted.
 * @see specs/ai-gateway/governance/cli-login.feature
 */

import { type CliSessionRevocationCause } from "@langwatch/api-key-contract";
import { CliDeviceFlowRefusedError, refreshRequestSchema } from "@langwatch/auth-contract";
import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";

import {
  posted,
  isProjectGone,
  answer,
  type CliDeviceFlowAnswer,
} from "../rules/cli-device-flow.rules.ts";
import type { CliLogin } from "../rules/cli-login.rules.ts";
import type { AuthDirectoryProject } from "./cli-device-directory.service.ts";
import type { CliDeviceFlowCollaborators } from "./cli-device-flow.service.ts";
import type { CliDeviceLoginService } from "./cli-device-login.service.ts";
import type { CliRotationOutcome } from "./cli-device-rotation-replay.service.ts";
import { type CliRefreshTokenRecord, type CliMintedSession } from "./cli-device-session.service.ts";

const logger = createLogger("langwatch:auth-cli");

/** One OAuth refusal, in the two-field shape RFC 8628 clients parse. */
function refused(error: string, description: string, status: number): CliDeviceFlowRefusedError {
  return new CliDeviceFlowRefusedError({
    refusal: { error, error_description: description },
    httpStatus: status,
  });
}

/**
 * Sliding-window rotation. A rotation mints a new credential pair, so it
 * re-derives membership the way the other minting endpoints do.
 */
async function refresh({
  flow,
  logins,
  raw,
}: {
  flow: CliDeviceFlowCollaborators;
  logins: CliDeviceLoginService;
  raw: string;
}): Promise<CliDeviceFlowAnswer> {
  const parsed = refreshRequestSchema.safeParse(posted(raw));

  if (!parsed.success) throw refused("invalid_request", "refresh_token is required", 400);

  const rotated = await rotateRefreshToken({
    flow,
    logins,
    refreshToken: parsed.data.refresh_token,
    projectRef: parsed.data.project_id ?? parsed.data.project_slug,
  });

  return answer({
    access_token: rotated.accessToken,
    token_type: "Bearer",
    expires_in: rotated.accessTtlSeconds,
    refresh_token: rotated.refreshToken,
    refresh_expires_in: rotated.refreshTtlSeconds,
    ...(rotated.project ? { project: rotated.project } : {}),
    ...(rotated.login ? { login: rotated.login } : {}),
  });
}

/** A rotated or forked pair, and the project it is capped at where it is capped at one. */
export type CliRotatedSession = CliMintedSession &
  Readonly<{
    project?: Readonly<{ id: string; slug: string; name: string }>;
    /** A multi-organization login's answer (ADR-210), keys minted at this rotation included. */
    login?: Readonly<Record<string, unknown>>;
  }>;

/** One rotation of a refresh token, for the CLI's `/refresh` and for any peer holding a pair. */
async function rotateRefreshToken({
  flow,
  logins,
  refreshToken,
  projectRef,
}: {
  flow: CliDeviceFlowCollaborators;
  logins: CliDeviceLoginService;
  refreshToken: string;
  /** A project id or slug to re-scope the rotated pair to; the person's access is checked. */
  projectRef?: string | undefined;
}): Promise<CliRotatedSession> {
  const { session, replayed } = await flow.sessions().rotateOnce({
    refreshToken,
    rotate: async (remember) => {
      const record = await flow.sessions().getRefreshToken(refreshToken);
      if (record.login && projectRef === undefined && record.project_id === undefined) {
        return rotateLogin({ flow, logins, refreshToken, record, login: record.login, remember });
      }
      return rotateClaimed({ flow, refreshToken, record, projectRef, remember });
    },
  });

  return replayed ? getReplayedRotation({ flow, remembered: session, projectRef }) : session;
}

/**
 * The pair a spent token's rotation minted, while in its window, asked for the same project,
 * and its session still live: a logout, revocation or offboarding since then refuses it.
 */
async function getReplayedRotation({
  flow,
  remembered,
  projectRef,
}: {
  flow: CliDeviceFlowCollaborators;
  remembered: CliRotatedSession;
  projectRef: string | undefined;
}): Promise<CliRotatedSession> {
  const { project } = remembered;
  if (projectRef !== undefined && projectRef !== project?.id && projectRef !== project?.slug) {
    throw refused("invalid_grant", "Refresh token is invalid or revoked", 401);
  }

  // The pair's own refresh token is the session's liveness: logout and revocation drop it. The
  // pair is admitted, and its project re-proved, exactly as presenting that pair would be.
  const record = await flow.sessions().getRefreshToken(remembered.refreshToken);
  if (record.login) {
    // Its parts were re-proved by the rotation a moment ago; a logout since drops the token.
    if (nowInstant().epochMilliseconds > record.expires_at) {
      throw refused("invalid_grant", "Refresh token has expired", 401);
    }
    return remembered;
  }
  await assertSessionAdmitted({ flow, refreshToken: remembered.refreshToken, record });
  if (project !== undefined) await reScopedProjectOf({ flow, record, projectRef: project.id });

  logger.info(
    { userId: record.user_id, organizationId: record.organization_id },
    "answering a repeated refresh with the pair its rotation minted",
  );

  return remembered;
}

/** Refuses a rotation the session may no longer make; answers the anchor and policy it used. */
async function assertSessionAdmitted({
  flow,
  refreshToken: refresh_token,
  record,
}: {
  flow: CliDeviceFlowCollaborators;
  refreshToken: string;
  record: CliRefreshTokenRecord;
}): Promise<{ sessionAnchorMs: number; maxDurationDays: number }> {
  if (nowInstant().epochMilliseconds > record.expires_at) {
    await flow.sessions().dropRefreshToken(refresh_token);
    await retireSessionKey({ flow, record, cause: "expired" });

    throw refused("invalid_grant", "Refresh token has expired", 401);
  }

  // Enforce the admin-configured maximum session duration. The anchor is
  // `client_info.session_started_at` (set at exchange and preserved across
  // rotations), falling back to the record's issue time for sessions started
  // before device metadata was captured.
  const sessionAnchorMs = record.client_info?.session_started_at ?? record.issued_at;
  const maxDurationDays = await flow.directory().maxSessionDurationDays(record.organization_id);

  if (maxDurationDays > 0) {
    const sessionAgeMs = nowInstant().epochMilliseconds - sessionAnchorMs;

    if (sessionAgeMs > maxDurationDays * 24 * 60 * 60 * 1000) {
      // Reject AND invalidate the old refresh token, so no further rotation is
      // attempted. The CLI gets 401 and wipes local state.
      await flow.sessions().dropRefreshToken(refresh_token);
      await retireSessionKey({ flow, record, cause: "expired" });
      logger.info(
        {
          userId: record.user_id,
          organizationId: record.organization_id,
          sessionAgeDays: Math.round(sessionAgeMs / 86_400_000),
          maxDurationDays,
        },
        "rejecting refresh: session exceeded org max-duration policy",
      );

      throw refused(
        "invalid_grant",
        `Session exceeded organization max-duration policy of ${maxDurationDays} days. Please run \`langwatch login\` to start a new session.`,
        401,
      );
    }
  }

  // A person who is deactivated or loses their seat gets no new pair. Their
  // access bearer is already refused on its next read (cli-device-access), so
  // this drops the refresh token and its session key too.
  const activeMembership = await flow.directory().hasActiveMembership({
    userId: record.user_id,
    organizationId: record.organization_id,
  });

  if (!activeMembership) {
    await flow.sessions().dropRefreshToken(refresh_token);
    // Not `expired`: the session had time left and lost its person instead.
    await retireSessionKey({ flow, record, cause: "offboarded" });
    logger.info(
      { userId: record.user_id, organizationId: record.organization_id },
      "rejecting refresh: caller is not an active member of the organization",
    );

    throw refused(
      "invalid_grant",
      "Your access to this organization is no longer active. Please run `langwatch login` to start a new session.",
      401,
    );
  }

  return { sessionAnchorMs, maxDurationDays };
}

/** The key's expiry slides with the refresh window, best effort (main `auth-cli.ts:1549-1568`). */
async function extendKeyExpiry({
  flow,
  record,
  sessionAnchorMs,
  maxDurationDays,
}: {
  flow: CliDeviceFlowCollaborators;
  record: CliRefreshTokenRecord;
  sessionAnchorMs: number;
  maxDurationDays: number;
}): Promise<void> {
  if (record.cli_api_key_id) {
    try {
      await flow.apiKeys().extendCliLoginKeyExpiry({
        apiKeyId: record.cli_api_key_id,
        userId: record.user_id,
        organizationId: record.organization_id,
        sessionStartedAtMs: sessionAnchorMs,
        maxSessionDurationDays: maxDurationDays,
        refreshWindowMs: flow.sessions().refreshTokenTtlSeconds * 1000,
      });
    } catch (error) {
      logger.warn(
        { error, apiKeyId: record.cli_api_key_id, userId: record.user_id },
        "[auth-cli] could not extend the CLI login key's expiry on refresh",
      );
    }
  }
}

/**
 * A refused refresh ends the session, so its login key and the ingest keys under it go now
 * (main's `retireExpiredSessionKey`); best effort, the hourly reaper is the backstop.
 */
async function retireSessionKey({
  flow,
  record,
  cause,
}: {
  flow: CliDeviceFlowCollaborators;
  record: CliRefreshTokenRecord;
  cause: CliSessionRevocationCause;
}): Promise<void> {
  if (!record.cli_api_key_id) return;

  try {
    await flow.apiKeys().revokeCliSessionKey({
      apiKeyId: record.cli_api_key_id,
      userId: record.user_id,
      organizationId: record.organization_id,
      cause,
    });
  } catch (error) {
    logger.warn(
      { error, apiKeyId: record.cli_api_key_id, userId: record.user_id },
      "[auth-cli] could not revoke the CLI login key of a refused refresh",
    );
  }
}

/**
 * A multi-organization login's rotation (ADR-210): every part is re-proved on its own, so
 * losing one organization ends the login there only. With no part left the session ends.
 */
async function rotateLogin({
  flow,
  logins,
  refreshToken,
  record,
  login,
  remember,
}: {
  flow: CliDeviceFlowCollaborators;
  logins: CliDeviceLoginService;
  refreshToken: string;
  record: CliRefreshTokenRecord;
  login: CliLogin;
  remember: (rotated: CliRotatedSession) => Promise<void>;
}): Promise<CliRotationOutcome> {
  if (nowInstant().epochMilliseconds > record.expires_at) {
    await flow.sessions().dropRefreshToken(refreshToken);
    await logins.endLogin({ userId: record.user_id, login });
    throw refused("invalid_grant", "Refresh token has expired", 401);
  }

  const admitted = await logins.admitLogin({ record, login });
  if (admitted.kind === "lost_everywhere") {
    await flow.sessions().dropRefreshToken(refreshToken);
    logger.info(
      { userId: record.user_id },
      "rejecting refresh: the login no longer reaches any organization",
    );
    throw refused(
      "invalid_grant",
      "This login no longer reaches any organization. Please run `langwatch login` to start a new session.",
      401,
    );
  }

  const rotated = await flow.sessions().mintSession({
    userId: record.user_id,
    organizationId: admitted.homeOrganizationId,
    clientInfo: record.client_info,
    cliApiKeyId: admitted.homeApiKeyId,
    familyId: record.family_id,
    parentFamilyId: record.parent_family_id,
    login: admitted.login,
  });
  const answered: CliRotatedSession = {
    ...rotated,
    login: await logins.answerFor({
      userId: record.user_id,
      login: admitted.login,
      homeOrganizationId: admitted.homeOrganizationId,
      minted: admitted.minted,
    }),
  };

  // Shared before the drop, so a retry never finds the token gone and its pair not yet held.
  await remember(answered);
  await flow.sessions().dropRefreshToken(refreshToken);

  return { rotated: answered };
}

/** The rotation a held claim buys: re-proves the session, then rotates or forks it. */
async function rotateClaimed({
  flow,
  refreshToken: refresh_token,
  record,
  projectRef,
  remember,
}: {
  flow: CliDeviceFlowCollaborators;
  refreshToken: string;
  record: CliRefreshTokenRecord;
  projectRef: string | undefined;
  /** Shares the rotated pair for the replay window, before the old token is dropped. */
  remember: (rotated: CliRotatedSession) => Promise<void>;
}): Promise<CliRotationOutcome> {
  const { sessionAnchorMs, maxDurationDays } = await assertSessionAdmitted({
    flow,
    refreshToken: refresh_token,
    record,
  });

  // Checked before anything is dropped: a refusal leaves the refresh token valid. A bound
  // project is re-proved on every rotation; a locked one never moves.
  const targetRef = projectRef ?? record.project_id;
  const scoped =
    targetRef === undefined
      ? undefined
      : await reScopedProjectOf({ flow, record, projectRef: targetRef });

  // A re-scope forks a locked child filed under the parent's family, so the parent's end is
  // the child's; the parent pair stays valid.
  const project = scoped && { id: scoped.id, slug: scoped.slug, name: scoped.name };
  if (project !== undefined && project.id !== record.project_id) {
    const child = await flow.sessions().mintSession({
      userId: record.user_id,
      organizationId: record.organization_id,
      projectId: project.id,
      projectLocked: true,
      clientInfo: record.client_info,
      parentFamilyId: await flow.sessions().familyOf({ refreshToken: refresh_token, record }),
    });

    // Never shared: the parent stays live, so its retry simply forks again.
    return { forked: { ...child, project } };
  }

  // `session_started_at` and the CLI key id are carried across so the devices
  // inventory keeps its anchor and logout can still revoke the key.
  const rotated = await flow.sessions().mintSession({
    userId: record.user_id,
    organizationId: record.organization_id,
    projectId: project?.id,
    projectLocked: record.project_locked,
    clientInfo: record.client_info,
    cliApiKeyId: record.cli_api_key_id,
    familyId: record.family_id,
    parentFamilyId: record.parent_family_id,
  });

  await extendKeyExpiry({ flow, record, sessionAnchorMs, maxDurationDays });

  // Shared before the drop, so a retry never finds the token gone and its pair not yet held.
  const answered = project ? { ...rotated, project } : rotated;
  await remember(answered);
  await flow.sessions().dropRefreshToken(refresh_token);

  return { rotated: answered };
}

/** The project a rotation re-scopes to, refused unless the person can view it. */
async function reScopedProjectOf({
  flow,
  record,
  projectRef,
}: {
  flow: CliDeviceFlowCollaborators;
  record: CliRefreshTokenRecord;
  projectRef: string;
}): Promise<AuthDirectoryProject> {
  const project = await flow
    .directory()
    .getLiveProjectByRef({ projectRef, organizationId: record.organization_id })
    .catch((error: unknown) => {
      if (isProjectGone(error)) return null;
      throw error;
    });
  const reaches =
    project !== null &&
    (!record.project_locked || project.id === record.project_id) &&
    (await personReachesProject({ flow, userId: record.user_id, project }));

  // One answer for a missing project, a locked session and one the person cannot reach.
  if (!project || !reaches) {
    throw refused("forbidden", "Project not found or you do not have access to it", 403);
  }

  return project;
}

/** `project:view`, and another person's personal workspace never, whatever the grant says. */
async function personReachesProject({
  flow,
  userId,
  project,
}: {
  flow: CliDeviceFlowCollaborators;
  userId: string;
  project: Readonly<{ id: string; isPersonal: boolean; ownerUserId: string | null }>;
}): Promise<boolean> {
  if (project.isPersonal && project.ownerUserId !== userId) return false;

  return flow.canViewProject({ userId, projectId: project.id });
}

/**
 * A session a sign-in outside the device grant approved (hosted MCP): capped at one project the
 * person still reaches as an active member, and locked there, so no rotation re-scopes it.
 */
async function issueLockedProjectSession({
  flow,
  userId,
  organizationId,
  projectId,
  clientLabel,
}: {
  flow: CliDeviceFlowCollaborators;
  userId: string;
  organizationId: string;
  projectId: string;
  clientLabel: string;
}): Promise<CliMintedSession> {
  const project = await flow
    .directory()
    .getLiveProject({ projectId, organizationId })
    .catch((error: unknown) => {
      if (isProjectGone(error)) return null;
      throw error;
    });
  const reaches =
    project !== null &&
    (await flow.directory().hasActiveMembership({ userId, organizationId })) &&
    (await personReachesProject({ flow, userId, project }));
  if (!project || !reaches) {
    throw refused("access_denied", "You no longer have access to the selected project", 403);
  }

  return flow.sessions().mintSession({
    userId,
    organizationId,
    projectId: project.id,
    projectLocked: true,
    clientInfo: { device_label: clientLabel, session_started_at: nowInstant().epochMilliseconds },
  });
}

/** Rotating and re-scoping the CLI sessions a device grant minted. */
export class CliDeviceRotationService {
  static create({
    flow,
    logins,
  }: {
    flow: CliDeviceFlowCollaborators;
    logins: CliDeviceLoginService;
  }): CliDeviceRotationService {
    return new CliDeviceRotationService(flow, logins);
  }

  private constructor(
    private readonly flow: CliDeviceFlowCollaborators,
    private readonly logins: CliDeviceLoginService,
  ) {}

  refreshSession({ raw }: { raw: string }): Promise<CliDeviceFlowAnswer> {
    return refresh({ flow: this.flow, logins: this.logins, raw });
  }

  rotateSession({ refreshToken }: { refreshToken: string }): Promise<CliRotatedSession> {
    return rotateRefreshToken({ flow: this.flow, logins: this.logins, refreshToken });
  }

  issueProjectSession(
    input: WithoutFlow<Parameters<typeof issueLockedProjectSession>[0]>,
  ): Promise<CliMintedSession> {
    return issueLockedProjectSession({ flow: this.flow, ...input });
  }
}

type WithoutFlow<Input> = Omit<Input, "flow">;
