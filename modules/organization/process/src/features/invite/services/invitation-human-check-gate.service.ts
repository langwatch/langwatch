import type {
  OrganizationApiCreateInvitationsInput,
  OrganizationCaller,
  OrganizationHumanCheck,
  OrganizationInviteAccepted,
  OrganizationInviteCreated,
} from "@langwatch/organization-contract";

import type { HumanCheckChannel } from "../../../channels/human-check.channel.ts";
import type { OrganizationInvitationDoorService } from "./organization-invitation-door.service.ts";

/**
 * Auth's Turnstile check ahead of the invitation door (ADR-211 v5): a browser's send is asked
 * before the throttle spends, and every acceptance before the code is looked up.
 */
export class InvitationHumanCheckGateService {
  private constructor(
    private readonly humanCheck: Pick<HumanCheckChannel, "assertPassed">,
    private readonly door: Pick<OrganizationInvitationDoorService, "create" | "accept">,
  ) {}

  static create({
    humanCheck,
    door,
  }: {
    humanCheck: Pick<HumanCheckChannel, "assertPassed">;
    door: Pick<OrganizationInvitationDoorService, "create" | "accept">;
  }): InvitationHumanCheckGateService {
    return new InvitationHumanCheckGateService(humanCheck, door);
  }

  /** Only the browser's form carries a check; the management API and approvals carry none. */
  async create(
    { humanCheck, ...input }: OrganizationApiCreateInvitationsInput,
    by: OrganizationCaller,
  ): Promise<OrganizationInviteCreated[]> {
    if (humanCheck) {
      await this.humanCheck.assertPassed({ ...humanCheck, purpose: "invite_sending" });
    }
    return this.door.create(input, by);
  }

  async accept(
    { humanCheck, ...input }: Readonly<{ inviteCode: string; humanCheck: OrganizationHumanCheck }>,
    by: OrganizationCaller,
  ): Promise<OrganizationInviteAccepted> {
    await this.humanCheck.assertPassed({ ...humanCheck, purpose: "invite_acceptance" });
    return this.door.accept(input, by);
  }
}
