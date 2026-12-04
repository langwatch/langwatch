import { ReauthenticationRequiredError } from "@langwatch/auth-contract";
import type { Instant } from "@langwatch/time";

import type { AuthSessionRepository } from "../repositories/auth-session.repository.ts";
import { isRecentSignIn } from "../rules/recent-sign-in.rules.ts";

/**
 * Whether a browser session is fresh enough to change the person's passkeys or mark an ops
 * approval passkey: their own session, not acting as someone else, opened within the recent
 * sign-in window. specs: modules/auth/specs/recent-sign-in.feature
 */
export class RecentSignInService {
  static create(deps: {
    sessions: Pick<AuthSessionRepository, "findById">;
    now: () => Instant;
  }): RecentSignInService {
    return new RecentSignInService(deps);
  }

  private constructor(
    private readonly deps: {
      sessions: Pick<AuthSessionRepository, "findById">;
      now: () => Instant;
    },
  ) {}

  async assert({ userId, sessionId }: { userId: string; sessionId: string | null }): Promise<void> {
    if (!sessionId) throw new ReauthenticationRequiredError();
    const session = await this.deps.sessions.findById({ id: sessionId });
    if (!session || !isRecentSignIn({ session, userId, now: this.deps.now() })) {
      throw new ReauthenticationRequiredError();
    }
  }
}
