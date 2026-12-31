/**
 * Staff settle an unsure or refused sign-up (ADR-223 decision 3): only Accept frees it. An account
 * switched off while open is recorded so and keeps waiting. Each fact has ids only and goes first,
 * so a failure leaves the review open. Spec: specs/auth/sign-up-screening.feature
 */
import { PLATFORM_TENANT_ID } from "@langwatch/authz-contract";
import type { EventingCommandSender } from "@langwatch/eventing";
import type { SignUpReview, SignUpScreeningDecision } from "@langwatch/organization-contract";
import type { Instant } from "@langwatch/time";

import type {
  AcceptSignUpScreeningCommandData,
  RecordSignUpScreeningSwitchedOffCommandData,
} from "../eventing/sign-up-screening.events.ts";
import type {
  SignUpAttemptRepository,
  SignUpAttemptReview,
} from "../repositories/sign-up-attempt.repository.ts";
import type {
  SignUpReviewRepository,
  SignUpReviewRow,
} from "../repositories/sign-up-review.repository.ts";
import type { SignUpAwaitingReviewService } from "./sign-up-awaiting-review.service.ts";

/** The operator a screening's own release is accepted in: no staff member pressed Accept. */
const SIGN_UP_SCREENING_OPERATOR_ID = "sign_up_screening";

type SignUpReviewSenders = Readonly<{
  acceptSignUpScreening: Pick<EventingCommandSender<AcceptSignUpScreeningCommandData>, "send">;
  recordSignUpScreeningSwitchedOff: Pick<
    EventingCommandSender<RecordSignUpScreeningSwitchedOffCommandData>,
    "send"
  >;
}>;

type SignUpReviewDependencies = Readonly<{
  attempts: SignUpAttemptRepository;
  /** The account's review hold (ids only), which outlives the attempt sweep. */
  holds: SignUpReviewRepository;
  /** An attempt the door never linked, which holds its account by address. */
  awaiting: Pick<SignUpAwaitingReviewService, "holdingAttemptsAmong">;
  now: () => Instant;
}>;

type OpenScreening = Readonly<{ screeningId: string; decision: SignUpScreeningDecision }>;

export class SignUpReviewService {
  static create(dependencies: SignUpReviewDependencies): SignUpReviewService {
    return new SignUpReviewService(dependencies);
  }

  #senders: SignUpReviewSenders | undefined;
  /** Paid-seat releases running in this process, so calls arriving together record one fact. */
  readonly #releasing = new Map<string, Promise<void>>();

  private constructor(private readonly dependencies: SignUpReviewDependencies) {}

  /** The senders arrive once the pipeline registers, after construction. */
  connect(senders: SignUpReviewSenders): void {
    this.#senders = senders;
  }

  /** Under review while the hold waits on staff (`waitsOnStaff`), or while the attempt does. */
  async reviews({ userIds }: { userIds: readonly string[] }): Promise<SignUpReview[]> {
    const [states, holds] = await Promise.all([
      this.dependencies.attempts.findLatestForUsers({ userIds }),
      this.dependencies.holds.findForUsers({ userIds }),
    ]);
    const holdOf = new Map(holds.map((hold) => [hold.userId, hold]));
    const screened = states.flatMap(({ row, review }): SignUpReview[] => {
      if (!row.userId) return [];
      const hold = holdOf.get(row.userId);
      // A waiting hold names the screening that holds the account, whatever was screened after it,
      // and keeps Accept on offer even if an earlier Accept settled the attempt.
      const waitingHold = hold && waitsOnStaff(hold) ? hold : undefined;
      return [
        {
          userId: row.userId,
          screeningId: waitingHold?.screeningId ?? row.screeningId,
          decision: waitingHold?.decision ?? row.decision,
          underReview: waitingHold !== undefined || (row.underReview && review === null),
          review: waitingHold ? null : review,
        },
      ];
    });
    const listed = new Set(screened.map((entry) => entry.userId));
    // A hold outlives the 90-day attempt sweep; it stays on the list until it is accepted.
    const swept = holds
      .filter((hold) => waitsOnStaff(hold) && !listed.has(hold.userId))
      .map((hold) => ({
        userId: hold.userId,
        screeningId: hold.screeningId,
        decision: hold.decision,
        underReview: true,
        review: null,
      }));
    const reviewed = new Set([...listed, ...holds.map((hold) => hold.userId)]);
    const unlinked = await this.dependencies.awaiting.holdingAttemptsAmong({
      userIds: userIds.filter((userId) => !reviewed.has(userId)),
    });
    const byAddress = [...unlinked].map(([userId, attempt]) => ({
      userId,
      screeningId: attempt.screeningId,
      decision: attempt.decision,
      underReview: true,
      review: null,
    }));
    return [...screened, ...swept, ...byAddress];
  }

  async accept({
    userId,
    operatorId,
  }: {
    userId: string;
    operatorId: string;
  }): Promise<{ accepted: number }> {
    const senders = this.#connected();
    const open = await this.#openScreenings({ userId, settling: "accepted" });
    const { hold } = open;
    // No review was written: an attempt the door never linked holds the account by its address.
    const screenings =
      open.screenings.length > 0 || hold ? open.screenings : await this.#heldByAddress({ userId });
    if (screenings.length === 0 && !(hold && waitsOnStaff(hold))) return { accepted: 0 };
    const now = this.dependencies.now();
    for (const { screeningId } of screenings) {
      await senders.acceptSignUpScreening.send({
        tenantId: PLATFORM_TENANT_ID,
        screeningId,
        userId,
        operatorId,
        occurredAt: now.epochMilliseconds,
      });
    }
    // The door writes the review, then links the attempt. Where writing it failed there is none:
    // Accept stores it accepted before the attempts settle, so a failure leaves them open.
    const [first] = screenings;
    if (first && !hold) {
      await this.dependencies.holds.recordIfAbsent({ row: acceptedRow({ userId, first, now }) });
    }
    for (const { screeningId } of screenings) {
      await this.dependencies.attempts.settleReview({ screeningId, review: "accepted" });
    }
    await this.dependencies.holds.settle({ userId, at: now });
    return { accepted: screenings.length };
  }

  /**
   * A paid seat freed an account its review held: accepted in the screening's name, as every
   * release is, so nurturing replays what the hold kept back. Once settled, a repeat sends nothing.
   */
  acceptPaidSeatRelease({ userId }: { userId: string }): Promise<void> {
    const running = this.#releasing.get(userId);
    if (running) return running;
    const started = this.accept({ userId, operatorId: SIGN_UP_SCREENING_OPERATOR_ID })
      .then(() => undefined)
      .finally(() => this.#releasing.delete(userId));
    this.#releasing.set(userId, started);
    return started;
  }

  /**
   * A newer screening's review is about to free an account an unlinked attempt held by address:
   * that attempt is accepted first, in the screening's name, so nurturing replays what the hold
   * kept back, also after an unlinked allow freed it. An account with a review is left alone.
   */
  async acceptFreedAddressHold({
    userId,
    freedBy,
    reused = false,
  }: {
    userId: string;
    /** The screening whose review frees the account; a new one never counts as what held it. */
    freedBy: string;
    /** `freedBy` answered again from an earlier attempt, which may itself have held the account. */
    reused?: boolean;
  }): Promise<void> {
    if (await this.dependencies.holds.find({ userId })) return;
    const { awaiting } = this.dependencies;
    // Inside the reuse window a paid seat frees the very attempt that held the account.
    const own = reused
      ? (await awaiting.holdingAttemptsAmong({ userIds: [userId] })).get(userId)
      : undefined;
    const held =
      own?.screeningId === freedBy
        ? own
        : (await awaiting.holdingAttemptsAmong({ userIds: [userId], freedBy })).get(userId);
    if (!held) return;
    await this.#connected().acceptSignUpScreening.send({
      tenantId: PLATFORM_TENANT_ID,
      screeningId: held.screeningId,
      userId,
      operatorId: SIGN_UP_SCREENING_OPERATOR_ID,
      occurredAt: this.dependencies.now().epochMilliseconds,
    });
    await this.dependencies.attempts.settleReview({
      screeningId: held.screeningId,
      review: "accepted",
    });
  }

  /** The account was deactivated: each open review records it and keeps waiting for Accept. */
  async switchedOff({ userId, occurredAt }: { userId: string; occurredAt: number }): Promise<void> {
    const senders = this.#connected();
    const { screenings } = await this.#openScreenings({ userId, settling: "switched_off" });
    for (const { screeningId } of screenings) {
      await senders.recordSignUpScreeningSwitchedOff.send({
        tenantId: PLATFORM_TENANT_ID,
        screeningId,
        userId,
        occurredAt,
      });
      await this.dependencies.attempts.settleReview({ screeningId, review: "switched_off" });
    }
  }

  /**
   * Each open review's screening, oldest first, and a waiting hold's whose attempt was swept or
   * settled otherwise: a switched-off account still waits for Accept. An Accept whose settlement
   * failed after its fact went out publishes it again, so nurturing's replay runs again too.
   */
  async #openScreenings({
    userId,
    settling,
  }: {
    userId: string;
    settling: SignUpAttemptReview;
  }): Promise<{ screenings: OpenScreening[]; hold: SignUpReviewRow | null }> {
    const [open, hold] = await Promise.all([
      this.dependencies.attempts.findOpenReviewsForUser({ userId }),
      this.dependencies.holds.find({ userId }),
    ]);
    const screenings = open.map(({ screeningId, decision }) => ({ screeningId, decision }));
    if (
      !hold ||
      !waitsOnStaff(hold) ||
      screenings.some((e) => e.screeningId === hold.screeningId)
    ) {
      return { screenings, hold };
    }
    const attempt = await this.dependencies.attempts.findState({ screeningId: hold.screeningId });
    if (settling === "switched_off" && attempt?.review === settling) return { screenings, hold };
    const held = { screeningId: hold.screeningId, decision: hold.decision };
    return { screenings: [...screenings, held], hold };
  }

  async #heldByAddress({ userId }: { userId: string }): Promise<OpenScreening[]> {
    const holding = await this.dependencies.awaiting.holdingAttemptsAmong({ userIds: [userId] });
    const attempt = holding.get(userId);
    return attempt ? [{ screeningId: attempt.screeningId, decision: attempt.decision }] : [];
  }

  #connected(): SignUpReviewSenders {
    if (!this.#senders) throw new Error("signup_screening is not registered in this process");
    return this.#senders;
  }
}

/**
 * A hold only staff's Accept settles: one that waits, or an unsure or refuse verdict written in
 * watch or exempt at the time, which the runner gate still reads once its attempts are gone.
 */
function waitsOnStaff(hold: SignUpReviewRow): boolean {
  return hold.settledAt === null && (hold.underReview || hold.decision !== "allow");
}

/** An account accepted before the door wrote its review: the oldest open screening names it. */
function acceptedRow({
  userId,
  first,
  now,
}: {
  userId: string;
  first: OpenScreening;
  now: Instant;
}): SignUpReviewRow {
  return { userId, ...first, underReview: false, settledAt: now, createdAt: now };
}
