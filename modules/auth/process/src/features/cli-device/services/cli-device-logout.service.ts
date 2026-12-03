/**
 * Ending a CLI session: its login's keys in every organization, then the session itself.
 * @see specs/ai-gateway/governance/cli-login-organizations.feature
 */

import {
  cliAccessTokenKey,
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
  "user_id" | "organization_id" | "cli_api_key_id" | "login" | "family_id"
>;

/** One OAuth refusal, in the two-field shape RFC 8628 clients parse. */
function refused(error: string, description: string, status: number): CliDeviceFlowRefusedError {
  return new CliDeviceFlowRefusedError({
    refusal: { error, error_description: description },
    httpStatus: status,
  });
}

/**
 * Retires every key of these sessions that is not in `retired` yet, trying each one, and refuses
 * the logout when one is still live.
 */
async function retireKeys({
  flow,
  logins,
  records,
  retired,
}: {
  flow: CliDeviceFlowCollaborators;
  logins: CliDeviceLoginService;
  records: readonly PresentedRecord[];
  retired: Set<string>;
}): Promise<void> {
  let unfinished = false;
  for (const record of records) {
    const parts = record.login?.parts.filter((part) => !retired.has(part.api_key_id));
    const ownKeyIds = record.cli_api_key_id ? [record.cli_api_key_id] : [];
    const keyIds =
      parts?.map((part) => part.api_key_id) ?? ownKeyIds.filter((id) => !retired.has(id));
    if (keyIds.length === 0) continue;
    const ended =
      record.login && parts
        ? (await logins.endLogin({ userId: record.user_id, login: { ...record.login, parts } }))
            .length === 0
        : await retireOneKey({ flow, record });
    if (ended) for (const id of keyIds) retired.add(id);
    else unfinished = true;
  }
  if (unfinished) throw logoutUnfinished();
}

/**
 * Ends the rest of each session's family, listing again until nothing new is found. A refresh that
 * filed its pair meanwhile is listed; a later one finds its token gone and undoes itself.
 */
async function endFamilies({
  flow,
  logins,
  records,
  retired,
  kept,
}: {
  flow: CliDeviceFlowCollaborators;
  logins: CliDeviceLoginService;
  records: readonly PresentedRecord[];
  retired: Set<string>;
  /** The presented access token, which stays so a refused logout can be sent again. */
  kept: string | undefined;
}): Promise<void> {
  const seen = new Set(kept ? [cliAccessTokenKey(kept)] : []);
  for (const userId of new Set(records.map(({ user_id }) => user_id))) {
    const own = records.filter(({ user_id }) => user_id === userId);
    const familyIds = new Set(own.flatMap(({ family_id }) => family_id ?? []));
    const findUnseen = async () =>
      (await flow.sessions().findFamilyTokens({ userId, familyIds })).filter(
        ({ tokenKey }) => !seen.has(tokenKey),
      );
    let found = await findUnseen();
    while (found.length > 0) {
      await retireKeys({ flow, logins, records: found.map(({ record }) => record), retired });
      const tokenKeys = found.map(({ tokenKey }) => tokenKey);
      await flow.sessions().revokeTokens({ userId, tokenKeys });
      for (const tokenKey of tokenKeys) seen.add(tokenKey);
      found = await findUnseen();
    }
  }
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

  const { refresh_token: refreshToken, access_token: accessToken } = parsed.data;
  const records = await presentedRecords({ flow, refreshToken, accessToken });
  const retired = new Set<string>();
  // Keys before tokens: a key still live leaves the session on file, to be ended again.
  await retireKeys({ flow, logins, records, retired });
  await flow.sessions().endSession({ refreshToken });
  await endFamilies({ flow, logins, records, retired, kept: accessToken });
  await flow.sessions().endSession({ accessToken });

  return answer({ ok: true });
}
