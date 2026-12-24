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

interface FeatureFlagRuleAnswer {
  flagKey: string;
  enabled: boolean;
  organizationIds: string[];
  rulesBefore: number;
  rulesAfter: number;
}

/** One approval names at most this many organizations (ADR-222). */
const ORGANIZATIONS_MAX = 50;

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

/** The rule and the reason, refused before anyone is asked. */
const checkedRule = (input: {
  flagKey?: string;
  on?: boolean;
  off?: boolean;
  organizationIds?: string[];
  reason?: string;
}) => {
  const flagKey = input.flagKey?.trim() ?? "";
  if (!flagKey) throw validationError("Name the feature flag to set.");
  if (Boolean(input.on) === Boolean(input.off)) {
    throw validationError("Pass exactly one of --on or --off.");
  }
  const organizationIds = [
    ...new Set((input.organizationIds ?? []).map((id) => id.trim()).filter((id) => id.length > 0)),
  ];
  if (organizationIds.length === 0) {
    throw validationError("Pass --org with the organization ids the rule applies to.");
  }
  if (organizationIds.length > ORGANIZATIONS_MAX) {
    throw validationError(`Name at most ${ORGANIZATIONS_MAX} organizations in one approval.`);
  }
  const why = input.reason?.trim() ?? "";
  if (!why) throw validationError("Pass --reason: it is shown to the approver and recorded.");
  if (why.length > 500) throw validationError("--reason is limited to 500 characters.");
  return { rule: { flagKey, enabled: Boolean(input.on), organizationIds }, why };
};

/**
 * `langwatch ops feature-flag-rule <flag> --on|--off --org <ids...> --reason <text>`: one passkey
 * approval naming the flag, the value and the organizations, then the one write (ADR-222). The
 * ops token is never written to disk and the session ends after the one call.
 */
export const opsFeatureFlagRuleCommand = async (input: {
  flagKey?: string;
  on?: boolean;
  off?: boolean;
  organizationIds?: string[];
  reason?: string;
}): Promise<CommandResult> => {
  const { rule, why } = checkedRule(input);
  const requesterKey = requireRequesterKey();
  const endpoint = getEndpoint();
  const { codeVerifier, codeChallenge } = createPkcePair();
  const created = await staffAccessFetch<CreatedRequest>({
    method: "POST",
    path: "/api/staff-access/requests",
    bearer: requesterKey,
    body: {
      scopes: ["platform:feature-flag-rule"],
      featureFlagRule: rule,
      reason: why,
      codeChallenge,
      codeChallengeMethod: "S256",
      machine: describeMachine(),
    },
    endpoint,
  });
  console.error(
    chalk.bold(
      `Approve turning ${rule.flagKey} ${rule.enabled ? "on" : "off"} for ${rule.organizationIds.length} organization(s) with your passkey:`,
    ),
  );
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
  const result = await staffAccessFetch<FeatureFlagRuleAnswer>({
    method: "POST",
    path: "/api/staff-access/ops/feature-flag-rules",
    bearer: redeemed.opsToken,
    body: rule,
    endpoint,
  }).catch(async (error: unknown) => {
    await endQuietly({ requestId, requesterKey, endpoint });
    throw error;
  });
  return {
    data: result,
    table: () => {
      console.log(
        chalk.bold(
          `${sanitizeTerminalText(result.flagKey)} is ${result.enabled ? "on" : "off"} for: ${result.organizationIds.map((id) => sanitizeTerminalText(id)).join(", ")}`,
        ),
      );
      console.log(`The flag holds ${result.rulesAfter} rules (was ${result.rulesBefore}).`);
    },
  };
};
