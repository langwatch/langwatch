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
  const found = new Set((await organizationIds()).filter((id) => id !== ""));
  const gone = new Set(await elsewhere([...found]));
  if (served.kind === "only") {
    return { kind: "only", organizationIds: served.organizationIds.filter((id) => !gone.has(id)) };
  }
  // An answer for an organization replaces the routes', which may be older than its last move.
  const unasked = served.organizationIds.filter((id) => !found.has(id));
  return { kind: "all_except", organizationIds: [...unasked, ...gone] };
}
