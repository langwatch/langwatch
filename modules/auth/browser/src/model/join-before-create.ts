import {
  isPublicEmailDomain,
  type JoinLookupDecision,
  type JoinRequestMine,
  extractJoinDomain,
} from "@langwatch/identity-contract";
import { z } from "zod";

/** Join-before-create interstitial: determines whether to offer workspace join. */

export interface JoinBeforeCreateInput {
  /** The address the person just confirmed. Nothing else is known yet: no
   *  account exists at this point in sign-up. */
  verifiedEmail: string;
  /**
   * Whether that address has actually been PROVED — the gate, not a hint.
   * An unverified address answers `create_workspace` without consulting the
   * lookup at all, so nothing is looked up and nothing offered.
   */
  verified: boolean;
  /**
   * What the server answered for THIS address, when it has answered. Absent
   * while the answer is in flight, when the flag is off, and whenever the
   * caller has not asked — all of which render nothing.
   */
  lookup?: JoinLookupDecision;
  /** Every request this person is already waiting on, named by the server. A
   *  request on an organization the lookup never offers (the single sign-on
   *  owner's) still counts: the screen says so rather than offering an ask. */
  pending?: readonly PendingJoinRequest[];
}

/** One request the person is waiting on, as `identity.joinRequests.mine` names it. */
export type PendingJoinRequest = Pick<
  JoinRequestMine[number],
  "organizationId" | "organizationName"
>;

/** An organization the person could join instead of creating their own. */
export interface JoinableOrganization {
  id: string;
  name: string;
  /** Rounded, never the exact number — see `coarseColleagueCount`. */
  colleagueCount: number;
}

export type JoinBeforeCreateDecision =
  /** Nothing to offer: sign-up continues to workspace creation. */
  | { outcome: "create_workspace" }
  /** At least one organization will take them. Joining leads, creating stays
   *  available as the explicit second choice. */
  | { outcome: "offer_join"; organizations: readonly JoinableOrganization[] }
  /** The domain admits them automatically: they are a member already and the
   *  step is skipped entirely — no offer, and no workspace creation step. */
  | { outcome: "already_joined"; organization: JoinableOrganization }
  /** They have already asked. The screen says who it is waiting on, and
   *  creating an organization anyway stays a plain, explicit choice. */
  | { outcome: "awaiting_approval"; organizationNames: readonly string[] }
  /** The domain's single sign-on owner decides who joins: it is named, no
   *  workspace on the domain is offered, and creating one stays explicit. */
  | { outcome: "company_sso"; organizationName: string };

/** Resolves join offer after address verification; re-checks domain independently. */
export function resolveJoinBeforeCreate({
  verifiedEmail,
  verified,
  lookup,
  pending = [],
}: JoinBeforeCreateInput): JoinBeforeCreateDecision {
  if (!verified) return { outcome: "create_workspace" };
  // Read from the person's own requests, never from the lookup (#10158).
  if (pending.length > 0) {
    return {
      outcome: "awaiting_approval",
      organizationNames: pending.map((request) => request.organizationName),
    };
  }
  if (!lookup) return { outcome: "create_workspace" };

  const domain = extractJoinDomain(verifiedEmail);
  if (!domain || isPublicEmailDomain(domain)) {
    return { outcome: "create_workspace" };
  }

  if (lookup.outcome === "none") return { outcome: "create_workspace" };

  if (lookup.outcome === "auto") {
    return {
      outcome: "already_joined",
      organization: joinableOf(lookup.organization),
    };
  }

  if (lookup.outcome === "sso") {
    return { outcome: "company_sso", organizationName: lookup.organization.name };
  }

  if (lookup.organizations.length === 0) {
    return { outcome: "create_workspace" };
  }
  return {
    outcome: "offer_join",
    organizations: lookup.organizations.map(joinableOf),
  };
}

function joinableOf(offer: {
  organizationId: string;
  name: string;
  colleagueCount: number;
}): JoinableOrganization {
  return {
    id: offer.organizationId,
    name: offer.name,
    colleagueCount: offer.colleagueCount,
  };
}

/**
 * Where a new account goes before it makes an organization. Held here because
 * both doors create accounts: the log-in door converts an unheld address too.
 */
export const JOIN_BEFORE_CREATE_PATH = "/auth/join";

const joinOfferSchema = z.object({
  organizationId: z.string(),
  name: z.string(),
  colleagueCount: z.number(),
});

/** The join matcher's answer as the wire carries it (the contract types it `unknown`). */
export const joinLookupDecisionSchema: z.ZodType<JoinLookupDecision> = z.discriminatedUnion(
  "outcome",
  [
    z.object({ outcome: z.literal("none") }),
    z.object({ outcome: z.literal("ask"), organizations: z.array(joinOfferSchema) }),
    z.object({ outcome: z.literal("auto"), organization: joinOfferSchema }),
    z.object({
      outcome: z.literal("sso"),
      organization: z.object({ organizationId: z.string(), name: z.string() }),
    }),
  ],
);
