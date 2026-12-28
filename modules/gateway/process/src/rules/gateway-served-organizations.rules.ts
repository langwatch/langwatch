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

/**
 * The organizations a server serves, among those whose rows a read finds on it. `elsewhere` answers
 * which of them another server serves; without it the routes alone say.
 */
export async function servedAmong({
  served,
  elsewhere,
  organizationIds,
}: {
  served: ServedOrganizations;
  elsewhere?: ((organizationIds: readonly string[]) => Promise<readonly string[]>) | undefined;
  organizationIds: () => Promise<readonly string[]> | readonly string[];
}): Promise<ServedOrganizations> {
  if (elsewhere === undefined) return served;
  const found = (await organizationIds()).filter((organizationId) => organizationId !== "");
  const gone = await elsewhere(found);
  return {
    kind: served.kind,
    organizationIds:
      served.kind === "only"
        ? served.organizationIds.filter((organizationId) => !gone.includes(organizationId))
        : [...new Set([...served.organizationIds, ...gone])],
  };
}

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
