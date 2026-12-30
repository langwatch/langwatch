// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import {
  type DigestMyTests,
  DigestOwnerTestsRateLimitedError,
  DigestOwnerUnavailableError,
} from "@langwatch/enterprise-digest-contract";
import type { UserApi } from "@langwatch/user-contract";

import type { DigestCallCounterRepository } from "../repositories/digest-call-counter.repository.ts";
import type { DigestTestSendService } from "./digest-test-send.service.ts";

/** The agent endpoint's cap: five calls in a fixed hour, across every caller. */
export const OWNER_TESTS_WINDOW_SECONDS = 60 * 60;
export const OWNER_TESTS_LIMIT = 5;

type Deps = Readonly<{
  /** `DIGEST_OWNER_EMAIL`: the one address these tests may go to; unset, every call refuses. */
  ownerEmail: string | undefined;
  limits: DigestCallCounterRepository;
  users: Pick<UserApi, "findByEmail">;
  tests: Pick<DigestTestSendService, "sendMyTests">;
}>;

/**
 * The owner's own test digests for the agent endpoint (ADR-005). The recipient comes from config,
 * never the caller, so the bearer grants nothing beyond mailing the owner their own week.
 */
export class DigestOwnerTestsService {
  static create(deps: Deps): DigestOwnerTestsService {
    return new DigestOwnerTestsService(deps);
  }

  private constructor(private readonly deps: Deps) {}

  /** Counts the call before anything is read; a counter that fails fails the call. */
  async send(): Promise<DigestMyTests> {
    const { allowed } = await this.deps.limits.count({
      key: "digest-owner-tests",
      windowSeconds: OWNER_TESTS_WINDOW_SECONDS,
      max: OWNER_TESTS_LIMIT,
    });
    if (!allowed) throw new DigestOwnerTestsRateLimitedError();
    const email = this.deps.ownerEmail?.trim();
    if (!email) throw new DigestOwnerUnavailableError();
    const owner = await this.deps.users.findByEmail({ email });
    if (!owner) throw new DigestOwnerUnavailableError();
    return this.deps.tests.sendMyTests({ operatorId: owner.id });
  }
}
