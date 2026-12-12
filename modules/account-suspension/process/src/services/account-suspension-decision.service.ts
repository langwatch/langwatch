/**
 * The Ops door to a suspension (ADR-209, decisions 6 and 12): the operator signs the decision
 * with their passkey over a server-issued moment and each person's newest suspension, then it runs.
 */
import {
  AccountNotSuspendedError,
  AccountSuspensionDecisionExpiredError,
  type AccountSuspensionBasis,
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
  refusalOf,
  suspensionBasisOf,
  viewOf,
} from "../rules/account-suspension.rules.ts";
import type { AccountSuspensionService } from "./account-suspension.service.ts";

const RECENT_SHOWN = 50;

type Basis = {
  userId: string;
  suspensionId: string | undefined;
  basis: string;
  liftUnfinished: boolean;
  suspension: AccountSuspensionBasis["suspension"];
};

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
    const bases = await this.basesOf({ userIds: decision.userIds });
    const challenge = this.challengeOver({ operatorUserId, decision, issuedAtMs, bases });
    await this.deps.auth.verifyPasskeyAssertion({
      userId: operatorUserId,
      challenge,
      response: assertion,
    });
    const { userIds, reason } = decision;
    if (decision.action === "suspend") {
      const { outcomes } = await this.deps.operation.suspend({
        userIds,
        reason,
        actor: { kind: "operator", operatorUserId },
        signedBases: bases.map(({ userId, basis, liftUnfinished }) => ({
          userId,
          basis,
          liftUnfinished,
        })),
      });
      return { action: "suspend", outcomes };
    }
    const outcomes: Extract<AccountSuspensionDecided, { action: "unsuspend" }>["outcomes"] = [];
    for (const userId of new Set(userIds)) {
      try {
        const suspensionId = bases.find((basis) => basis.userId === userId)?.suspensionId;
        if (suspensionId === undefined) throw new AccountNotSuspendedError();
        const result = await this.deps.operation.unsuspend({
          userId,
          reason,
          operatorUserId,
          suspensionId,
        });
        outcomes.push({ userId, outcome: "lifted", result });
      } catch (error) {
        outcomes.push(refusalOf({ userId, error }));
      }
    }
    return { action: "unsuspend", outcomes };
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
    const bases = await this.basesOf({ userIds: decision.userIds });
    return this.challengeOver({ operatorUserId, decision, issuedAtMs, bases });
  }

  /** Each person's basis, in the order named, for an agent approval to sign and check again. */
  async findSuspensionBases({
    userIds,
  }: {
    userIds: readonly string[];
  }): Promise<AccountSuspensionBasis[]> {
    const bases = await this.basesOf({ userIds });
    return bases.map(({ userId, basis, liftUnfinished, suspension }) => ({
      userId,
      basis,
      liftUnfinished,
      suspension,
    }));
  }

  /** Each person's unlifted suspension, else their newest: what is signed and a lift claims. */
  private async basesOf({ userIds }: { userIds: readonly string[] }): Promise<Basis[]> {
    return Promise.all(
      userIds.map(async (userId) => {
        const [unlifted] = await this.deps.suspensions.findUnlifted({ userId });
        const [newest] = unlifted ? [unlifted] : await this.deps.suspensions.findNewest({ userId });
        return {
          userId,
          suspensionId: newest?.id,
          basis: suspensionBasisOf(newest),
          liftUnfinished: newest?.status === "lifting",
          suspension: suspensionStateOf({ newest }),
        };
      }),
    );
  }

  private challengeOver({
    operatorUserId,
    decision,
    issuedAtMs,
    bases,
  }: {
    operatorUserId: string;
    decision: AccountSuspensionDecision;
    issuedAtMs: number;
    bases: readonly Basis[];
  }): string {
    return decisionChallengeOf({
      action: decision.action,
      bases: bases.map(({ userId, basis, liftUnfinished }) => ({ userId, basis, liftUnfinished })),
      reason: decision.reason,
      operatorUserId,
      issuedAtMs,
    });
  }
}

/** A lift claimed but not finished is a person's lift already: it counts as lifted. */
function suspensionStateOf({
  newest,
}: {
  newest: { liftedAt: unknown } | undefined;
}): AccountSuspensionBasis["suspension"] {
  if (!newest) return "none";
  return newest.liftedAt === null ? "open" : "lifted";
}
