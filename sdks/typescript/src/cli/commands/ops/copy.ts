import chalk from "chalk";

import { getEndpoint } from "../../utils/endpoint";
import { commandValidationError } from "../../utils/errorOutput";
import { formatTable, sanitizeTerminalText } from "../../utils/formatting";
import { createPkcePair, describeMachine } from "../../utils/opsSession";
import type { CommandResult } from "../../utils/output";
import { refuseUndecided, requireRequesterKey, staffAccessFetch, waitForDecision } from "./_shared";

interface CreatedRequest {
  requestId: string;
  approvalUrl: string;
  expiresAt: string;
}

interface Redeemed {
  opsToken?: string;
}

interface CopyItem {
  kind: string;
  name: string;
  outcome: string;
  reason: string | null;
}

interface CopyReport {
  source: { slug: string; name: string };
  target: { slug: string; name: string };
  dryRun: boolean;
  items: CopyItem[];
  stoppedBecause?: string | null;
  totals: Record<string, number>;
}

type Side = Readonly<{
  label: "source" | "target";
  organization: string;
  counterpartOrganization: string;
  scopes: string[];
}>;

/** One approved, redeemed side of a copy: its request and the ops token it was given. */
type Approved = Readonly<{ requestId: string; opsToken: string }>;

const validationError = (message: string): Error =>
  Object.assign(new Error(message), commandValidationError(message));

/** Asks for one side's approval and answers its request with the verifier kept here. */
const requestSide = async ({
  side,
  reason,
  requesterKey,
  endpoint,
}: {
  side: Side;
  reason: string;
  requesterKey: string;
  endpoint: string;
}) => {
  const { codeVerifier, codeChallenge } = createPkcePair();
  const created = await staffAccessFetch<CreatedRequest>({
    method: "POST",
    path: "/api/staff-access/requests",
    bearer: requesterKey,
    body: {
      scopes: side.scopes,
      organization: side.organization,
      counterpartOrganization: side.counterpartOrganization,
      reason,
      codeChallenge,
      codeChallengeMethod: "S256",
      machine: describeMachine(),
    },
    endpoint,
  });
  console.error(chalk.bold(`Approve the ${side.label} (${side.organization}) with your passkey:`));
  console.error(`  ${chalk.cyan(created.approvalUrl)}`);
  return { created, codeVerifier };
};

const approveSide = async ({
  created,
  codeVerifier,
  requesterKey,
  endpoint,
}: {
  created: CreatedRequest;
  codeVerifier: string;
  requesterKey: string;
  endpoint: string;
}): Promise<Approved> => {
  const status = await waitForDecision({
    requestId: created.requestId,
    endpoint,
    requesterKey,
    expiresAt: created.expiresAt,
  });
  if (status !== "approved") refuseUndecided({ requestId: created.requestId, status });
  const redeemed = await staffAccessFetch<Redeemed>({
    method: "POST",
    path: `/api/staff-access/requests/${encodeURIComponent(created.requestId)}/redeem`,
    bearer: requesterKey,
    body: { codeVerifier },
    endpoint,
  });
  if (!redeemed.opsToken) {
    throw validationError(`Request ${created.requestId} was redeemed without an ops token.`);
  }
  return { requestId: created.requestId, opsToken: redeemed.opsToken };
};

/** Ends a copy session and answers whether the end went through. */
const endSide = async ({
  requestId,
  requesterKey,
  endpoint,
}: {
  requestId: string;
  requesterKey: string;
  endpoint: string;
}): Promise<boolean> =>
  staffAccessFetch<unknown>({
    method: "POST",
    path: `/api/staff-access/requests/${encodeURIComponent(requestId)}/end`,
    bearer: requesterKey,
    body: {},
    endpoint,
  }).then(
    () => true,
    (error: unknown) => {
      const cause = error instanceof Error ? error.message : String(error);
      console.error(
        chalk.yellow(`Could not end copy session ${requestId}: ${sanitizeTerminalText(cause)}`),
      );
      return false;
    },
  );

/** Ends every approved side, warns on stderr about each one still live, and answers their ids. */
const endSides = async ({
  approved,
  requesterKey,
  endpoint,
}: {
  approved: readonly Approved[];
  requesterKey: string;
  endpoint: string;
}): Promise<string[]> => {
  const stillLive: string[] = [];
  for (const { requestId } of approved) {
    if (!(await endSide({ requestId, requesterKey, endpoint }))) stillLive.push(requestId);
  }
  if (stillLive.length > 0) {
    console.error(chalk.yellow(`Copy session still live: ${stillLive.join(", ")}`));
  }
  return stillLive;
};

/** Copy sessions this run could not end: they stay live until they lapse. */
const sessionsStillLiveError = (requestIds: readonly string[], cause?: unknown): Error => {
  const message = `Could not end copy session ${requestIds.join(", ")}; it stays live until it lapses. The approver can revoke it on its approval page.`;
  return Object.assign(new Error(message, cause === undefined ? {} : { cause }), {
    ...commandValidationError(message, { requestIds }),
    code: "copy_sessions_still_live",
    kind: "copy_sessions_still_live",
  });
};

/**
 * `langwatch ops copy --from <org> --to <org>`: one approval per organization (`copy:source` and
 * `copy:target`, each naming the other organization), then the server-side copy. Both sessions
 * are ended afterwards; the tokens are never written to disk.
 */
export const opsCopyCommand = async ({
  from,
  to,
  projects,
  reason,
  dryRun,
}: {
  from: string;
  to: string;
  projects?: string;
  reason?: string;
  dryRun?: boolean;
}): Promise<CommandResult> => {
  const source = from.trim();
  const target = to.trim();
  if (!source || !target) throw validationError("Pass both --from and --to.");
  if (source === target) throw validationError("--from and --to name the same organization.");
  const typed = reason?.trim() ?? "";
  const why = typed === "" ? `Copy projects from ${source} into ${target}` : typed;
  if (why.length > 500) throw validationError("--reason is limited to 500 characters.");
  const named = (projects ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  if (projects !== undefined && named.length === 0) {
    throw validationError("--projects names no project; leave it out to copy every project.");
  }

  const requesterKey = requireRequesterKey();
  const endpoint = getEndpoint();
  const sides: Side[] = [
    {
      label: "source",
      organization: source,
      counterpartOrganization: target,
      scopes: ["copy:source"],
    },
    {
      label: "target",
      organization: target,
      counterpartOrganization: source,
      scopes: ["copy:target"],
    },
  ];
  const asked: Asked[] = [];
  for (const side of sides) {
    asked.push(await requestSide({ side, reason: why, requesterKey, endpoint }));
  }
  console.error(chalk.gray("Waiting for both approvals..."));
  return copyThenEnd({ asked, named, dryRun, requesterKey, endpoint });
};

type Asked = Awaited<ReturnType<typeof requestSide>>;

/**
 * Waits for both approvals and runs the copy, then ends every approved session whatever happened.
 * A session left live is the error the caller sees, with any copy failure as its cause.
 */
const copyThenEnd = async ({
  asked,
  named,
  dryRun,
  requesterKey,
  endpoint,
}: {
  asked: readonly Asked[];
  named: readonly string[];
  dryRun: boolean | undefined;
  requesterKey: string;
  endpoint: string;
}): Promise<CommandResult> => {
  const approved: Approved[] = [];
  const runCopy = async (): Promise<CommandResult> => {
    for (const side of asked) {
      approved.push(await approveSide({ ...side, requesterKey, endpoint }));
    }
    const [sourceSession, targetSession] = approved as [Approved, Approved];
    const report = await staffAccessFetch<CopyReport>({
      method: "POST",
      path: "/api/staff-access/ops/copies",
      bearer: targetSession.opsToken,
      body: {
        sourceOpsToken: sourceSession.opsToken,
        ...(named.length > 0 ? { projects: named } : {}),
        ...(dryRun ? { dryRun: true } : {}),
      },
      endpoint,
    });
    return { data: report, table: () => printReport(report) };
  };
  const outcome = await runCopy().then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
  const stillLive = await endSides({ approved, requesterKey, endpoint });
  if (stillLive.length > 0) {
    throw sessionsStillLiveError(stillLive, "error" in outcome ? outcome.error : undefined);
  }
  if ("error" in outcome) throw outcome.error;
  return outcome.value;
};

const printReport = (report: CopyReport): void => {
  console.log(
    chalk.bold(
      `${report.dryRun ? "Dry run: " : ""}${sanitizeTerminalText(report.source.name)} -> ${sanitizeTerminalText(report.target.name)}`,
    ),
  );
  formatTable({
    data: report.items.map((item) => ({
      Kind: item.kind,
      Name: sanitizeTerminalText(item.name),
      Outcome: item.outcome,
      Reason: item.reason ? sanitizeTerminalText(item.reason) : "-",
    })),
    headers: ["Kind", "Name", "Outcome", "Reason"],
    colorMap: { Name: chalk.cyan },
    emptyMessage: "Nothing to copy.",
  });
  console.log(
    Object.entries(report.totals)
      .filter(([, count]) => count > 0)
      .map(([outcome, count]) => `${outcome}: ${count}`)
      .join(", ") || "Nothing to copy.",
  );
  if (report.stoppedBecause) {
    const words = Object.hasOwn(STOP_REASON_WORDS, report.stoppedBecause)
      ? STOP_REASON_WORDS[report.stoppedBecause]
      : undefined;
    const reason = sanitizeTerminalText(report.stoppedBecause);
    console.log(chalk.yellow(`Stopped early (${reason})${words ? `: ${words}` : ""}.`));
  }
};

/** Why a running copy stopped, in plain words; a reason this CLI does not know prints as is. */
const STOP_REASON_WORDS: Readonly<Record<string, string>> = {
  source_approval_ended: "the source approval ended",
  target_approval_ended: "the target approval ended",
  access_unavailable:
    "ops agent access is unavailable (switched off, cloud ops off, or the switch could not be read)",
  operator_lost: "the approving operator no longer holds the platform-operator grant",
  liveness_unreadable: "it could not check that it was still allowed to go on",
};
