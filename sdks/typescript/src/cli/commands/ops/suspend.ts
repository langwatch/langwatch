import chalk from "chalk";

import { getEndpoint } from "../../utils/endpoint";
import { commandValidationError } from "../../utils/errorOutput";
import { sanitizeTerminalText } from "../../utils/formatting";
import { createPkcePair, describeMachine } from "../../utils/opsSession";
import type { CommandResult } from "../../utils/output";
import { refuseUndecided, requireRequesterKey, staffAccessFetch, waitForDecision } from "./_shared";

interface CreatedRequest {
  requestId: string;
  approvalUrl: string;
  expiresAt: string;
}

interface Suspended {
  suspension: {
    userId: string;
    userEmail: string | null;
    status: string;
    failedSteps: string[];
    needsHuman: { organizationId: string; organizationName: string }[];
  };
  changed: Record<string, number | boolean>;
}

const validationError = (message: string): Error =>
  Object.assign(new Error(message), commandValidationError(message));

/** Ends the session when the suspension never ran; the server ends it itself once it did. */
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

/**
 * `langwatch ops suspend <userId> --reason <text>`: one `account:suspend` approval naming the
 * person, signed by the operator's passkey, then the one suspension on its ops token (ADR-209).
 * The token is never written to disk and the session ends after the one call.
 */
export const opsSuspendCommand = async ({
  userId,
  reason,
}: {
  userId: string;
  reason?: string;
}): Promise<CommandResult> => {
  const subject = userId.trim();
  const why = reason?.trim() ?? "";
  if (!subject) throw validationError("Name the user id to suspend.");
  if (!why) throw validationError("Pass --reason: it is shown to the approver and audited.");
  if (why.length > 500) throw validationError("--reason is limited to 500 characters.");

  const requesterKey = requireRequesterKey();
  const endpoint = getEndpoint();
  const { codeVerifier, codeChallenge } = createPkcePair();
  const created = await staffAccessFetch<CreatedRequest>({
    method: "POST",
    path: "/api/staff-access/requests",
    bearer: requesterKey,
    body: {
      scopes: ["account:suspend"],
      subjectUserId: subject,
      reason: why,
      codeChallenge,
      codeChallengeMethod: "S256",
      machine: describeMachine(),
    },
    endpoint,
  });
  console.error(chalk.bold(`Approve suspending ${subject} with your passkey:`));
  console.error(`  ${chalk.cyan(created.approvalUrl)}`);
  console.error(chalk.gray("Waiting for the approval..."));

  const status = await waitForDecision({
    requestId: created.requestId,
    endpoint,
    requesterKey,
    expiresAt: created.expiresAt,
  });
  if (status !== "approved") refuseUndecided({ requestId: created.requestId, status });
  const redeemed = await staffAccessFetch<{ opsToken?: string }>({
    method: "POST",
    path: `/api/staff-access/requests/${encodeURIComponent(created.requestId)}/redeem`,
    bearer: requesterKey,
    body: { codeVerifier },
    endpoint,
  });
  if (!redeemed.opsToken) {
    throw validationError(`Request ${created.requestId} was redeemed without an ops token.`);
  }
  const result = await staffAccessFetch<Suspended>({
    method: "POST",
    path: "/api/staff-access/ops/suspensions",
    bearer: redeemed.opsToken,
    body: { userId: subject },
    endpoint,
  }).catch(async (error: unknown) => {
    await endQuietly({ requestId: created.requestId, requesterKey, endpoint });
    throw error;
  });
  return { data: result, table: () => printResult(result) };
};

const printResult = ({ suspension, changed }: Suspended): void => {
  const who = sanitizeTerminalText(suspension.userEmail ?? suspension.userId);
  console.log(chalk.bold(`${who}: ${suspension.status}`));
  console.log(
    Object.entries(changed)
      .filter(([, value]) => typeof value === "number" && value > 0)
      .map(([name, value]) => `${name}: ${String(value)}`)
      .join(", ") || "Sign-in only.",
  );
  for (const org of suspension.needsHuman) {
    console.log(chalk.yellow(`Needs a human: ${sanitizeTerminalText(org.organizationName)}`));
  }
  if (suspension.failedSteps.length > 0) {
    console.log(chalk.red(`Not finished: ${suspension.failedSteps.join(", ")}. Run it again.`));
  }
};
