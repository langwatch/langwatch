import { PERSONAL_PROJECTS_VIEW_PERMISSION } from "@langwatch/authorization";
import {
  type AuthzFindPermissionsBeyondGiverInput,
  type AuthzPrincipalRef,
  type GivenInPerson,
  PersonalProjectRightInPersonOnlyError,
} from "@langwatch/authz-contract";

import type { AuthzService } from "./authz.service.ts";

/** Whether overseer access is on for this organization. */
export type ArePersonalProjectsOpen = (input: { organizationId: string }) => Promise<boolean>;

type AuthzViewerRightOptions = {
  permissions: Pick<AuthzService, "findPermissionsBeyondCaller">;
  arePersonalProjectsOpen: ArePersonalProjectsOpen;
};

/** Holding the right gives nobody the power to hand it on: a key or an actor for them never may. */
function assertMayGiveViewerRight({
  caller,
  givenInPersonBy,
}: { caller: AuthzPrincipalRef } & GivenInPerson): void {
  if (caller.type === "user" && caller.id === givenInPersonBy) return;
  throw new PersonalProjectRightInPersonOnlyError();
}

/**
 * Giving the right to look inside personal projects (ADR-272, decision 3). No admin holds it, so
 * the escalation ceiling alone refuses everybody; this lifts it for one permission only.
 */
export class AuthzViewerRightService {
  static create(options: AuthzViewerRightOptions): AuthzViewerRightService {
    return new AuthzViewerRightService(options);
  }

  private constructor(private readonly options: AuthzViewerRightOptions) {}

  /** What of these the giver may not give; the flag is read for the right only. */
  async findPermissionsBeyondGiver({
    givenInPersonBy,
    ...asked
  }: AuthzFindPermissionsBeyondGiverInput): Promise<string[]> {
    const right = PERSONAL_PROJECTS_VIEW_PERMISSION;
    const missing = await this.options.permissions.findPermissionsBeyondCaller(asked);
    if (!asked.permissions.includes(right)) return missing;
    if (!(await this.arePersonalProjectsOpen(asked))) {
      return missing.includes(right) ? missing : [...missing, right];
    }
    assertMayGiveViewerRight({ caller: asked.caller, givenInPersonBy });
    return missing.filter((permission) => permission !== right);
  }

  arePersonalProjectsOpen({ organizationId }: { organizationId: string }): Promise<boolean> {
    return this.options.arePersonalProjectsOpen({ organizationId });
  }
}
