interface PersonalTeamFields {
  isPersonal?: boolean | null;
  ownerUserId?: string | null;
}

export function isOwnPersonalTeam(team: PersonalTeamFields, userId: string | undefined): boolean {
  return !!team.isPersonal && !!userId && team.ownerUserId === userId;
}
