/**
 * A board opened by id at the organization level, `/dashboards/<id>` (ADR-002, decisions 3
 * and 4): where it opens, from what `boards.resolve` answered. Pure, so the page and its tests
 * read one rule.
 * @see modules/dashboard/specs/dashboards-organization-area.feature
 */

import type { DashboardProject, DashboardScope } from "@langwatch/dashboard-contract";

import type { AnalyticsScopeGraph } from "../../../model/analytics-personal-project.ts";

/** What the page says of a board it cannot open; the same for every reason, deleted included. */
export const ORGANIZATION_BOARD_UNAVAILABLE = {
  title: "This dashboard was deleted or isn't shared with you.",
  back: "Back to Dashboards",
} as const;

/** The fields of the resolve answer the page decides on. */
export type ResolvedBoard = {
  readonly id: string;
  readonly scope: DashboardScope;
  /** The owning project, named only where the member reads it. */
  readonly project: DashboardProject | null;
  /** The project the board runs in: its owner when readable, else one the member reads. */
  readonly openProject: DashboardProject | null;
};

/** Where the page goes: the board in the project it opens in, or nowhere. */
export type OrganizationBoardPlace =
  | { readonly kind: "open"; readonly project: DashboardProject }
  | { readonly kind: "unavailable" };

/** Every board, a Project one included, stays at `/dashboards/<id>` (ADR-002, decision 4). */
export function organizationBoardPlace(board: ResolvedBoard): OrganizationBoardPlace {
  if (!board.openProject) return { kind: "unavailable" };
  return { kind: "open", project: board.openProject };
}

/** What the page says of a board another organization of the member's opens, by its name. */
export function organizationBoardElsewhereCopy({
  organizationName,
  currentOrganizationName,
}: {
  organizationName: string;
  currentOrganizationName: string | undefined;
}) {
  return {
    title: `This dashboard is in ${organizationName}.`,
    body: currentOrganizationName ? `You're in ${currentOrganizationName} right now.` : void 0,
    switch: `Switch to ${organizationName} and open`,
  };
}

/** An organization the member belongs to, by its address name and its name. */
export type MemberOrganization = {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
};

/** The member's organizations other than the one in view, as the scope graph lists them. */
export function otherMemberOrganizations({
  graph,
  organizationId,
}: {
  graph: AnalyticsScopeGraph;
  organizationId: string | undefined;
}): MemberOrganization[] {
  return graph.flatMap(({ id, slug, name }) =>
    id && slug && name && id !== organizationId ? [{ id, slug, name }] : [],
  );
}

/** Where a board this organization does not hold opens instead, as far as the tries have told. */
export type BoardElsewhere =
  | { readonly kind: "looking" }
  | { readonly kind: "nowhere" }
  | { readonly kind: "found"; readonly organization: MemberOrganization };

/**
 * The first organization whose own resolve opens the board. Until then, looking while any try
 * is out; once all are back, nowhere. A failed try counts as nowhere, so it names nothing.
 */
export function boardElsewhere({
  organizations,
  tries,
}: {
  organizations: readonly MemberOrganization[];
  tries: readonly { readonly board: ResolvedBoard | undefined; readonly settled: boolean }[];
}): BoardElsewhere {
  const opensAt = tries.findIndex(
    ({ board }) => board !== void 0 && organizationBoardPlace(board).kind === "open",
  );
  const organization = organizations[opensAt];
  if (organization) return { kind: "found", organization };
  return tries.every(({ settled }) => settled) ? { kind: "nowhere" } : { kind: "looking" };
}
