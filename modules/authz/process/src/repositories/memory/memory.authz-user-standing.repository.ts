import type { AuthzStanding, AuthzStandingInput } from "@langwatch/authz-contract";
import type { Instant } from "@langwatch/time";

import { AuthzUserStandingRepository } from "../authz-user-standing.repository.ts";
import type { AuthzMemoryStore } from "./authz-memory.store.ts";

/** The standing table a process without a database keeps, with the same ordering rule. */
export class MemoryAuthzUserStandingRepository extends AuthzUserStandingRepository {
  static create(options: { memory: AuthzMemoryStore }): MemoryAuthzUserStandingRepository {
    return new MemoryAuthzUserStandingRepository(options.memory);
  }

  private constructor(private readonly memory: AuthzMemoryStore) {
    super();
  }

  async recordDeactivated({ userId, at }: { userId: string; at: Instant }): Promise<void> {
    this.recordActivation({ userId, at, deactivated: true });
  }

  async recordReactivated({ userId, at }: { userId: string; at: Instant }): Promise<void> {
    this.recordActivation({ userId, at, deactivated: false });
  }

  async recordErased({ userId, at }: { userId: string; at: Instant }): Promise<void> {
    const row = this.memory.userStandings.get(userId);
    if (row) {
      row.erased = true;
      return;
    }
    this.memory.userStandings.set(userId, {
      deactivated: false,
      erased: true,
      changedAtMs: at.epochMilliseconds,
    });
  }

  async findInactiveUserIds({ userIds }: { userIds: readonly string[] }): Promise<string[]> {
    return [...new Set(userIds)].filter((userId) => this.memory.isInactiveUser(userId));
  }

  async getStanding({ organizationId, userId }: AuthzStandingInput): Promise<AuthzStanding> {
    const membership = (memberUserId: string) =>
      this.memory.memberships.get(this.memory.membershipKey(organizationId, memberUserId));
    // User ids hold no colon, so the last one splits the key; equality, as the SQL twin compares.
    const members = [...this.memory.memberships.keys()].flatMap((key) => {
      const split = key.lastIndexOf(":");
      return key.slice(0, split) === organizationId ? [key.slice(split + 1)] : [];
    });
    const someoneStands = members.some(
      (memberUserId) =>
        !membership(memberUserId)?.disabled && !this.memory.isInactiveUser(memberUserId),
    );
    // A person's grant row, revoked or not, records that they belonged, as the SQL twin reads it.
    const heldGrant = (principalId?: string) =>
      this.memory.grants.some(
        (grant) =>
          grant.organizationId === organizationId &&
          grant.principalType === "USER" &&
          grant.scopeType !== "RESOURCE" &&
          (principalId === undefined || grant.principalId === principalId),
      );
    const departed = (personId: string) =>
      membership(personId) === undefined && heldGrant(personId);

    return {
      person:
        userId === null ||
        (!this.memory.isInactiveUser(userId) &&
          membership(userId)?.disabled !== true &&
          !departed(userId)),
      organization: (members.length === 0 && !heldGrant()) || someoneStands,
    };
  }

  private recordActivation({
    userId,
    at,
    deactivated,
  }: {
    userId: string;
    at: Instant;
    deactivated: boolean;
  }): void {
    const row = this.memory.userStandings.get(userId);
    const ms = at.epochMilliseconds;
    // A tie goes to the deactivation, as the Prisma table orders it.
    if (row && (row.changedAtMs > ms || (row.changedAtMs === ms && !deactivated))) return;
    this.memory.userStandings.set(userId, {
      deactivated,
      erased: row?.erased ?? false,
      changedAtMs: ms,
    });
  }
}
