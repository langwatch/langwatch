import chalk from "chalk";

import { getEndpoint } from "../../utils/endpoint";
import { commandValidationError } from "../../utils/errorOutput";
import { sanitizeTerminalText } from "../../utils/formatting";
import { createPkcePair, describeMachine } from "../../utils/opsSession";
import type { CommandResult } from "../../utils/output";
import {
  LEASE_BATCH_MAX,
  liveLease,
  postOnLease,
  refuseUndecided,
  requireRequesterKey,
  staffAccessFetch,
  waitForDecision,
} from "./_shared";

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

type Outcome =
  | { userId: string; outcome: "suspended"; result: Suspended }
  | { userId: string; outcome: "refused"; code: string; message: string };

interface Batch {
  outcomes: Outcome[];
}

/** One approval names at most this many people (ADR-209). */
const BATCH_MAX = 25;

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

/** A live lease: the batch on its ops token, no approval and no end (ADR-219). */
const suspendOnLease = async ({
  lease,
  subjects,
  reason,
}: {
  lease: { opsToken: string; endpoint: string };
  subjects: string[];
  reason: string;
}): Promise<CommandResult> => {
  if (subjects.length > LEASE_BATCH_MAX) {
    throw validationError(
      `Name at most ${LEASE_BATCH_MAX} user ids per call under a lease; split them across calls.`,
    );
  }
  if (reason) {
    console.error(
      chalk.gray(
        "Note: under a lease, the lease's reason is what is recorded; --reason is not sent.",
      ),
    );
  }
  const result = await postOnLease<Batch>({
    lease,
    path: "/api/staff-access/ops/suspensions",
    body: { userIds: subjects },
  });
  if (!isComplete(result)) process.exitCode = 1;
  return { data: result, table: () => printBatch(result) };
};

/**
 * `langwatch ops suspend <userId...> --reason <text>`: one `account:suspend` approval naming 1
 * to 25 people, signed by the operator's passkey, then the one batch on its ops token (ADR-209).
 * The token is never written to disk and the session ends after the one call.
 */
export const opsSuspendCommand = async ({
  userIds,
  reason,
}: {
  userIds: string[];
  reason?: string;
}): Promise<CommandResult> => {
  const subjects = [...new Set(userIds.map((id) => id.trim()).filter((id) => id.length > 0))];
  const why = reason?.trim() ?? "";
  if (subjects.length === 0) throw validationError("Name the user ids to suspend.");
  const lease = liveLease();
  if (lease) return suspendOnLease({ lease, subjects, reason: why });
  if (subjects.length > BATCH_MAX) {
    throw validationError(`Name at most ${BATCH_MAX} user ids in one approval.`);
  }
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
      subjectUserIds: subjects,
      reason: why,
      codeChallenge,
      codeChallengeMethod: "S256",
      machine: describeMachine(),
    },
    endpoint,
  });
  console.error(chalk.bold(`Approve suspending ${subjects.join(", ")} with your passkey:`));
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
  const result = await staffAccessFetch<Batch>({
    method: "POST",
    path: "/api/staff-access/ops/suspensions",
    bearer: redeemed.opsToken,
    body: { userIds: subjects },
    endpoint,
  }).catch(async (error: unknown) => {
    await endQuietly({ requestId: created.requestId, requesterKey, endpoint });
    throw error;
  });
  if (!isComplete(result)) process.exitCode = 1;
  return { data: result, table: () => printBatch(result) };
};

/** Every suspension finished (`active`); a part-way run or one a lift took back exits non-zero. */
const isComplete = ({ outcomes }: Batch): boolean =>
  outcomes.every(
    (outcome) => outcome.outcome === "suspended" && outcome.result.suspension.status === "active",
  );

const LIFTED = new Set(["lifted", "lifting"]);

const printBatch = ({ outcomes }: Batch): void => {
  for (const outcome of outcomes) {
    if (outcome.outcome === "suspended") {
      printResult(outcome.result);
      continue;
    }
    const who = sanitizeTerminalText(outcome.userId);
    console.log(
      chalk.red(`${who}: refused (${outcome.code}) ${sanitizeTerminalText(outcome.message)}`),
    );
  }
};

const printResult = ({ suspension, changed }: Suspended): void => {
  const who = sanitizeTerminalText(suspension.userEmail ?? suspension.userId);
  console.log(chalk.bold(`${who}: ${suspension.status}`));
  if (LIFTED.has(suspension.status)) {
    console.log(
      chalk.red("Lifted before it finished: a lift of this suspension landed while it ran."),
    );
    return;
  }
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
    console.log(
      chalk.red(
        `Not finished: ${suspension.failedSteps.join(", ")}. It is retried automatically; Ops shows it until it finishes.`,
      ),
    );
  }
};
