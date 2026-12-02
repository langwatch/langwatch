/**
 * Ending a CLI session: its login's keys in every organization, then the session itself.
 * @see specs/ai-gateway/governance/cli-login-organizations.feature
 */

import { CliDeviceFlowRefusedError, logoutRequestSchema } from "@langwatch/auth-contract";
import { createLogger } from "@langwatch/observability";

import { posted, answer, type CliDeviceFlowAnswer } from "../rules/cli-device-flow.rules.ts";
import type { CliDeviceFlowCollaborators } from "./cli-device-flow.service.ts";
import type { CliDeviceLoginService } from "./cli-device-login.service.ts";

const logger = createLogger("langwatch:auth-cli");

/** One OAuth refusal, in the two-field shape RFC 8628 clients parse. */
function refused(error: string, description: string, status: number): CliDeviceFlowRefusedError {
  return new CliDeviceFlowRefusedError({
    refusal: { error, error_description: description },
    httpStatus: status,
  });
}

/**
 * A login's keys are retired before its session is dropped: if one organization's key is still
 * live, the session stays, so the logout or a revoke from the devices page can finish it.
 */
async function endLoginFirst({
  flow,
  logins,
  refreshToken,
}: {
  flow: CliDeviceFlowCollaborators;
  logins: CliDeviceLoginService;
  refreshToken: string | undefined;
}): Promise<Set<string>> {
  const record = refreshToken
    ? await flow
        .sessions()
        .getRefreshToken(refreshToken)
        .catch(() => null)
    : null;
  if (!record?.login) return new Set();
  const failed = await logins.endLogin({ userId: record.user_id, login: record.login });
  if (failed.length > 0) {
    throw refused(
      "temporarily_unavailable",
      "Could not sign out of every organization. Try again, or revoke this device on the devices page.",
      503,
    );
  }
  return new Set(record.login.parts.map((part) => part.api_key_id));
}

/**
 * Ends a device session, idempotently. A login's keys go first and a key still live there
 * refuses the logout; a single-organization key that fails to retire is logged.
 */
export async function logout({
  flow,
  logins,
  raw,
}: {
  flow: CliDeviceFlowCollaborators;
  logins: CliDeviceLoginService;
  raw: string;
}): Promise<CliDeviceFlowAnswer> {
  const parsed = logoutRequestSchema.safeParse(posted(raw));

  // 200 either way — logout is idempotent, and a client that sent garbage must
  // not be told its sign-out failed. There is simply nothing to revoke.
  if (!parsed.success) return answer({ ok: true });

  const seen = await endLoginFirst({ flow, logins, refreshToken: parsed.data.refresh_token });
  const records = await flow.sessions().endSession({
    refreshToken: parsed.data.refresh_token,
    accessToken: parsed.data.access_token,
  });

  for (const record of records) {
    if (record.login) {
      const ended = record.login.parts.map((part) => part.api_key_id);
      if (ended.every((id) => seen.has(id))) continue;
      for (const id of ended) seen.add(id);
      await logins.endLogin({ userId: record.user_id, login: record.login });
      continue;
    }
    const apiKeyId = record.cli_api_key_id;

    if (!apiKeyId || seen.has(apiKeyId)) continue;

    seen.add(apiKeyId);

    try {
      await flow.apiKeys().revokeCliLoginKeyForLogout({
        apiKeyId,
        userId: record.user_id,
        organizationId: record.organization_id,
      });
    } catch (err) {
      logger.warn(
        { err, apiKeyId, userId: record.user_id },
        "[auth-cli] failed to revoke the CLI key on logout",
      );
    }
  }

  return answer({ ok: true });
}
