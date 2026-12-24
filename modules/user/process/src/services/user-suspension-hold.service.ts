/** The hold a suspension keeps on an account, so no reactivation path undoes it (ADR-209). */
import { UserNotFoundError, UserSuspendedError } from "@langwatch/user-contract";

import type { UserRepository } from "../repositories/user.repository.ts";

type HoldRepository = Pick<
  UserRepository,
  "findById" | "readClock" | "isSuspensionHeld" | "holdForSuspension" | "releaseSuspensionHold"
>;

export class UserSuspensionHoldService {
  private constructor(private readonly repository: HoldRepository) {}

  static create({ repository }: { repository: HoldRepository }): UserSuspensionHoldService {
    return new UserSuspensionHoldService(repository);
  }

  /** Stamped from the database's clock; only its suspension releases it. Idempotent. */
  async set({
    id,
    held,
    suspensionId,
    from,
  }: {
    id: string;
    held: boolean;
    suspensionId: string;
    from?: string;
  }): Promise<void> {
    if (!(await this.repository.findById(id))) throw new UserNotFoundError(id);
    if (!held) return this.repository.releaseSuspensionHold({ id, suspensionId });
    const heldAt = await this.repository.readClock();
    await this.repository.holdForSuspension({ id, suspensionId, heldAt, from });
  }

  /** @throws {UserSuspendedError} while a suspension holds the account */
  async assertReleased({ id }: { id: string }): Promise<void> {
    if (await this.repository.isSuspensionHeld(id)) throw new UserSuspendedError(id);
  }
}
