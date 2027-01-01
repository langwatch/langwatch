/**
 * The organizations whose rows are read from one ClickHouse server now. One that moved leaves its
 * older rows behind on the server it left, so a read over every server would count both copies.
 */
export type ServedOrganizations = Readonly<{
  kind: "only" | "all_except";
  organizationIds: readonly string[];
}>;

/** Every organization, as on an installation with one server. */
export const ALL_ORGANIZATIONS: ServedOrganizations = { kind: "all_except", organizationIds: [] };

/** Whether a row counts here; one naming no organization counts on the server that holds it. */
export function isServedHere({
  served: { kind, organizationIds },
  organizationId,
}: {
  served: ServedOrganizations;
  organizationId: string;
}): boolean {
  return organizationId === "" || organizationIds.includes(organizationId) === (kind === "only");
}
