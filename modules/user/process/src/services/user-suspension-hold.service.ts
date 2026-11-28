/** The hold a suspension keeps on an account, so no reactivation path undoes it (ADR-209). */
import { UserNotFoundError, UserSuspendedError } from "@langwatch/user-contract";

import type { UserRepository } from "../repositories/user.repository.ts";

type HoldRepository = Pick<
  UserRepository,
  "findById" | "readClock" | "isSuspensionHeld" | "setSuspensionHeldAt"
>;

export class UserSuspensionHoldService {
  private constructor(private readonly repository: HoldRepository) {}

  static create({ repository }: { repository: HoldRepository }): UserSuspensionHoldService {
    return new UserSuspensionHoldService(repository);
  }

  /** Stamped from the database's clock; a release clears it. Idempotent either way. */
  async set({ id, held }: { id: string; held: boolean }): Promise<void> {
    if (!(await this.repository.findById(id))) throw new UserNotFoundError(id);
    if (held && (await this.repository.isSuspensionHeld(id))) return;
    const heldAt = held ? await this.repository.readClock() : null;
    await this.repository.setSuspensionHeldAt({ id, heldAt });
  }

  /** @throws {UserSuspendedError} while a suspension holds the account */
  async assertReleased({ id }: { id: string }): Promise<void> {
    if (await this.repository.isSuspensionHeld(id)) throw new UserSuspendedError(id);
  }
}
