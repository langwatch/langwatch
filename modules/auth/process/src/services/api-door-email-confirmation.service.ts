import type { ApiDoor } from "@langwatch/api/hosting";
import { EmailConfirmationRequiredError } from "@langwatch/auth-contract";
import { isEmailUnconfigured, type NotificationService } from "@langwatch/notification-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { UserApi } from "@langwatch/user-contract";

import type { ApiDoorAuditService } from "./api-door-audit.service.ts";

type EmailCheckInput = Parameters<ApiDoor["authz"]["assertEmailConfirmed"]>[0];

/**
 * The door's email check (ADR-220): a person passes on their own confirmed address, an ownerless
 * key on the organization the door resolved (else its project's) holding a confirmed member. A
 * caller known by nothing is refused. An installation that sends no email refuses nobody.
 */
export class ApiDoorEmailConfirmationService {
  static create(peers: {
    users: Pick<UserApi, "findById">;
    organizations: Pick<OrganizationApi, "holdsConfirmedMember">;
    mail: Pick<NotificationService, "getMailDelivery">;
    audit: Pick<ApiDoorAuditService, "findOrganizationIds">;
  }): ApiDoorEmailConfirmationService {
    return new ApiDoorEmailConfirmationService(peers);
  }

  private constructor(
    private readonly peers: {
      users: Pick<UserApi, "findById">;
      organizations: Pick<OrganizationApi, "holdsConfirmedMember">;
      mail: Pick<NotificationService, "getMailDelivery">;
      audit: Pick<ApiDoorAuditService, "findOrganizationIds">;
    },
  ) {}

  async assertEmailConfirmed(input: EmailCheckInput): Promise<void> {
    if (isEmailUnconfigured({ mail: await this.peers.mail.getMailDelivery() })) return;
    if (await this.confirmedBehind(input)) return;

    throw new EmailConfirmationRequiredError();
  }

  private async confirmedBehind({
    userId,
    projectId,
    organizationId,
  }: EmailCheckInput): Promise<boolean> {
    if (userId !== null) {
      return (await this.peers.users.findById({ id: userId }))?.emailVerified === true;
    }
    const vouching =
      organizationId ??
      (projectId === null
        ? null
        : ((await this.peers.audit.findOrganizationIds({ tier: "project", id: projectId }))[0] ??
          null));

    return (
      vouching !== null &&
      (await this.peers.organizations.holdsConfirmedMember({ organizationId: vouching }))
    );
  }
}
