/** How a write changes the agents page's overview in place, so it needs no reread. */

import type {
  StaffAccessOverview,
  StaffAccessRequesterView,
  StaffAccessSessionView,
} from "@langwatch/staff-access-contract";

type Overview = Pick<StaffAccessOverview, "requesters" | "sessions" | "awaitingYou">;

export function withEnrolledRequester<T extends Overview>({
  overview,
  requester,
}: {
  overview: T;
  requester: StaffAccessRequesterView;
}): T {
  return { ...overview, requesters: [requester, ...overview.requesters] };
}

export function withRevokedRequester<T extends Overview>({
  overview,
  requesterId,
  revokedAt,
}: {
  overview: T;
  requesterId: string;
  revokedAt: string;
}): T {
  return {
    ...overview,
    requesters: overview.requesters.map((requester) =>
      requester.id === requesterId ? { ...requester, revokedAt } : requester,
    ),
  };
}

export function withRevokedSession<T extends Overview>({
  overview,
  requestId,
  revokedAt,
}: {
  overview: T;
  requestId: string;
  revokedAt: string;
}): T {
  return {
    ...overview,
    sessions: overview.sessions.map((session) =>
      session.requestId === requestId
        ? { ...session, status: "revoked" as const, revokedAt }
        : session,
    ),
    awaitingYou: overview.awaitingYou.filter((session) => session.requestId !== requestId),
  };
}

/** The overview once the reader decided a request; a row that moved on past it stays. */
export function withDecidedSession<T extends Overview>({
  overview,
  decided,
}: {
  overview: T;
  decided: StaffAccessSessionView;
}): T {
  const { requestId, status, approvedAt, expiresAt, spendApproved } = decided;
  return {
    ...overview,
    sessions: overview.sessions.map((session) =>
      session.requestId === requestId && session.status === "pending"
        ? { ...session, status, approvedAt, expiresAt, spendApproved }
        : session,
    ),
    awaitingYou: overview.awaitingYou.filter((session) => session.requestId !== requestId),
  };
}
