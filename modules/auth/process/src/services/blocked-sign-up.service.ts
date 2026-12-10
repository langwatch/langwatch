import type {
  BlockedSignUp,
  BlockedSignUpRefusal,
  SignUpBlockedEventData,
} from "@langwatch/auth-contract";
import { generate } from "@langwatch/ksuid";
import type { Logger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";

import type { BlockedSignUpRepository } from "../repositories/blocked-sign-up.repository.ts";

type BlockedSignUpDeps = Readonly<{
  blockedSignUps: BlockedSignUpRepository;
  /** Records `sign_up_blocked` on auth_lifecycle; reports its own failures, never throws. */
  recordFact: (fact: SignUpBlockedEventData) => void;
  logger: Pick<Logger, "error">;
  now?: () => number;
  mintBlockId?: () => string;
}>;

/**
 * Auth's own sign-up refusals (rate limits, a failed human check): the address kept 24 hours by
 * `blockId`, and a fact without it that organization's card reacts to (ADR-228 decision 1).
 */
export class BlockedSignUpService {
  private constructor(private readonly deps: BlockedSignUpDeps) {}

  static create(deps: BlockedSignUpDeps): BlockedSignUpService {
    return new BlockedSignUpService(deps);
  }

  /** Best effort: the write is tried twice, and a failure is reported at error, never thrown. */
  async record(refusal: BlockedSignUpRefusal): Promise<void> {
    const { blockedSignUps, recordFact, logger } = this.deps;
    const blockId = (this.deps.mintBlockId ?? mintBlockId)();
    const at = (this.deps.now ?? (() => nowInstant().epochMilliseconds))();
    const record = () => blockedSignUps.record({ blockId, at, ...refusal });
    try {
      // Tried again at once: a Redis blip must not lose the refusal.
      await record().catch(record);
    } catch (error) {
      // No fact without its address: organization would chase a blockId that was never written.
      // Reported with what the card would have said, so the refusal is never lost silently.
      logger.error(
        { error, blockId, reason: refusal.reason, door: refusal.door },
        "a blocked sign-up's address could not be kept, so it reaches no sign-up card",
      );
      return;
    }
    try {
      recordFact({
        blockId,
        reason: refusal.reason,
        door: refusal.door,
        country: refusal.country,
        occurredAt: at,
      });
    } catch (error) {
      logger.error({ error, blockId }, "a blocked sign-up could not be recorded");
    }
  }

  async find(input: Readonly<{ blockId: string }>): Promise<BlockedSignUp[]> {
    const kept = await this.deps.blockedSignUps.find(input);
    return kept.map(({ email, reason, door, country, at }) => ({
      email,
      reason,
      door,
      country,
      occurredAt: at,
    }));
  }
}

const mintBlockId = (): string => generate("signupblock").toString();
