import { LANGY_SESSION_API_KEY_NAME, LANGY_TEAM_API_KEY_NAME } from "@langwatch/api-key-contract";
import { createLogger } from "@langwatch/observability";
import { nowInstant, type Instant } from "@langwatch/time";

import type { ApiKeyRepository } from "../repositories/api-key.repository.ts";

const logger = createLogger("langwatch:api-key:langy-session");

/**
 * Retires the Langy session keys their managers never revoked. Revocation on turn end is best
 * effort: a manager that is killed outright fires no callback, so this sweep closes the tail.
 * Team conversation keys are never revoked at turn end, so they too are retired here.
 */
export class LangySessionKeyReapService {
  static create(options: {
    repository: ApiKeyRepository;
    now?: () => Instant;
  }): LangySessionKeyReapService {
    return new LangySessionKeyReapService(options.repository, options.now ?? nowInstant);
  }

  private constructor(
    private readonly repository: ApiKeyRepository,
    private readonly now: () => Instant,
  ) {}

  /** Revokes every elapsed, unrevoked Langy key and counts them; reads the clock once. */
  async reap(): Promise<number> {
    const now = this.now();
    const sessions = await this.repository.revokeExpiredByName({
      name: LANGY_SESSION_API_KEY_NAME,
      now,
    });
    const teams = await this.repository.revokeExpiredByName({
      name: LANGY_TEAM_API_KEY_NAME,
      now,
      systemManagedOnly: true,
    });
    const count = sessions + teams;
    if (count > 0) {
      logger.info({ count }, "reaped expired langy session keys");
    }

    return count;
  }
}
