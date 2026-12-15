import { EmailConfirmationRequiredError } from "@langwatch/auth-contract";
import { isEmailUnconfigured, type NotificationService } from "@langwatch/notification-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { UserApi } from "@langwatch/user-contract";

/** The peer reads that decide whether a person may found another organization. */
export type OnboardingFoundingPeers = Readonly<{
  organizations: Pick<OrganizationApi, "countMembershipsForUser">;
  users: Pick<UserApi, "findById">;
  mail: Pick<NotificationService, "getMailDelivery">;
}>;

/**
 * ADR-220 decision 5: a person's first organization is onboarding's whatever their address;
 * another waits for a confirmed one. An installation that sends no email refuses nobody.
 */
export class OnboardingFoundingService {
  readonly #peers: OnboardingFoundingPeers;

  private constructor(peers: OnboardingFoundingPeers) {
    this.#peers = peers;
  }

  static create({ peers }: { peers: OnboardingFoundingPeers }): OnboardingFoundingService {
    return new OnboardingFoundingService(peers);
  }

  async assertMayFound({ userId }: { userId: string }): Promise<void> {
    if ((await this.#peers.organizations.countMembershipsForUser({ userId })) === 0) return;
    if ((await this.#peers.users.findById({ id: userId }))?.emailVerified === true) return;
    if (isEmailUnconfigured({ mail: await this.#peers.mail.getMailDelivery() })) return;

    throw new EmailConfirmationRequiredError();
  }
}
