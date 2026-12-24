// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { NurturingSignalOf } from "@langwatch/enterprise-nurturing-contract";
import type { UserApi } from "@langwatch/user-contract";

import type { NurturingClaimRepository } from "../repositories/nurturing-claim.repository.ts";
import { unixSecondsOf } from "../rules/nurturing-customer-io-timestamp.rules.ts";
import { createdPersonTraits } from "../rules/nurturing-signup-identification-service.rules.ts";
import { NurturingClaimReleaseService } from "./nurturing-claim-release.service.ts";
import type { NurturingSignupReplayService } from "./nurturing-signup-replay.service.ts";
import type { NurturingService } from "./nurturing.service.ts";

type SignupAcceptedDependencies = Readonly<{
  claims: NurturingClaimRepository;
  users: Pick<UserApi, "findById">;
  replay: Pick<NurturingSignupReplayService, "replay">;
  /** Treats this person as accepted: the Accept may still be settling the hold. */
  customerIoFor: (input: { userId: string }) => NurturingService;
}>;

/**
 * A held sign-up staff accepted: the person, what was held back about their organizations, then
 * `signup_accepted` with how long they waited.
 */
export class NurturingSignupAcceptedService {
  static create(dependencies: SignupAcceptedDependencies): NurturingSignupAcceptedService {
    return new NurturingSignupAcceptedService(dependencies);
  }

  private constructor(private readonly dependencies: SignupAcceptedDependencies) {}

  /** A refused send gives back the signal's claim and fails the delivery, so its job retries. */
  async deliver({
    signal,
    deliveredClaim,
  }: Readonly<{
    signal: NurturingSignalOf<"signup_accepted">;
    deliveredClaim: string;
  }>): Promise<void> {
    const { claims, users, replay, customerIoFor } = this.dependencies;
    const { userId, occurredAt } = signal;
    try {
      const user = await users.findById({ id: userId });
      if (!user || user.deactivatedAt) return;
      const customerIo = customerIoFor({ userId });
      const createdAt = user.createdAt.getTime();
      const traits = {
        ...createdPersonTraits({ user, createdAt }),
        ...(user.emailVerified && { email_verified: true }),
      };
      await customerIo.batchOrThrow([{ type: "identify", userId, traits }]);
      await replay.replay({ userId, user, createdAt, acceptedAt: occurredAt, customerIo });
      await customerIo.batchOrThrow([
        {
          type: "track",
          userId,
          event: "signup_accepted",
          properties: { waited_seconds: unixSecondsOf(occurredAt) - unixSecondsOf(createdAt) },
          messageId: `signup_accepted:${userId}`,
        },
      ]);
    } catch (error) {
      await NurturingClaimReleaseService.create(claims).rethrowAfterReleasing({
        error,
        keys: [deliveredClaim],
      });
    }
  }
}
