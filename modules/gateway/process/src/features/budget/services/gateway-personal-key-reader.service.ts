/**
 * Who a reader is to the personal-key rule (gateway-budget-service.feature): whether they see
 * other members' personal keys, and which key creators' accounts are gone. The budget visibility
 * and hidden-usage services both ask it, so the two never disagree.
 */
import type { GatewayBudgetReader } from "@langwatch/gateway-contract";

import type { GatewayUserDirectoryChannel } from "../../../channels/gateway-user-directory.channel.ts";
import {
  hangsOnItsCreator,
  type VirtualKeyOwnership,
} from "../../../rules/gateway-personal-key.rules.ts";
import type { GatewayScopePermissions } from "../../virtual-key/services/virtual-key-authorization.service.ts";

/** Each creator asked about so far during one read, and whether their account exists. */
export type KnownAccounts = Map<string, boolean>;

type Dependencies = Readonly<{
  permissions: Pick<GatewayScopePermissions, "sessionHolds" | "apiKeyHolds">;
  users: GatewayUserDirectoryChannel;
}>;

export class GatewayPersonalKeyReaderService {
  static create(dependencies: Dependencies): GatewayPersonalKeyReaderService {
    return new GatewayPersonalKeyReaderService(dependencies);
  }

  private constructor(private readonly dependencies: Dependencies) {}

  /**
   * Whether the reader is the system or holds `virtualKeys:viewOtherPersonal` at the org. A
   * project-bound access token is held to its one project, so an organization grant never counts.
   */
  seesOthers({
    organizationId,
    reader,
  }: {
    organizationId: string;
    reader: GatewayBudgetReader;
  }): Promise<boolean> {
    const permission = "virtualKeys:viewOtherPersonal";
    const scope = { type: "org", id: organizationId } as const;
    switch (reader.kind) {
      case "member":
        return this.dependencies.permissions.sessionHolds({
          userId: reader.userId,
          permission,
          scope,
        });
      case "apiKey":
        return this.dependencies.permissions.apiKeyHolds({
          apiKeyId: reader.apiKeyId,
          userId: reader.userId,
          organizationId,
          permission,
          scope,
        });
      case "cliAccessToken":
      case "projectKey":
        return Promise.resolve(false);
      case "system":
        return Promise.resolve(true);
    }
  }

  /**
   * The creators whose accounts are gone, the ones not yet in `accounts` asked in one lookup. A
   * failed lookup throws, so an outage fails the read rather than counting an account as gone.
   */
  async goneCreators({
    owners,
    accounts = new Map(),
  }: {
    owners: readonly (VirtualKeyOwnership | null)[];
    /** Answers kept across the reads of one request, so no creator is asked twice. */
    accounts?: KnownAccounts;
  }): Promise<ReadonlySet<string>> {
    const creators = new Set(
      owners.flatMap((owner) => (owner && hangsOnItsCreator(owner) ? [owner.createdById] : [])),
    );
    const unasked = [...creators].filter((userId) => !accounts.has(userId));
    if (unasked.length > 0) {
      const existing = await this.dependencies.users.existingAccounts({ userIds: unasked });
      for (const userId of unasked) accounts.set(userId, existing.has(userId));
    }
    return new Set([...creators].filter((userId) => accounts.get(userId) === false));
  }
}
