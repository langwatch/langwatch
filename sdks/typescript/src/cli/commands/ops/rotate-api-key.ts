import chalk from "chalk";

import { getEndpoint } from "../../utils/endpoint";
import { commandValidationError } from "../../utils/errorOutput";
import { sanitizeTerminalText } from "../../utils/formatting";
import { createPkcePair, describeMachine } from "../../utils/opsSession";
import type { CommandResult } from "../../utils/output";
import { refuseUndecided, requireRequesterKey, staffAccessFetch, waitForDecision } from "./_shared";

type Action = "rotate" | "revoke";

interface CreatedRequest {
  requestId: string;
  approvalUrl: string;
  expiresAt: string;
}

interface RotationAnswer {
  apiKeyId: string;
  apiKeyName: string;
  action: Action;
  /** The rotated key's new secret, answered once; null after a revoke. */
  token: string | null;
}

const validationError = (message: string): Error =>
  Object.assign(new Error(message), commandValidationError(message));

/** Ends the session when the write never ran; the server ends it itself once it did. */
const endQuietly = async ({
  requestId,
  requesterKey,
  endpoint,
}: {
  requestId: string;
  requesterKey: string;
  endpoint: string;
}): Promise<void> => {
  await staffAccessFetch<unknown>({
    method: "POST",
    path: `/api/staff-access/requests/${encodeURIComponent(requestId)}/end`,
    bearer: requesterKey,
    body: {},
    endpoint,
  }).catch((error: unknown) => {
    const cause = error instanceof Error ? error.message : String(error);
    console.error(
      chalk.yellow(`Could not end session ${requestId}: ${sanitizeTerminalText(cause)}`),
    );
  });
};

/** The key, organization and reason, refused before anyone is asked. */
const checked = ({
  apiKeyId,
  organization,
  reason,
}: {
  apiKeyId?: string;
  organization?: string;
  reason?: string;
}) => {
  const key = apiKeyId?.trim() ?? "";
  const org = organization?.trim() ?? "";
  const why = reason?.trim() ?? "";
  if (!key) throw validationError("Name the API key id (see the org.api_keys ops function).");
  if (!org) throw validationError("Pass --org with the organization's id or slug.");
  if (!why) throw validationError("Pass --reason: it is shown to the approver and recorded.");
  if (why.length > 500) throw validationError("--reason is limited to 500 characters.");
  return { key, org, why };
};

/** Asks one approval naming the key and action, waits for the passkey, redeems the ops token. */
const approvedOpsToken = async ({
  key,
  org,
  why,
  action,
  requesterKey,
  endpoint,
}: {
  key: string;
  org: string;
  why: string;
  action: Action;
  requesterKey: string;
  endpoint: string;
}): Promise<{ requestId: string; opsToken: string }> => {
  const { codeVerifier, codeChallenge } = createPkcePair();
  const created = await staffAccessFetch<CreatedRequest>({
    method: "POST",
    path: "/api/staff-access/requests",
    bearer: requesterKey,
    body: {
      scopes: ["api-key:rotate"],
      organization: org,
      apiKeyAction: { apiKeyId: key, action },
      reason: why,
      codeChallenge,
      codeChallengeMethod: "S256",
      machine: describeMachine(),
    },
    endpoint,
  });
  console.error(chalk.bold(`Approve ${action === "rotate" ? "rotating" : "revoking"} ${key}:`));
  console.error(`  ${chalk.cyan(created.approvalUrl)}`);
  console.error(chalk.gray("Waiting for the approval..."));

  const { requestId } = created;
  const status = await waitForDecision({
    requestId,
    endpoint,
    requesterKey,
    expiresAt: created.expiresAt,
  });
  if (status !== "approved") refuseUndecided({ requestId, status });
  const redeemed = await staffAccessFetch<{ opsToken?: string }>({
    method: "POST",
    path: `/api/staff-access/requests/${encodeURIComponent(requestId)}/redeem`,
    bearer: requesterKey,
    body: { codeVerifier },
    endpoint,
  });
  if (!redeemed.opsToken) {
    throw validationError(`Request ${requestId} was redeemed without an ops token.`);
  }
  return { requestId, opsToken: redeemed.opsToken };
};

const printAnswer = (answer: RotationAnswer): void => {
  const name = `${sanitizeTerminalText(answer.apiKeyName)} (${sanitizeTerminalText(answer.apiKeyId)})`;
  if (answer.action === "revoke") {
    console.log(chalk.bold(`Revoked ${name}. It stops working at once.`));
    return;
  }
  console.log(chalk.bold(`Rotated ${name}. The old secret stops working at once.`));
  console.log("New secret, shown only now:");
  console.log(answer.token ?? "");
};

/**
 * `langwatch ops rotate-api-key <id> --org <org> --reason <text>` and `revoke-api-key`: one
 * `api-key:rotate` approval naming the key and action, signed by the operator's passkey, then the
 * one write on its ops token (ADR-220). Neither the token nor the new secret is written to disk.
 */
export const opsRotateApiKeyCommand = async (input: {
  apiKeyId?: string;
  organization?: string;
  reason?: string;
  action: Action;
}): Promise<CommandResult> => {
  const { key, org, why } = checked(input);
  const requesterKey = requireRequesterKey();
  const endpoint = getEndpoint();
  const { requestId, opsToken } = await approvedOpsToken({
    key,
    org,
    why,
    action: input.action,
    requesterKey,
    endpoint,
  });
  const answer = await staffAccessFetch<RotationAnswer>({
    method: "POST",
    path: "/api/staff-access/ops/api-key-rotations",
    bearer: opsToken,
    body: { apiKeyId: key, action: input.action },
    endpoint,
  }).catch(async (error: unknown) => {
    await endQuietly({ requestId, requesterKey, endpoint });
    throw error;
  });
  return { data: answer, table: () => printAnswer(answer) };
};
