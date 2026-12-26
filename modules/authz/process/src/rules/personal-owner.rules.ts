/** Whose a personal project or team is; null where the records name nobody, or two people. */
export type PersonalOwner = { ownerUserId: string | null };

/** The one owner a personal project and its team name between them. */
export function clearOwnerOf({
  named,
}: {
  named: readonly (string | null | undefined)[];
}): PersonalOwner {
  const [owner, ...others] = new Set(named.filter((userId) => typeof userId === "string"));
  return { ownerUserId: others.length === 0 ? (owner ?? null) : null };
}
