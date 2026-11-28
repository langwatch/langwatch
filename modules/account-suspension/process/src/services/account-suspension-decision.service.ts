/**
 * The Ops door to a suspension (ADR-209, decision 6): the operator signs the decision with
 * their passkey over a server-issued moment and the person's newest suspension, then it runs.
 */
import {
  AccountSuspensionDecisionExpiredError,
  type AccountSuspensionCeremony,
  type AccountSuspensionDecided,
  type AccountSuspensionDecision,
  type AccountSuspensionList,
} from "@langwatch/account-suspension-contract";
import type { AuthApi, PasskeyAssertionResponse } from "@langwatch/auth-contract";
import type { Instant } from "@langwatch/time";
import type { UserApi } from "@langwatch/user-contract";

import type { AccountSuspensionRepository } from "../repositories/account-suspension.repository.ts";
import {
  decisionChallengeOf,
  isDecisionFresh,
  NO_SUSPENSION_BASIS,
  viewOf,
} from "../rules/account-suspension.rules.ts";
import type { AccountSuspensionService } from "./account-suspension.service.ts";

const RECENT_SHOWN = 50;

type Deps = Readonly<{
  suspensions: AccountSuspensionRepository;
  operation: AccountSuspensionService;
  auth: Pick<AuthApi, "hasPasskey" | "passkeyAssertionOptions" | "verifyPasskeyAssertion">;
  users: Pick<UserApi, "findById">;
  now: () => Instant;
}>;

export class AccountSuspensionDecisionService {
  private constructor(private readonly deps: Deps) {}

  static create(deps: Deps): AccountSuspensionDecisionService {
    return new AccountSuspensionDecisionService(deps);
  }

  async overview({ operatorUserId }: { operatorUserId: string }): Promise<AccountSuspensionList> {
    const [hasPasskey, rows] = await Promise.all([
      this.deps.auth.hasPasskey({ userId: operatorUserId }),
      this.deps.suspensions.findRecent({ limit: RECENT_SHOWN }),
    ]);
    const suspensions = await Promise.all(
      rows.map(async (row) => {
        const user = await this.deps.users.findById({ id: row.userId });
        return viewOf({ row, userEmail: user?.email ?? null });
      }),
    );
    return { hasPasskey, suspensions };
  }

  async options({
    operatorUserId,
    decision,
  }: {
    operatorUserId: string;
    decision: AccountSuspensionDecision;
  }): Promise<AccountSuspensionCeremony> {
    const issuedAtMs = this.deps.now().epochMilliseconds;
    const challenge = await this.challengeOf({ operatorUserId, decision, issuedAtMs });
    const options = await this.deps.auth.passkeyAssertionOptions({
      userId: operatorUserId,
      challenge,
    });
    return { options, issuedAtMs };
  }

  /**
   * @throws {AccountSuspensionDecisionExpiredError} past five minutes from the issued moment
   * @throws {PasskeyAssertionRefusedError} when the signature is over anything else
   */
  async decide({
    operatorUserId,
    decision,
    issuedAtMs,
    assertion,
  }: {
    operatorUserId: string;
    decision: AccountSuspensionDecision;
    issuedAtMs: number;
    assertion: PasskeyAssertionResponse;
  }): Promise<AccountSuspensionDecided> {
    if (!isDecisionFresh({ issuedAtMs, nowMs: this.deps.now().epochMilliseconds })) {
      throw new AccountSuspensionDecisionExpiredError();
    }
    const challenge = await this.challengeOf({ operatorUserId, decision, issuedAtMs });
    await this.deps.auth.verifyPasskeyAssertion({
      userId: operatorUserId,
      challenge,
      response: assertion,
    });
    const { userId, reason } = decision;
    if (decision.action === "suspend") {
      return {
        action: "suspend",
        result: await this.deps.operation.suspend({
          userId,
          reason,
          actor: { kind: "operator", operatorUserId },
        }),
      };
    }
    return {
      action: "unsuspend",
      result: await this.deps.operation.unsuspend({ userId, reason, operatorUserId }),
    };
  }

  private async challengeOf({
    operatorUserId,
    decision,
    issuedAtMs,
  }: {
    operatorUserId: string;
    decision: AccountSuspensionDecision;
    issuedAtMs: number;
  }): Promise<string> {
    const [newest] = await this.deps.suspensions.findNewest({ userId: decision.userId });
    return decisionChallengeOf({
      ...decision,
      operatorUserId,
      basis: newest?.id ?? NO_SUSPENSION_BASIS,
      issuedAtMs,
    });
  }
}
