/**
 * Rotating a CLI login that reaches several organizations (ADR-212).
 * @see specs/ai-gateway/governance/cli-login-organizations.feature
 */

import { CliDeviceFlowRefusedError } from "@langwatch/auth-contract";
import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";

import type { CliLogin } from "../rules/cli-login.rules.ts";
import type { CliDeviceFlowCollaborators } from "./cli-device-flow.service.ts";
import type { CliDeviceLoginService } from "./cli-device-login.service.ts";
import type { CliRotationOutcome } from "./cli-device-rotation-replay.service.ts";
import type { CliMintedSession, CliRefreshTokenRecord } from "./cli-device-session.service.ts";

const logger = createLogger("langwatch:auth-cli");

/** One OAuth refusal, in the two-field shape RFC 8628 clients parse. */
function refused(error: string, description: string, status: number): CliDeviceFlowRefusedError {
  return new CliDeviceFlowRefusedError({
    refusal: { error, error_description: description },
    httpStatus: status,
  });
}

export type CliRotatedSession = CliMintedSession &
  Readonly<{
    project?: Readonly<{ id: string; slug: string; name: string }>;
    /** A multi-organization login's answer (ADR-212), keys minted at this rotation included. */
    login?: Readonly<Record<string, unknown>>;
  }>;

/**
 * Refuses a rotation whose session was revoked or logged out while it ran. Called once the new
 * pair is filed: a revoke either lists that pair, or dropped the redeemed token before this read.
 */
export async function refuseEndedRotation({
  flow,
  refreshToken,
  rotated,
  undoKeys = () => Promise.resolve([]),
}: {
  flow: CliDeviceFlowCollaborators;
  refreshToken: string;
  rotated: CliMintedSession;
  /** Retires the keys this rotation minted; answers the organizations where one is still live. */
  undoKeys?: () => Promise<readonly string[]>;
}): Promise<void> {
  try {
    await flow.sessions().getRefreshToken(refreshToken);
  } catch (error) {
    if (!(error instanceof CliDeviceFlowRefusedError)) throw error;
    // A key still live keeps its pair on file, so the devices page lists it to revoke again.
    if ((await undoKeys()).length === 0) await flow.sessions().endSession(rotated);
    throw error;
  }
}

/** The login key a project session depends on: the login's key there, or its parent login's. */
export function findLoginKeyIds(record: CliRefreshTokenRecord): readonly string[] {
  const parts = record.login?.parts ?? [];
  const home = parts.filter(({ organization_id }) => organization_id === record.organization_id);
  if (home.length > 0) return home.map((part) => part.api_key_id);
  return record.parent_api_key_id ? [record.parent_api_key_id] : [];
}

/**
 * Refuses a project session once the login's key in that organization was revoked: opening one
 * from the login, and refreshing one already open, which ends it.
 */
export async function assertLoginKeyHolds({
  flow,
  refreshToken,
  record,
}: {
  flow: CliDeviceFlowCollaborators;
  refreshToken: string;
  record: CliRefreshTokenRecord;
}): Promise<void> {
  const [id] = findLoginKeyIds(record);
  if (!id) return;
  const key = await flow.apiKeys().findById({ id });
  if (key !== null && key.revokedAt === null) return;
  if (record.login) {
    throw refused("forbidden", "Project not found or you do not have access to it", 403);
  }
  await flow.sessions().dropRefreshToken(refreshToken);
  throw refused("invalid_grant", "The login this session came from was revoked", 401);
}

/**
 * A multi-organization login's rotation (ADR-212): every part is re-proved on its own, so
 * losing one organization ends the login there only. With no part left the session ends.
 */
export async function rotateLogin({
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
    const failed = await logins.endLogin({ userId: record.user_id, login });
    if (failed.length > 0) {
      // The record stays, so the next refresh or a revoke from devices retires what is left.
      throw refused("temporarily_unavailable", "Could not end the expired login. Try again.", 503);
    }
    await flow.sessions().dropRefreshToken(refreshToken);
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
  const mintedIn = new Set(admitted.minted.map(({ organizationId }) => organizationId));
  await refuseEndedRotation({
    flow,
    refreshToken,
    rotated,
    undoKeys: () =>
      logins.endLogin({
        userId: record.user_id,
        login: {
          ...admitted.login,
          parts: admitted.login.parts.filter((part) => mintedIn.has(part.organization_id)),
        },
      }),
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
