/**
 * What the post-login offer shows, decided from the two answers the server
 * gives: the offer itself and the requests this person is already waiting on.
 */
import type { JoinLookupDecision, JoinOffer } from "@langwatch/identity-contract";

/** An invitation already waiting on one of the person's proven addresses (ADR-171 v6). */
export type JoinOfferInvitation = Readonly<{
  inviteCode: string;
  organizationName: string;
  inviterName: string | null;
  role: string;
}>;

export type JoinOfferView =
  | Readonly<{ kind: "invitation"; invitation: JoinOfferInvitation }>
  | Readonly<{ kind: "admitting"; organizationName: string }>
  /** Every organization waited on that has a name to give; empty says "the administrators". */
  | Readonly<{ kind: "waiting"; organizationNames: readonly string[] }>
  /** Onboarding only: the domain's single sign-on owner decides who joins (#10158). */
  | Readonly<{ kind: "company"; organizationName: string }>
  | Readonly<{ kind: "offer"; organizations: readonly JoinOffer[] }>
  | Readonly<{ kind: "nothing" }>;

/**
 * A pending request wins over any offer. A dashboard scopes the request to the
 * organization it shows; onboarding passes none, so any request blocks
 * creating a second organization.
 */
export function joinOfferView({
  decision,
  lookup,
  waitingOn,
  currentOrganizationId,
  invitation = null,
  askHeldDown = false,
  admitting = false,
}: {
  decision: JoinLookupDecision | undefined;
  /** Sign-up's lookup, which a decline does not close: it still names what is waited on. */
  lookup?: JoinLookupDecision;
  /** The person's own requests; `mine` names each, so the wait never depends on the offer. */
  waitingOn: readonly { organizationId: string; organizationName?: string }[];
  currentOrganizationId: string | null;
  /** Only the welcome screen is handed one; it leads even over an open request. */
  invitation?: JoinOfferInvitation | null;
  /** An invitation may stand behind the ask: set aside this visit, or a failed read. */
  askHeldDown?: boolean;
  /** The welcome screen is walking through an automatic door right now. */
  admitting?: boolean;
}): JoinOfferView {
  // Accepting withdraws an open request, while waiting on it would land the joiner seat.
  if (invitation) return { kind: "invitation", invitation };

  const waiting = waitingOn.filter(
    (request) => currentOrganizationId === null || request.organizationId === currentOrganizationId,
  );
  if (waiting.length > 0) {
    return { kind: "waiting", organizationNames: namesWaitedOn({ waiting, decision, lookup }) };
  }

  // Never on an organization's own pages: a member of a workspace beside the company is working.
  if (decision?.outcome === "sso") {
    return currentOrganizationId === null
      ? { kind: "company", organizationName: decision.organization.name }
      : { kind: "nothing" };
  }

  // An automatic match is not an offer to weigh: the arrival admits them.
  if (decision?.outcome === "auto") {
    return admitting
      ? { kind: "admitting", organizationName: decision.organization.name }
      : { kind: "nothing" };
  }

  if (decision?.outcome !== "ask" || decision.organizations.length === 0 || askHeldDown) {
    return { kind: "nothing" };
  }

  if (
    currentOrganizationId !== null &&
    !decision.organizations.some((offer) => offer.organizationId === currentOrganizationId)
  ) {
    return { kind: "nothing" };
  }

  return { kind: "offer", organizations: decision.organizations };
}

/** Each request's own name, else the offer's; a request nothing names is left out. */
function namesWaitedOn({
  waiting,
  decision,
  lookup,
}: {
  waiting: readonly { organizationId: string; organizationName?: string }[];
  decision: JoinLookupDecision | undefined;
  lookup: JoinLookupDecision | undefined;
}): string[] {
  return waiting.flatMap(({ organizationId, organizationName }) => {
    const name =
      organizationName ??
      organizationNameFor({ decision, organizationId }) ??
      organizationNameFor({ decision: lookup, organizationId });
    return name === null ? [] : [name];
  });
}

/** The name, when the offer still carries it; no name reads better than a wrong one. */
function organizationNameFor({
  decision,
  organizationId,
}: {
  decision: JoinLookupDecision | undefined;
  organizationId: string;
}): string | null {
  if (decision?.outcome === "auto") {
    return decision.organization.organizationId === organizationId
      ? decision.organization.name
      : null;
  }
  if (decision?.outcome !== "ask") return null;
  return (
    decision.organizations.find((offer) => offer.organizationId === organizationId)?.name ?? null
  );
}
