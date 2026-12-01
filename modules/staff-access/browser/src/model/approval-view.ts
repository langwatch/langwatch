/** The approval page's reading of a request: its phase and what approving asks of the operator. */

import {
  accountEmailsMatch,
  type StaffAccessApprovalView,
  type StaffAccessSessionView,
} from "@langwatch/staff-access-contract";
import { toEpochMs } from "@langwatch/time";

export type ApprovalPhase =
  | "pending"
  | "expired"
  | "approved"
  | "lapsed"
  | "live"
  | "ended"
  | "denied"
  | "revoked";

/**
 * What became of the request: a pending one past its expiry reads as expired before the server
 * says so, and a redeemed one reads live for its hour, then ended. An approval the agent never
 * picked up reads as lapsed, not as a request nobody approved.
 */
export function approvalPhase({
  view,
  nowMs,
}: {
  view: Pick<
    StaffAccessApprovalView,
    "status" | "expiresAt" | "approvedAt" | "redeemedAt" | "accessExpiresAt"
  >;
  nowMs: number;
}): ApprovalPhase {
  switch (view.status) {
    case "pending":
      return toEpochMs(view.expiresAt) <= nowMs ? "expired" : "pending";
    case "approved":
      return toEpochMs(view.expiresAt) <= nowMs ? "lapsed" : "approved";
    case "redeemed":
      return view.accessExpiresAt !== null && toEpochMs(view.accessExpiresAt) <= nowMs
        ? "ended"
        : "live";
    case "denied":
      return "denied";
    case "expired":
      if (view.redeemedAt !== null) return "ended";
      return view.approvedAt !== null ? "lapsed" : "expired";
    case "revoked":
      return "revoked";
  }
}

export function isTypedNameRequired({
  view,
  spendApproved,
}: {
  view: Pick<StaffAccessApprovalView, "typedNameRequired">;
  spendApproved: boolean;
}): boolean {
  return spendApproved ? view.typedNameRequired.withSpend : view.typedNameRequired.withoutSpend;
}

/** Approve is offered once the typed name and every email, when asked for, match what is shown. */
export function canApprove({
  view,
  spendApproved,
  typedName,
  typedEmail = "",
}: {
  view: Pick<
    StaffAccessApprovalView,
    "typedNameRequired" | "organizationName" | "typedAccountEmailRequired" | "subjects"
  >;
  spendApproved: boolean;
  typedName: string;
  typedEmail?: string;
}): boolean {
  if (
    view.typedAccountEmailRequired &&
    !accountEmailsMatch({
      typed: typedEmail,
      actual: view.subjects.map((subject) => subject.email),
    })
  ) {
    return false;
  }
  if (!isTypedNameRequired({ view, spendApproved })) return true;
  return typedName.trim() !== "" && typedName.trim() === (view.organizationName ?? "").trim();
}

/** "1 h 59 min", "9 min 41 s" or "41 s" from milliseconds left; never negative. */
export function formatCountdown(msLeft: number): string {
  const totalSeconds = Math.max(0, Math.ceil(msLeft / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return minutes > 0 ? `${hours} h ${minutes} min` : `${hours} h`;
  if (minutes > 0) return seconds > 0 ? `${minutes} min ${seconds} s` : `${minutes} min`;
  return `${seconds} s`;
}

/** A list's countdown: seconds only in the last minute, so a row does not change every second. */
function wholeMinutes(msLeft: number): string {
  const minuteMs = 60_000;
  return formatCountdown(msLeft < minuteMs ? msLeft : Math.floor(msLeft / minuteMs) * minuteMs);
}

/** A request the reader may open and approve: theirs, undecided and not past its expiry. */
export function isApprovable({
  session,
  nowMs,
}: {
  session: Pick<StaffAccessSessionView, "status" | "expiresAt" | "isOwnedByViewer">;
  nowMs: number;
}): boolean {
  return (
    session.isOwnedByViewer && session.status === "pending" && toEpochMs(session.expiresAt) > nowMs
  );
}

/** A row whose standing a passing second can change: waiting, approved or in its hour. */
export function isUnderway(session: Pick<StaffAccessSessionView, "status">): boolean {
  return (
    session.status === "pending" || session.status === "approved" || session.status === "redeemed"
  );
}

/** Where the operator reads a request and approves it with their passkey. */
export function approvalHref({ requestId }: { requestId: string }): string {
  return `/ops/agents/approve/${encodeURIComponent(requestId)}`;
}

/**
 * What a request or session is running out of: the time to approve it, the time its agent has to
 * pick the key up, or the hour of access.
 */
export function sessionDeadline({
  session,
  nowMs,
}: {
  session: Pick<StaffAccessSessionView, "status" | "expiresAt" | "accessExpiresAt" | "revokedAt">;
  nowMs: number;
}): { kind: "text"; label: string } | { kind: "date"; at: string } {
  const msLeft = toEpochMs(session.expiresAt) - nowMs;
  if (session.status === "pending" && msLeft > 0) {
    return { kind: "text", label: `${wholeMinutes(msLeft)} left to approve` };
  }
  if (session.status === "approved" && msLeft > 0) {
    return { kind: "text", label: `${wholeMinutes(msLeft)} left to start` };
  }
  if (session.status === "denied") return { kind: "text", label: "Never started" };
  return { kind: "date", at: session.revokedAt ?? session.accessExpiresAt ?? session.expiresAt };
}

/** A session an operator can still end: undecided, approved, or picked up and not yet over. */
export function isRevocable({
  session,
  nowMs,
}: {
  session: Pick<StaffAccessSessionView, "status" | "expiresAt" | "accessExpiresAt">;
  nowMs: number;
}): boolean {
  if (session.status === "pending" || session.status === "approved") {
    return session.status === "approved" || toEpochMs(session.expiresAt) > nowMs;
  }
  if (session.status !== "redeemed") return false;
  return session.accessExpiresAt === null || toEpochMs(session.accessExpiresAt) > nowMs;
}
