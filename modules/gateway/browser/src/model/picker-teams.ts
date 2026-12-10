/**
 * The teams a gateway scope picker offers: shared teams and the reader's own personal
 * workspace. Another member's personal workspace is theirs to configure, never a pick.
 */
export function pickerTeamsOf<T extends { isPersonal?: boolean; ownerUserId?: string | null }>(
  teams: readonly T[],
  userId: string | undefined,
): T[] {
  return teams.filter((team) => !team.isPersonal || (!!userId && team.ownerUserId === userId));
}
