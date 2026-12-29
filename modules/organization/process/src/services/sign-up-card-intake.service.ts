/**
 * What reaches a sign-up card from outside it (ADR-228): screened facts, staff decisions, door
 * links and refusals, each turned into one card event the card service records.
 * Spec: specs/internal-notices/sign-up-cards.feature
 */
import {
  type SignUpCardDoor,
  type SignUpScreenedEventData,
  type SignUpVerdict,
} from "@langwatch/organization-contract";
import { SignUpCardError } from "@langwatch/organization-contract/sign-up-card.errors";
import type { Instant } from "@langwatch/time";

import type { BlockedSignUpChannel } from "../channels/blocked-sign-up.channel.ts";
import type { SignUpAttemptRepository } from "../repositories/sign-up-attempt.repository.ts";
import { hashedKey } from "../rules/sign-up-card.rules.ts";
import type { SignUpCardRecord } from "./sign-up-card.service.ts";

/** One front-door refusal line per door and reason in this window, however often it is asked. */
const REFUSAL_BUCKET_MS = 10 * 60 * 1000;
/** Auth keeps a blocked sign-up's address this long; one missing inside it is not written yet. */
const BLOCKED_KEPT_MS = 24 * 60 * 60 * 1000;

/** The screening's coarse door, as the card names it; a social door is refined by the request. */
const cardDoorOf = (door: SignUpScreenedEventData["door"]): SignUpCardDoor =>
  door === "company" ? "email" : door;

/** The screening the cards read, set where screening runs (ADR-223). */
export type SignUpCardScreening = Readonly<{
  /** The screening's own rows: a screened fact's address, door and company. */
  attempts: Pick<SignUpAttemptRepository, "findById" | "countCompanySeries" | "findLatestForUsers">;
  /** The company-name series window, to count a company's look-alikes on its card. */
  companySeriesWindowHours: number;
  /** `SIGN_UP_SCREENING`: a refusal reads "Refused" in enforce, "Would be refused" in watch. */
  mode: "watch" | "enforce";
}>;

type SignUpCardIntakeDependencies = Readonly<{
  cards: Readonly<{
    record: (record: SignUpCardRecord) => Promise<void>;
    recordQuietly: (record: SignUpCardRecord) => Promise<void>;
  }>;
  blockedSignUps: BlockedSignUpChannel;
  screening: () => SignUpCardScreening | undefined;
  now: () => Instant;
}>;

export class SignUpCardIntakeService {
  private constructor(private readonly deps: SignUpCardIntakeDependencies) {}

  static create(deps: SignUpCardIntakeDependencies): SignUpCardIntakeService {
    return new SignUpCardIntakeService(deps);
  }

  /** A screened fact (worker): the attempt row brings the address, door and company. */
  async recordScreened({ fact }: { fact: SignUpScreenedEventData }): Promise<void> {
    const screening = this.deps.screening();
    const row = await screening?.attempts.findById({ screeningId: fact.screeningId });
    if (!screening || !row) return;
    const company = fact.door === "company";
    // A count names a fake pattern; a check that lets the company through measures none, so it
    // also clears a count an earlier check of the same name left on the card.
    let seriesCount: number | undefined;
    if (company && fact.decision === "allow") seriesCount = 0;
    else if (company && row.companySeriesKey) {
      seriesCount = await screening.attempts.countCompanySeries({
        seriesKey: row.companySeriesKey,
        since: row.createdAt.subtract({ hours: screening.companySeriesWindowHours }),
        before: row.createdAt,
        excludingUserId: row.userId,
        excludingName: row.companyFoldedName ?? null,
      });
    }
    const companyName = row.companyName ?? undefined;
    await this.deps.cards.record({
      email: row.email,
      details: {
        ...(company && companyName ? { companyName } : {}),
        ...(row.userId ? { userId: row.userId } : {}),
        screeningId: fact.screeningId,
      },
      event: {
        eventKey: company
          ? `company:${hashedKey(row.companyFoldedName ?? companyName ?? fact.screeningId)}:${fact.screeningId}`
          : `screened:${fact.screeningId}`,
        kind: company ? "company" : "screened",
        occurredAt: fact.occurredAt,
        ...(company ? {} : { door: cardDoorOf(fact.door) }),
        decision: fact.decision,
        decidedBy: fact.decidedBy,
        signalIds: [...fact.signalIds],
        underReview: fact.underReview,
        // The mode the screening ran in, not the one now: a switch never rewrites a verdict.
        mode: fact.mode ?? screening.mode,
        ...(fact.modelRefuseProbability === undefined
          ? {}
          : { modelRefuseProbability: fact.modelRefuseProbability }),
        ...(fact.modelReason === undefined ? {} : { modelReason: fact.modelReason }),
        ...(seriesCount === undefined ? {} : { companySeriesCount: seriesCount }),
      },
    });
  }

  /** Staff accepted, or the account was switched off: the card redraws. */
  async recordReview({
    kind,
    screeningId,
    userId,
    occurredAt,
  }: {
    kind: "accepted" | "switched_off";
    screeningId: string;
    userId: string;
    occurredAt: number;
  }): Promise<void> {
    const row = await this.deps.screening()?.attempts.findById({ screeningId });
    if (!row) return;
    await this.deps.cards.record({
      email: row.email,
      details: { userId },
      event: { eventKey: `${kind}:${screeningId}`, kind, occurredAt },
    });
  }

  /** The door linked the account to its screening: the card learns it, so its buttons show. */
  async recordLinked({
    screeningId,
    userId,
  }: {
    screeningId: string;
    userId: string;
  }): Promise<void> {
    const row = await this.deps.screening()?.attempts.findById({ screeningId });
    if (!row) return;
    await this.deps.cards.record({
      email: row.email,
      details: { userId, screeningId },
      event: { eventKey: `linked:${screeningId}`, kind: "linked" },
    });
  }

  /**
   * A front-door refusal (request): one line per door and reason per 10 minutes, however often
   * the policy is asked; a second sign-up for a taken inbox is a line on the holder's card.
   */
  async recordRefusal({
    email,
    door,
    verdict,
  }: {
    email: string;
    door: SignUpCardDoor;
    verdict: Extract<SignUpVerdict, { allowed: false }>;
  }): Promise<void> {
    const bucket = Math.floor(this.deps.now().epochMilliseconds / REFUSAL_BUCKET_MS);
    if (verdict.reason === "inbox_taken") {
      await this.deps.cards.recordQuietly({
        email: verdict.holderEmail,
        details: { aliasEmail: email, userId: verdict.holderUserId },
        event: {
          // Per door, as every refusal: a second door in the same bucket still lands on the card.
          eventKey: `alias:${email.trim().toLowerCase()}:${door}:${bucket}`,
          kind: "alias",
          door,
        },
      });
      return;
    }
    await this.deps.cards.recordQuietly({
      email,
      event: {
        eventKey: `refused:${door}:${verdict.reason}:${bucket}`,
        kind: "refused",
        door,
        refusal: verdict.reason,
      },
    });
  }

  /**
   * Auth refused a sign-up itself (worker, peer subscriber): its address is read once by `blockId`.
   * Missing inside auth's 24 hours it throws for a retry; gone after them it leaves no line.
   */
  async recordBlocked({
    blockId,
    occurredAt,
  }: {
    blockId: string;
    occurredAt: number;
  }): Promise<void> {
    const [blocked] = await this.deps.blockedSignUps.findBlockedSignUp({ blockId });
    if (!blocked) {
      if (this.deps.now().epochMilliseconds - occurredAt < BLOCKED_KEPT_MS) {
        throw SignUpCardError.blockedNotReadable();
      }
      return;
    }
    await this.deps.cards.record({
      email: blocked.email,
      event: {
        // The same refusal repeated in one bucket is one line, as at the front door.
        eventKey: `blocked:${blocked.door}:${blocked.reason}:${Math.floor(blocked.occurredAt / REFUSAL_BUCKET_MS)}`,
        kind: "refused",
        door: blocked.door,
        refusal: blocked.reason,
        occurredAt: blocked.occurredAt,
      },
    });
  }
}
