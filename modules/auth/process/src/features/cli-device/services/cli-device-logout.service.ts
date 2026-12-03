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
import type { CliRefreshTokenRecord } from "./cli-device-session.service.ts";

const logger = createLogger("langwatch:auth-cli");

type PresentedRecord = Pick<
  CliRefreshTokenRecord,
  "user_id" | "organization_id" | "cli_api_key_id" | "login"
>;

/** One OAuth refusal, in the two-field shape RFC 8628 clients parse. */
function refused(error: string, description: string, status: number): CliDeviceFlowRefusedError {
  return new CliDeviceFlowRefusedError({
    refusal: { error, error_description: description },
    httpStatus: status,
  });
}

/**
 * The keys of every presented session are retired before any session is dropped: if one is still
 * live, the sessions stay, so a second logout or a revoke from the devices page can finish it.
 */
async function retireKeysFirst({
  flow,
  logins,
  records,
}: {
  flow: CliDeviceFlowCollaborators;
  logins: CliDeviceLoginService;
  records: readonly PresentedRecord[];
}): Promise<void> {
  const retired = new Set<string>();
  let unfinished = false;
  for (const record of records) {
    const keyIds =
      record.login?.parts.map((part) => part.api_key_id) ??
      (record.cli_api_key_id ? [record.cli_api_key_id] : []);
    if (keyIds.every((id) => retired.has(id))) continue;
    const ended = record.login
      ? (await logins.endLogin({ userId: record.user_id, login: record.login })).length === 0
      : await retireOneKey({ flow, record });
    if (ended) for (const id of keyIds) retired.add(id);
    else unfinished = true;
  }
  if (unfinished) throw logoutUnfinished();
}

/** Retires a one-organization session's key, trying twice; false when it is still live. */
async function retireOneKey({
  flow,
  record,
}: {
  flow: CliDeviceFlowCollaborators;
  record: PresentedRecord;
}): Promise<boolean> {
  const apiKeyId = record.cli_api_key_id;
  if (!apiKeyId) return true;
  const retire = () =>
    flow.apiKeys().revokeCliLoginKeyForLogout({
      apiKeyId,
      userId: record.user_id,
      organizationId: record.organization_id,
    });
  try {
    await retire().catch(retire);
    return true;
  } catch (error) {
    logger.warn({ error, apiKeyId }, "[auth-cli] failed to revoke the CLI key on logout");
    return false;
  }
}

/** The session records a logout names, by refresh and by access token; one gone is left out. */
async function presentedRecords({
  flow,
  refreshToken,
  accessToken,
}: {
  flow: CliDeviceFlowCollaborators;
  refreshToken: string | undefined;
  accessToken: string | undefined;
}): Promise<PresentedRecord[]> {
  const gone = (error: unknown) => {
    if (error instanceof CliSessionRecordNotFoundError) return null;
    if (error instanceof CliDeviceFlowRefusedError) return null;
    throw error;
  };
  const byRefresh = refreshToken
    ? await flow.sessions().getRefreshToken(refreshToken).catch(gone)
    : null;
  const byAccess = accessToken
    ? await flow.sessions().getAccessToken(`Bearer ${accessToken}`).catch(gone)
    : null;
  return [byRefresh, byAccess].filter((record) => record !== null);
}

function logoutUnfinished(): CliDeviceFlowRefusedError {
  return refused(
    "temporarily_unavailable",
    "Could not sign out of every organization. Run `langwatch logout` again.",
    503,
  );
}

/**
 * Ends the device sessions the tokens name, idempotently. Their keys go first, and one still live
 * refuses the logout.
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

  const tokens = {
    refreshToken: parsed.data.refresh_token,
    accessToken: parsed.data.access_token,
  };
  await retireKeysFirst({ flow, logins, records: await presentedRecords({ flow, ...tokens }) });
  await flow.sessions().endSession(tokens);

  return answer({ ok: true });
}
