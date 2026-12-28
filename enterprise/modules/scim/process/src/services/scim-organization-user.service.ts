// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import { ScimProtocolError } from "@langwatch/enterprise-scim-contract";
import type { UserApi } from "@langwatch/user-contract";

import type {
  ScimRepository,
  ScimUserRecord,
  ScimUserResourceRecord,
} from "../repositories/scim.repository.ts";
import { scimErrorDocument } from "../rules/scim-refusal.rules.ts";
import { isUniqueViolation } from "../rules/scim-user.rules.ts";

/** The person this organization holds, and what it says about them. */
type ScimOrganizationUser = {
  user: ScimUserRecord;
  resource: ScimUserResourceRecord | null;
  hasMembership: boolean;
};

const NAME_TAKEN = {
  status: "409",
  scimType: "uniqueness",
  detail: "User name already exists in this organization",
} as const;

/** The person as one organization holds them, and the user name they answer to there. */
export class ScimOrganizationUserService {
  static create(peers: {
    prisma: ScimRepository;
    users: Pick<UserApi, "findById">;
  }): ScimOrganizationUserService {
    return new ScimOrganizationUserService(peers);
  }

  private constructor(
    private readonly peers: { prisma: ScimRepository; users: Pick<UserApi, "findById"> },
  ) {}

  /**
   * The person as this organization holds them, else 404. A deleted resource answers for
   * nobody even while the account and its other organizations carry on.
   */
  async getOrganizationUser({
    organizationId,
    id,
  }: {
    organizationId: string;
    id: string;
  }): Promise<ScimOrganizationUser> {
    const [resource, membership] = await Promise.all([
      this.peers.prisma.findUserResource({ organizationId, userId: id }),
      this.peers.prisma.findMembership({ organizationId, userId: id }),
    ]);
    const user =
      resource?.deletedAt || (!resource && !membership)
        ? null
        : await this.peers.users.findById({ id });
    if (!user) {
      throw new ScimProtocolError(scimErrorDocument({ status: "404", detail: "User not found" }));
    }

    return { user, resource, hasMembership: membership !== null };
  }

  /** A name one person already answers to in this organization is refused, not taken. */
  async assertUserNameIsFree({
    organizationId,
    userId,
    userName,
  }: {
    organizationId: string;
    userId?: string;
    userName: string;
  }): Promise<void> {
    const { prisma } = this.peers;
    const holder = await prisma.findUserByResourceName({ organizationId, userName });
    const conflicting =
      (holder !== null && holder.id !== userId) ||
      (await prisma.hasLegacyNameConflict({ organizationId, userId, userName }));

    if (conflicting) throw new ScimProtocolError(scimErrorDocument(NAME_TAKEN));
  }

  /** The store's own uniqueness is the last word, and it reads as 409 too. */
  async saveResource(input: {
    organizationId: string;
    userId: string;
    userName: string;
    name: string | null;
    active: boolean;
  }): Promise<ScimUserResourceRecord> {
    try {
      return await this.peers.prisma.saveUserResource(input);
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;

      throw new ScimProtocolError(scimErrorDocument(NAME_TAKEN));
    }
  }
}
