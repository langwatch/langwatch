import type { ApiDoor } from "@langwatch/api/hosting";
import type { AuthApi } from "@langwatch/auth-contract";
import { AuthzScopeNotFoundError, type AuthzApi } from "@langwatch/authz-contract";
import {
  IdentityMfaEnrollmentRequiredError,
  type IdentityApi,
  type OrganizationMfaStanding,
} from "@langwatch/identity-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";

type SecondFactorInput = Parameters<NonNullable<ApiDoor["authz"]["assertSecondFactor"]>>[0];

type SecondFactorPeers = {
  twoStep: Pick<AuthApi, "offersTwoStepVerification">;
  identity: Pick<IdentityApi, "getOrganizationMfaStanding">;
  authz: Pick<AuthzApi, "getScope">;
  organizations: Pick<OrganizationApi, "findPersonalTeamOwners">;
};

/** The door's second-factor gate: main's mfa-gate, asked of a person at one organization (Q184). */
export class ApiDoorSecondFactorService {
  static create(peers: SecondFactorPeers): ApiDoorSecondFactorService {
    return new ApiDoorSecondFactorService(peers);
  }

  private readonly standings = new Map<string, Promise<OrganizationMfaStanding>>();

  private constructor(private readonly peers: SecondFactorPeers) {}

  /**
   * Main's mfa-gate: the flag before any read, the standing next, and only a refusal pays for
   * the personal-workspace read, since nobody's own workspace is held by an employer's rule.
   */
  async assertSecondFactor({
    userId,
    sessionId,
    organizationId,
    scope,
  }: SecondFactorInput): Promise<void> {
    if (!this.peers.twoStep.offersTwoStepVerification()) return;

    const standing = await this.standing({ userId, sessionId, organizationId });
    if (standing.satisfaction.satisfied) return;
    if (await this.isPersonal({ organizationId, scope })) return;

    throw new IdentityMfaEnrollmentRequiredError(
      `organization ${organizationId} requires a second factor and ${userId} cannot yet prove one`,
    );
  }

  /**
   * A batch over several scopes of one organization reads the standing once: concurrent askers
   * share one read, and nothing is kept after it settles, so a later request reads afresh. Only
   * the standing is shared; the scope-dependent exemption stays with each asker.
   */
  private standing({
    userId,
    sessionId,
    organizationId,
  }: {
    userId: string;
    sessionId: string | null;
    organizationId: string;
  }): Promise<OrganizationMfaStanding> {
    const key = JSON.stringify([userId, sessionId, organizationId]);
    const known = this.standings.get(key);
    if (known) return known;

    const read = this.peers.identity
      .getOrganizationMfaStanding({ userId, organizationId, sessionId })
      .finally(() => this.standings.delete(key));
    this.standings.set(key, read);

    return read;
  }

  /** A personal project always hangs from its owner's personal team, so the team answers. */
  private async isPersonal({
    organizationId,
    scope,
  }: {
    organizationId: string;
    scope: Readonly<{ tier: "organization" | "project" | "team"; id: string }>;
  }): Promise<boolean> {
    if (scope.tier === "organization") return false;

    const teamId =
      scope.tier === "team"
        ? scope.id
        : await this.peers.authz.getScope({ projectId: scope.id }).then(
            (resolved) => (resolved.type === "project" ? resolved.teamId : null),
            (error: unknown) => {
              if (AuthzScopeNotFoundError.is(error)) return null;
              throw error;
            },
          );
    if (teamId === null) return false;

    const personal = await this.peers.organizations.findPersonalTeamOwners({
      organizationId,
      teamIds: [teamId],
    });

    return personal.length > 0;
  }
}
