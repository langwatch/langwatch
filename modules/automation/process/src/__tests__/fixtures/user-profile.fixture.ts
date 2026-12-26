import type { UserFullProfile } from "@langwatch/user-contract";

/** A stored person as the user module answers them. */
export function userProfile({
  id,
  email,
  deactivatedAt = null,
}: {
  id: string;
  email: string | null;
  deactivatedAt?: Date | null;
}): UserFullProfile {
  return {
    id,
    name: id,
    email,
    emailVerified: true,
    image: null,
    pendingSsoSetup: false,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    lastLoginAt: null,
    deactivatedAt,
    lastHomePath: null,
    tracesExplorerTourDismissedAt: null,
  };
}
