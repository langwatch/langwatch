import chalk from "chalk";

import { getEndpoint } from "../../utils/endpoint";
import { commandValidationError } from "../../utils/errorOutput";
import { sanitizeTerminalText } from "../../utils/formatting";
import { createPkcePair, describeMachine } from "../../utils/opsSession";
import type { CommandResult } from "../../utils/output";
import {
  refuseUndecided,
  requireOpsToken,
  requireRequesterKey,
  staffAccessFetch,
  waitForDecision,
} from "./_shared";

interface CreatedRequest {
  requestId: string;
  approvalUrl: string;
  expiresAt: string;
}

interface BannedDomain {
  domain: string;
  reason: string | null;
  bannedBy: { userId: string; email: string | null };
  via: "ops" | "agent";
  createdAt: number;
}

interface BannedListRow {
  domain: string;
  reason: string | null;
  bannedByUserId: string;
  via: "ops" | "agent";
  bannedAt: string;
}

/** One approval names at most this many domains (ADR-218). */
const BATCH_MAX = 25;

const validationError = (message: string): Error =>
  Object.assign(new Error(message), commandValidationError(message));

/** Ends the session when the ban never ran; the server ends it itself once it did. */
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

/** The domains, lowercased and deduplicated, and the reason, refused before anyone is asked. */
const checkedBan = ({ domains, reason }: { domains: string[]; reason?: string }) => {
  const named = [
    ...new Set(domains.map((domain) => domain.trim().toLowerCase()).filter((d) => d.length > 0)),
  ];
  const why = reason?.trim() ?? "";
  if (named.length === 0) throw validationError("Name the domains to ban.");
  if (named.length > BATCH_MAX) {
    throw validationError(`Name at most ${BATCH_MAX} domains in one approval.`);
  }
  if (!why) throw validationError("Pass --reason: it is shown to the approver and recorded.");
  if (why.length > 500) throw validationError("--reason is limited to 500 characters.");
  return { named, why };
};

/** Asks one approval naming the domains, waits for the passkey, and redeems the ops token. */
const approvedOpsToken = async ({
  named,
  why,
  requesterKey,
  endpoint,
}: {
  named: string[];
  why: string;
  requesterKey: string;
  endpoint: string;
}): Promise<{ requestId: string; opsToken: string }> => {
  const { codeVerifier, codeChallenge } = createPkcePair();
  const created = await staffAccessFetch<CreatedRequest>({
    method: "POST",
    path: "/api/staff-access/requests",
    bearer: requesterKey,
    body: {
      scopes: ["signup:ban-domain"],
      bannedDomains: named,
      reason: why,
      codeChallenge,
      codeChallengeMethod: "S256",
      machine: describeMachine(),
    },
    endpoint,
  });
  console.error(chalk.bold(`Approve banning ${named.join(", ")} with your passkey:`));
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

/**
 * `langwatch ops ban-domain <domain...> --reason <text>`: one `signup:ban-domain` approval naming
 * 1 to 25 domains, signed by the operator's passkey, then the one ban on its ops token (ADR-218).
 * The token is never written to disk and the session ends after the one call.
 */
export const opsBanDomainCommand = async (input: {
  domains: string[];
  reason?: string;
}): Promise<CommandResult> => {
  const { named, why } = checkedBan(input);
  const requesterKey = requireRequesterKey();
  const endpoint = getEndpoint();
  const { requestId, opsToken } = await approvedOpsToken({ named, why, requesterKey, endpoint });
  const result = await staffAccessFetch<{ banned: BannedDomain[]; alreadyBanned?: string[] }>({
    method: "POST",
    path: "/api/staff-access/ops/banned-email-domains",
    bearer: opsToken,
    body: { domains: named },
    endpoint,
  }).catch(async (error: unknown) => {
    await endQuietly({ requestId, requesterKey, endpoint });
    throw error;
  });
  const listed = (names: readonly string[]) =>
    names.map((name) => sanitizeTerminalText(name)).join(", ");
  const already = result.alreadyBanned ?? [];
  return {
    data: result,
    table: () => {
      if (result.banned.length > 0) {
        console.log(chalk.bold(`Banned: ${listed(result.banned.map(({ domain }) => domain))}`));
      }
      if (already.length > 0) console.log(`Already banned, left as it was: ${listed(already)}`);
    },
  };
};

/** `langwatch ops banned-domains`: the banned list, through the live session's ops function. */
export const opsBannedDomainsCommand = async (): Promise<CommandResult> => {
  const { opsToken, endpoint } = requireOpsToken();
  const answer = await staffAccessFetch<{
    output: { items: BannedListRow[]; total: number; truncated: boolean };
  }>({
    method: "POST",
    path: "/api/staff-access/functions/signup.banned_domains",
    bearer: opsToken,
    body: { input: {} },
    endpoint,
  });
  const rows = answer.output.items;
  return {
    data: answer.output,
    table: () => {
      if (rows.length === 0) {
        console.log("No domain is banned.");
        return;
      }
      console.log(chalk.gray("DOMAIN  BANNED BY  WHEN  VIA"));
      for (const row of rows) {
        console.log(
          [
            sanitizeTerminalText(row.domain),
            sanitizeTerminalText(row.bannedByUserId),
            row.bannedAt,
            row.via === "agent" ? "agent (approved)" : "ops screen",
          ].join("  "),
        );
      }
      if (answer.output.truncated) {
        console.log(
          chalk.yellow(
            `Showing ${rows.length} of ${answer.output.total}. The Ops screen lists them all.`,
          ),
        );
      }
    },
  };
};

/** `langwatch ops unban-domain`: refused for agents; a ban is lifted by a person in Ops. */
export const opsUnbanDomainCommand = (): never => {
  throw validationError(
    "Not available to agents. Unban from the Ops screen: Banned email domains.",
  );
};
