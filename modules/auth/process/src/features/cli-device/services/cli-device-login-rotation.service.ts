/**
 * Rotating a CLI login that reaches several organizations (ADR-210).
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
    /** A multi-organization login's answer (ADR-210), keys minted at this rotation included. */
    login?: Readonly<Record<string, unknown>>;
  }>;

/**
 * A multi-organization login's rotation (ADR-210): every part is re-proved on its own, so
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
