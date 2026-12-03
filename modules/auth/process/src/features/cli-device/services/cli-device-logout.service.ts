/**
 * Ending a CLI session: its login's keys in every organization, then the session itself.
 * @see specs/ai-gateway/governance/cli-login-organizations.feature
 */

import {
  CliDeviceFlowRefusedError,
  CliSessionRecordNotFoundError,
  logoutRequestSchema,
} from "@langwatch/auth-contract";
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
 * The session's keys are retired before the session is dropped: if one is still live, the
 * session stays, so a second logout or a revoke from the devices page can finish it.
 */
async function retireKeysFirst({
  flow,
  logins,
  refreshToken,
  accessToken,
}: {
  flow: CliDeviceFlowCollaborators;
  logins: CliDeviceLoginService;
  refreshToken: string | undefined;
  accessToken: string | undefined;
}): Promise<Set<string>> {
  const record = await presentedRecord({ flow, refreshToken, accessToken });
  if (!record) return new Set();
  if (record.login) {
    const failed = await logins.endLogin({ userId: record.user_id, login: record.login });
    if (failed.length > 0) throw logoutUnfinished();
    return new Set(record.login.parts.map((part) => part.api_key_id));
  }
  const apiKeyId = record.cli_api_key_id;
  if (!apiKeyId) return new Set();
  const retire = () =>
    flow.apiKeys().revokeCliLoginKeyForLogout({
      apiKeyId,
      userId: record.user_id,
      organizationId: record.organization_id,
    });
  await retire()
    .catch(retire)
    .catch((error: unknown) => {
      logger.warn({ error, apiKeyId }, "[auth-cli] failed to revoke the CLI key on logout");
      throw logoutUnfinished();
    });
  return new Set([apiKeyId]);
}

/** The session record a logout names, by refresh token, else by access token; null if gone. */
async function presentedRecord({
  flow,
  refreshToken,
  accessToken,
}: {
  flow: CliDeviceFlowCollaborators;
  refreshToken: string | undefined;
  accessToken: string | undefined;
}) {
  const gone = (error: unknown) => {
    if (error instanceof CliSessionRecordNotFoundError) return null;
    if (error instanceof CliDeviceFlowRefusedError) return null;
    throw error;
  };
  const byRefresh = refreshToken
    ? await flow.sessions().getRefreshToken(refreshToken).catch(gone)
    : null;
  if (byRefresh) return byRefresh;
  return accessToken ? flow.sessions().getAccessToken(`Bearer ${accessToken}`).catch(gone) : null;
}

function logoutUnfinished(): CliDeviceFlowRefusedError {
  return refused(
    "temporarily_unavailable",
    "Could not sign out of every organization. Run `langwatch logout` again.",
    503,
  );
}

/**
 * Ends a device session, idempotently. The presented session's keys go first, and one still live
 * refuses the logout; keys of other records the tokens reach are retired best effort.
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

  const seen = await retireKeysFirst({
    flow,
    logins,
    refreshToken: parsed.data.refresh_token,
    accessToken: parsed.data.access_token,
  });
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
