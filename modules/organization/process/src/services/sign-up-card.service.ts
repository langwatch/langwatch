/**
 * One sign-up card per person in #new-signups (ADR-228). `record` keeps an event's details and
 * sends one command to the person's card; `sync` runs in that card's ordered lane, folds the event,
 * redraws the message and threads its lines; a throw is retried. Spec: sign-up-cards.feature
 */
import { createHash, randomBytes } from "node:crypto";

import { PLATFORM_TENANT_ID } from "@langwatch/authz-contract";
import type { EventingCommandSender } from "@langwatch/eventing";
import { signUpRefusalDigestNotice } from "@langwatch/internal-slack";
import type { Logger } from "@langwatch/observability";
import type {
  SignUpCardDoor,
  SignUpCardEventRecordedData,
  SignUpScreenedEventData,
  SignUpVerdict,
} from "@langwatch/organization-contract";
import type { Instant } from "@langwatch/time";

import type { BlockedSignUpChannel } from "../channels/blocked-sign-up.channel.ts";
import type { SignUpCardChannel } from "../channels/sign-up-card.channel.ts";
import type { RecordSignUpCardEventCommandData } from "../eventing/sign-up-card.events.ts";
import type { SignUpAttemptRepository } from "../repositories/sign-up-attempt.repository.ts";
import type { SignUpCardRepository } from "../repositories/sign-up-card.repository.ts";
import { isShown, linesToPost } from "../rules/sign-up-card-notice.rules.ts";
import {
  applyCardEvent,
  CARD_RETENTION_DAYS,
  cardInboxOf,
  hashedKey,
  needsFloodCount,
  type SignUpCardDetails,
  type SignUpCardState,
} from "../rules/sign-up-card.rules.ts";
import { tallyReasons } from "../rules/sign-up-screening-reason.rules.ts";
import { SignUpCardDrawingService } from "./sign-up-card-drawing.service.ts";

/** ADR-223's flood: more than 10 refusals within 15 minutes wait for one digest. */
const FLOOD_WINDOW_MINUTES = 15;
const REFUSALS_BEFORE_DIGEST = 10;
const DIGEST_BATCH = 5_000;
/** One front-door refusal line per door and reason in this window, however often it is asked. */
const REFUSAL_BUCKET_MS = 10 * 60 * 1000;
/** Auth keeps a blocked sign-up's address this long; one missing inside it is not written yet. */
const BLOCKED_KEPT_MS = 24 * 60 * 60 * 1000;
/** A digest looks back this far for its own post, so a retry never posts it twice. */
const DIGEST_LOOK_BACK_HOURS = 1;

/** The screening's coarse door, as the card names it; a social door is refined by the request. */
const cardDoorOf = (door: SignUpScreenedEventData["door"]): SignUpCardDoor =>
  door === "company" ? "email" : door;

type CardSender = Pick<EventingCommandSender<RecordSignUpCardEventCommandData>, "send">;

/** The screening the cards read, set where screening runs (ADR-223). */
type SignUpCardScreening = Readonly<{
  /** The screening's own rows: a screened fact's address, door and company. */
  attempts: Pick<SignUpAttemptRepository, "findById" | "countCompanySeries" | "findLatestForUsers">;
  /** The company-name series window, to count a company's look-alikes on its card. */
  companySeriesWindowHours: number;
  /** `SIGN_UP_SCREENING`: a refusal reads "Refused" in enforce, "Would be refused" in watch. */
  mode: "watch" | "enforce";
}>;

type SignUpCardDependencies = Readonly<{
  cards: SignUpCardRepository;
  /** Absent where neither the bot nor the webhook is configured: cards fold and post nothing. */
  channel: SignUpCardChannel | undefined;
  /** Auth's own refusals, read once by `blockId`. */
  blockedSignUps: BlockedSignUpChannel;
  appUrl: string;
  now: () => Instant;
  logger: Pick<Logger, "warn" | "error">;
  /** A fresh card key for an inbox with no card yet; random by default. */
  newCardKey?: () => string;
}>;

/** One event as its producer knows it: the address, any names, and the event's ids and enums. */
export type SignUpCardRecord = Readonly<{
  email: string;
  details?: Omit<SignUpCardDetails, "email">;
  event: Omit<SignUpCardEventRecordedData, "cardKey" | "occurredAt"> & { occurredAt?: number };
}>;

export class SignUpCardService {
  #sender: CardSender | undefined;
  #screening: SignUpCardScreening | undefined;

  readonly #drawing: SignUpCardDrawingService;

  private constructor(private readonly deps: SignUpCardDependencies) {
    this.#drawing = SignUpCardDrawingService.create(deps);
  }

  #newCardKey(): string {
    return this.deps.newCardKey?.() ?? randomBytes(32).toString("hex");
  }

  static create(deps: SignUpCardDependencies): SignUpCardService {
    return new SignUpCardService(deps);
  }

  /** Screening is composed after the cards, which every module part shares. */
  useScreening(screening: SignUpCardScreening): void {
    this.#screening = screening;
  }

  /** The sender arrives once signup_card registers, after construction. */
  connect(sender: CardSender): void {
    this.#sender = sender;
  }

  /** Keeps the event's details on the card row, then sends it to the person's card lane. */
  async record({ email, details, event }: SignUpCardRecord): Promise<void> {
    const sender = this.#sender;
    if (!sender) throw new Error("signup_card is not registered in this process");
    const kept = await this.#keep({
      email,
      eventKey: event.eventKey,
      details: { email, ...details },
    });
    // The person was erased: nothing of theirs comes back until the tombstone is swept.
    for (const { cardKey, eventKey } of kept) {
      const occurredAt = event.occurredAt ?? this.deps.now().epochMilliseconds;
      const data = { ...event, eventKey, cardKey, occurredAt };
      try {
        await sender.send({ ...data, tenantId: PLATFORM_TENANT_ID });
      } catch (error) {
        // Kept on the row first, so the digest run sends it again if every try here fails.
        await this.deps.cards.keepUnsent({ cardKey, eventKey, data });
        throw error;
      }
    }
  }

  /** Sends again what a request could not; each one goes once, by its event key. */
  async #resendUnsent(sender: CardSender): Promise<void> {
    for (const { cardKey, eventKey, data } of await this.deps.cards.findUnsent({
      limit: DIGEST_BATCH,
    })) {
      try {
        await sender.send({ ...data, tenantId: PLATFORM_TENANT_ID });
        await this.deps.cards.clearUnsent({ cardKey, eventKey });
      } catch (error) {
        // One that keeps failing is reported and tried next run; it never blocks the digest.
        this.deps.logger.error(
          { error, kind: data.kind },
          "An unsent sign-up card event failed again",
        );
      }
    }
  }

  /** The inbox's random card key, and the event's key hashed with it so no name reaches the log. */
  async #keep({
    email,
    eventKey,
    details,
  }: {
    email: string;
    eventKey: string;
    details: SignUpCardDetails;
  }): Promise<{ cardKey: string; eventKey: string }[]> {
    const [cardKey] = await this.deps.cards.claimCard({
      inbox: cardInboxOf({ email }),
      userId: details.userId ?? null,
      email,
      newCardKey: this.#newCardKey(),
      at: this.deps.now(),
    });
    if (!cardKey) return [];
    const hashed = hashedKey(cardKey, eventKey);
    await this.deps.cards.keepDetails({ cardKey, eventKey: hashed, details });
    return [{ cardKey, eventKey: hashed }];
  }

  /** For a request: tried twice, then logged at error; never felt by the sign-up. */
  async recordQuietly(record: SignUpCardRecord): Promise<void> {
    try {
      await this.record(record).catch(() => this.record(record));
    } catch (error) {
      this.deps.logger.error(
        { error, kind: record.event.kind },
        "A sign-up card event was not recorded",
      );
    }
  }

  /** A screened fact (worker): the attempt row brings the address, door and company. */
  async recordScreened({ fact }: { fact: SignUpScreenedEventData }): Promise<void> {
    const screening = this.#screening;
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
    await this.record({
      email: row.email,
      details: {
        ...(company && companyName ? { companyName } : {}),
        ...(row.userId ? { userId: row.userId } : {}),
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
        mode: screening.mode,
        ...(fact.modelRefuseProbability === undefined
          ? {}
          : { modelRefuseProbability: fact.modelRefuseProbability }),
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
    const row = await this.#screening?.attempts.findById({ screeningId });
    if (!row) return;
    await this.record({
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
    const row = await this.#screening?.attempts.findById({ screeningId });
    if (!row) return;
    await this.record({
      email: row.email,
      details: { userId },
      event: { eventKey: `linked:${screeningId}`, kind: "linked" },
    });
  }

  /**
   * A new account (its door's request; user's created fact as backstop) claims its address's card
   * row with the account id, shown on no card, so erasing the account finds any refusal card,
   * even one whose event lands later. Erased already: nothing.
   */
  async recordAccount({ userId, email }: { userId: string; email: string }): Promise<void> {
    const sender = this.#sender;
    if (!sender) throw new Error("signup_card is not registered in this process");
    const kept = await this.#keep({
      email,
      eventKey: `account:${userId}`,
      details: { email, userId },
    });
    for (const { cardKey, eventKey } of kept) {
      const occurredAt = this.deps.now().epochMilliseconds;
      await sender.send({
        tenantId: PLATFORM_TENANT_ID,
        cardKey,
        eventKey,
        kind: "linked",
        occurredAt,
      });
    }
  }

  /** Which social door the request named, kept on the card before the screened fact arrives. */
  async keepScreeningDoor({
    email,
    screeningId,
    door,
  }: {
    email: string;
    screeningId: string;
    door: SignUpCardDoor;
  }): Promise<void> {
    await this.#keep({ email, eventKey: `screened:${screeningId}`, details: { email, door } });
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
      await this.recordQuietly({
        email: verdict.holderEmail,
        details: { aliasEmail: email, userId: verdict.holderUserId },
        event: {
          eventKey: `alias:${email.trim().toLowerCase()}:${bucket}`,
          kind: "alias",
          door,
        },
      });
      return;
    }
    await this.recordQuietly({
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
        throw new Error("A blocked sign-up's address is not readable yet; retry");
      }
      return;
    }
    await this.record({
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

  /** The card lane: one event per card at a time, in order, retried by the queue on a throw. */
  async sync({ event }: { event: SignUpCardEventRecordedData }): Promise<void> {
    const [row] = await this.deps.cards.findCard({ cardKey: event.cardKey });
    if (!row) return;
    if (row.erased) return this.#drawing.removeErasedPost(row);
    const details = row.details[event.eventKey] ?? { email: row.email };
    const carded = { ...event, details };
    const flooding = needsFloodCount({ state: row.state, event: carded })
      ? (await this.deps.cards.countRefusalsShownSince({
          since: this.deps.now().subtract({ minutes: FLOOD_WINDOW_MINUTES }),
        })) >= REFUSALS_BEFORE_DIGEST
      : false;
    const { state, changed } = applyCardEvent({
      state: row.state,
      event: carded,
      flooding,
      foldedAt: this.deps.now().epochMilliseconds,
    });
    // A replay of a card Slack already has whole: no call to Slack, nothing to save.
    const settled =
      row.pendingLineKey === null &&
      linesToPost({ state, posted: row.postedLineKeys }).length === 0 &&
      (row.slackTs !== null || !isShown(state) || !this.deps.channel?.edits);
    if (!changed && settled) return;
    await this.#drawing.draw({ row, state });
  }

  /** Sends what requests could not, then the held refusals in one post, counts and words only. */
  async digest(): Promise<void> {
    if (this.#sender) await this.#resendUnsent(this.#sender);
    const held = await this.deps.cards.findHeld({ limit: DIGEST_BATCH });
    if (held.length === 0) return;
    const states = held.flatMap((row) => (row.state ? [{ row, state: row.state }] : []));
    const reasons = tallyReasons(
      states.map(({ state }) => ({
        signalIds: state.signals ?? [],
        otherwise: state.decidedBy.kind === "rule" ? state.decidedBy.words : "AI judge",
      })),
    );
    const watch = states.every(({ state }) => state.verdict?.word === "would_be_refused");
    // Each hold (the card and the event that held it) is the key: a retry finds its own post,
    // and a new hold of the same cards gets a new one.
    const holdOf = (row: { cardKey: string; state: SignUpCardState | null }) =>
      `${row.cardKey}@${row.state?.announcedBy ?? ""}`;
    const digestKey = createHash("sha256")
      .update(held.map(holdOf).toSorted().join(","))
      .digest("hex");
    const channel = this.deps.channel;
    const [already] = channel
      ? await channel.findCard({
          messageKey: digestKey,
          since: this.deps.now().subtract({ hours: DIGEST_LOOK_BACK_HOURS }),
          until: this.deps.now(),
        })
      : [];
    if (channel && !already)
      await channel.post({
        messageKey: digestKey,
        message: signUpRefusalDigestNotice.render({
          props: {
            refused: states.length,
            windowMinutes: FLOOD_WINDOW_MINUTES,
            mode: watch ? "watch" : "enforce",
            reasons,
            appUrl: this.deps.appUrl,
          },
          origin: this.#drawing.origin(),
        }),
      });
    // The card's own lane marks each one, so a card event in between is never overwritten.
    const sender = this.#sender;
    if (!sender) throw new Error("signup_card is not registered in this process");
    const at = this.deps.now().epochMilliseconds;
    for (const { row } of states) {
      await sender.send({
        tenantId: PLATFORM_TENANT_ID,
        cardKey: row.cardKey,
        eventKey: hashedKey(row.cardKey, `digested:${holdOf(row)}`),
        kind: "digested",
        occurredAt: at,
      });
    }
  }

  /** An erased person's cards become tombstones: linked to the account, or holding the address. */
  async eraseForPerson({
    userId,
    email,
  }: {
    userId: string | null;
    email: string | null;
  }): Promise<void> {
    // A screening handled before the door linked the account left the card unlinked: the
    // account's own sign-up address finds it. Read before the attempts are erased.
    const linked = userId
      ? ((await this.#screening?.attempts.findLatestForUsers({ userIds: [userId] })) ?? [])
      : [];
    const emails = [...(email === null ? [] : [email]), ...linked.map(({ row }) => row.email)];
    await this.deps.cards.eraseForPerson({
      userId,
      inboxes: [...new Set(emails.map((one) => cardInboxOf({ email: one })))],
      newCardKeys: () => this.#newCardKey(),
      at: this.deps.now(),
    });
  }

  /** Cards older than 90 days go with the attempts' sweep; answers how many went. */
  async sweep(): Promise<number> {
    return this.deps.cards.deleteCreatedBefore({
      before: this.deps.now().subtract({ hours: 24 * CARD_RETENTION_DAYS }),
    });
  }
}
