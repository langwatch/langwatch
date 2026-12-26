// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { NurturingSignalOf } from "@langwatch/enterprise-nurturing-contract";
import { createLogger } from "@langwatch/observability";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { UserApi } from "@langwatch/user-contract";

import type { CustomerIoChannel } from "../channels/customer-io.channel.ts";
import type { NurturingClaimRepository } from "../repositories/nurturing-claim.repository.ts";
import { errorTypeOf, failedStepOf, readFor } from "../rules/nurturing-accept-read.rules.ts";
import { unixSecondsOf } from "../rules/nurturing-customer-io-timestamp.rules.ts";
import { createdPersonTraits } from "../rules/nurturing-signup-identification-service.rules.ts";
import { NurturingClaimReleaseService } from "./nurturing-claim-release.service.ts";
import { NurturingHeldBackService } from "./nurturing-held-back.service.ts";
import type { NurturingSignupReplayService } from "./nurturing-signup-replay.service.ts";
import { NurturingStagedSendService } from "./nurturing-staged-send.service.ts";
import type { NurturingService } from "./nurturing.service.ts";

type AcceptLogger = Readonly<{
  error(payload: Readonly<Record<string, unknown>>, message: string): void;
}>;

type SignupAcceptedDependencies = Readonly<{
  claims: NurturingClaimRepository;
  users: Pick<UserApi, "findById" | "getProfiles">;
  channel: CustomerIoChannel;
  replay: Pick<NurturingSignupReplayService, "replay">;
  /** The hold as organization reads it: the accepted fact goes out before it is settled. */
  holds: Pick<OrganizationApi, "findHeldSignUps">;
  /** Treats this person as accepted: the Accept may still be settling the hold. */
  customerIoFor: (input: {
    userId: string;
    channel: CustomerIoChannel;
    users: Pick<UserApi, "getProfiles">;
  }) => NurturingService;
  logger?: AcceptLogger;
}>;

/**
 * A held sign-up staff accepted: the person, what was held back about their organizations, then
 * `signup_accepted` with how long they waited. Someone nothing was held back from gets nothing.
 */
export class NurturingSignupAcceptedService {
  static create(dependencies: SignupAcceptedDependencies): NurturingSignupAcceptedService {
    return new NurturingSignupAcceptedService(dependencies);
  }

  private readonly logger: AcceptLogger;

  private constructor(private readonly dependencies: SignupAcceptedDependencies) {
    this.logger = dependencies.logger ?? createLogger("langwatch:nurturing:sign-up-accepted");
  }

  /**
   * Everything is read before anything is sent. A failed read, a refused send or a hold not yet
   * settled gives back the signal's claim and fails the delivery: only this person's job retries.
   */
  async deliver({
    signal,
    deliveredClaim,
    deliveryAttempt,
  }: Readonly<{
    signal: NurturingSignalOf<"signup_accepted">;
    deliveredClaim: string;
    /** The queue's 1-based delivery attempt. */
    deliveryAttempt?: number;
  }>): Promise<void> {
    const { userId } = signal;
    try {
      await this.greet({ signal, deliveryAttempt });
    } catch (error) {
      // The step and the error's class only: a store's message can carry a person's data.
      this.logger.error(
        { step: failedStepOf(error), errorType: errorTypeOf(error), userId },
        "an accepted sign-up was not sent to Customer.io; it is retried, and after its final " +
          "attempt its group is blocked: resend it from /ops/queues with Unblock",
      );
      await NurturingClaimReleaseService.create(this.dependencies.claims).rethrowAfterReleasing({
        error,
        keys: [deliveredClaim],
      });
    }
  }

  private async greet({
    signal,
    deliveryAttempt,
  }: Readonly<{
    signal: NurturingSignalOf<"signup_accepted">;
    deliveryAttempt?: number;
  }>): Promise<void> {
    const { userId, occurredAt } = signal;
    const { claims, users, channel, replay, customerIoFor } = this.dependencies;
    const held = await readFor({
      step: "the held mark",
      read: () => NurturingHeldBackService.create(claims).wasPersonHeld({ userId }),
    });
    if (!held) return;
    await this.throwWhileHeld({ userId });
    const user = await readFor({
      step: "the person",
      read: () => users.findById({ id: userId }),
    });
    if (!user || user.deactivatedAt) return;
    const stage = NurturingStagedSendService.create({ channel, users, claims });
    try {
      const customerIo = customerIoFor({ userId, channel: stage.channel, users: stage.users });
      const createdAt = user.createdAt.getTime();
      const traits = {
        ...createdPersonTraits({ user, createdAt }),
        ...(user.emailVerified && { email_verified: true }),
      };
      await customerIo.batchOrThrow([{ type: "identify", userId, traits }]);
      await replay.replay({
        userId,
        user,
        createdAt,
        acceptedAt: occurredAt,
        customerIo,
        claims: stage.claims,
        deliveryAttempt,
      });
      await customerIo.batchOrThrow([
        {
          type: "track",
          userId,
          event: "signup_accepted",
          properties: { waited_seconds: unixSecondsOf(occurredAt) - unixSecondsOf(createdAt) },
          messageId: `signup_accepted:${userId}`,
        },
      ]);
      await NurturingHeldBackService.create(stage.claims).clearPerson({ userId });
      await stage.commit();
    } catch (error) {
      await stage.discard({ error });
    }
  }

  /**
   * Organization publishes the fact before it settles the hold, and every other send for this
   * person is still held meanwhile: the replay waits for the settlement, on the queue's retry.
   */
  private async throwWhileHeld({ userId }: Readonly<{ userId: string }>): Promise<void> {
    const step = "the hold";
    const heldIds = await readFor({
      step,
      read: () => this.dependencies.holds.findHeldSignUps({ userIds: [userId] }),
    });
    if (!heldIds.includes(userId)) return;
    throw Object.assign(new Error("the sign-up hold is not settled yet"), { step });
  }
}
