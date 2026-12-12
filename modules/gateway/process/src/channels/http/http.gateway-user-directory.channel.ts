import type { UserApi } from "@langwatch/user-contract";

import type { GatewayUserDirectoryChannel } from "../gateway-user-directory.channel.ts";

/** Asks the user module this tier is bound to; an account it no longer finds is gone. */
export class HttpGatewayUserDirectoryChannel implements GatewayUserDirectoryChannel {
  static create({
    users,
  }: {
    users: Pick<UserApi, "getProfiles">;
  }): HttpGatewayUserDirectoryChannel {
    return new HttpGatewayUserDirectoryChannel(users);
  }

  private constructor(private readonly users: Pick<UserApi, "getProfiles">) {}

  async existingAccounts({
    userIds,
  }: {
    userIds: readonly string[];
  }): Promise<ReadonlySet<string>> {
    if (userIds.length === 0) return new Set();
    const profiles = await this.users.getProfiles({ userIds: [...userIds] });
    return new Set(profiles.map(({ id }) => id));
  }
}
