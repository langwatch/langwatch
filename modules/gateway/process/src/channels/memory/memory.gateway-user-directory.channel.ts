import type { GatewayUserDirectoryChannel } from "../gateway-user-directory.channel.ts";

/** Accounts in memory: each exists until a test erases it, or every lookup fails once it breaks. */
export class MemoryGatewayUserDirectoryChannel implements GatewayUserDirectoryChannel {
  /** The ids of each lookup, one entry per call. */
  readonly lookups: (readonly string[])[] = [];
  private readonly erased = new Set<string>();
  private outage: Error | null = null;

  private constructor() {}

  static create(): MemoryGatewayUserDirectoryChannel {
    return new MemoryGatewayUserDirectoryChannel();
  }

  /** Every id asked about, across lookups. */
  get asked(): string[] {
    return this.lookups.flat();
  }

  erase({ userId }: { userId: string }): void {
    this.erased.add(userId);
  }

  /** Every later lookup throws `error`, as an unreachable user module would. */
  failWith({ error }: { error: Error }): void {
    this.outage = error;
  }

  async existingAccounts({
    userIds,
  }: {
    userIds: readonly string[];
  }): Promise<ReadonlySet<string>> {
    this.lookups.push([...userIds]);
    if (this.outage) throw this.outage;
    return new Set(userIds.filter((userId) => !this.erased.has(userId)));
  }
}
