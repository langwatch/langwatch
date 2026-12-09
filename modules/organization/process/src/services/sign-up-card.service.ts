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
import type { SignUpCardDoor, SignUpCardEventRecordedData } from "@langwatch/organization-contract";
import type { Instant } from "@langwatch/time";

import type { BlockedSignUpChannel } from "../channels/blocked-sign-up.channel.ts";
import type { SignUpCardChannel } from "../channels/sign-up-card.channel.ts";
import type { RecordSignUpCardEventCommandData } from "../eventing/sign-up-card.events.ts";
import type { SignUpCardRepository } from "../repositories/sign-up-card.repository.ts";
import { isShown, linesToPost } from "../rules/sign-up-card-notice.rules.ts";
import {
  blankCardState,
  type SignUpCardDetails,
  type SignUpCardState,
} from "../rules/sign-up-card-state.rules.ts";
import {
  applyCardEvent,
  CARD_RETENTION_DAYS,
  cardInboxOf,
  hashedKey,
  needsFloodCount,
} from "../rules/sign-up-card.rules.ts";
import { tallyReasons } from "../rules/sign-up-screening-reason.rules.ts";
import { SignUpCardDrawingService } from "./sign-up-card-drawing.service.ts";
import {
  SignUpCardIntakeService,
  type SignUpCardScreening,
} from "./sign-up-card-intake.service.ts";

type Intake = SignUpCardIntakeService;

/** ADR-223's flood: more than 10 refusals within 15 minutes wait for one digest. */
const FLOOD_WINDOW_MINUTES = 15;
const REFUSALS_BEFORE_DIGEST = 10;
const DIGEST_BATCH = 5_000;
/** A digest looks back this far for its own post, so a retry never posts it twice. */
const DIGEST_LOOK_BACK_HOURS = 1;

type CardSender = Pick<EventingCommandSender<RecordSignUpCardEventCommandData>, "send">;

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
  readonly #intake: SignUpCardIntakeService;

  private constructor(private readonly deps: SignUpCardDependencies) {
    this.#drawing = SignUpCardDrawingService.create(deps);
    this.#intake = SignUpCardIntakeService.create({
      cards: this,
      blockedSignUps: deps.blockedSignUps,
      screening: () => this.#screening,
      now: deps.now,
    });
  }

  /** Screened facts, staff decisions, links and refusals, as card events (the intake service). */
  recordScreened(input: Parameters<Intake["recordScreened"]>[0]): Promise<void> {
    return this.#intake.recordScreened(input);
  }
  recordReview(input: Parameters<Intake["recordReview"]>[0]): Promise<void> {
    return this.#intake.recordReview(input);
  }
  recordLinked(input: Parameters<Intake["recordLinked"]>[0]): Promise<void> {
    return this.#intake.recordLinked(input);
  }
  recordRefusal(input: Parameters<Intake["recordRefusal"]>[0]): Promise<void> {
    return this.#intake.recordRefusal(input);
  }
  recordBlocked(input: Parameters<Intake["recordBlocked"]>[0]): Promise<void> {
    return this.#intake.recordBlocked(input);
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
    const kept = await this.deps.cards.keepDetails({ cardKey, eventKey: hashed, details });
    if (!kept) return [];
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
    await this.#keep({
      email,
      eventKey: `screened:${screeningId}`,
      details: { email, door, screeningId },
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
      // A first fold starts from the address that claimed the row, not the first event to land.
      state: row.state ?? blankCardState({ email: row.email }),
      event: carded,
      flooding,
      foldedAt: this.deps.now().epochMilliseconds,
    });
    // A replay of a card Slack already has whole: no call to Slack, nothing to save.
    const settled =
      row.pendingLineKey === null &&
      row.scrubbedLineKeys.length === 0 &&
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
    const wouldBeRefused = states.filter(
      ({ state }) => state.verdict?.word === "would_be_refused",
    ).length;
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
            refused: states.length - wouldBeRefused,
            wouldBeRefused,
            windowMinutes: FLOOD_WINDOW_MINUTES,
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

  /**
   * An erased person's cards become tombstones: linked to the account, or holding the address.
   * A card other accounts share keeps them and loses this one; its lane then cleans Slack.
   */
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
    const occurredAt = this.deps.now().epochMilliseconds;
    const scrubbedEventOf = ({ cardKey }: { cardKey: string }): SignUpCardEventRecordedData => ({
      cardKey,
      eventKey: hashedKey(cardKey, `scrubbed:${userId ?? ""}`),
      kind: "scrubbed",
      occurredAt,
    });
    const { scrubbedCardKeys } = await this.deps.cards.eraseForPerson({
      userId,
      inboxes: [...new Set(emails.map((one) => cardInboxOf({ email: one })))],
      emails,
      newCardKeys: () => this.#newCardKey(),
      scrubbedEventOf,
      at: this.deps.now(),
    });
    // Each cleanup is kept unsent with its scrub: cleared once sent, else the digest resends it.
    const failed: unknown[] = [];
    for (const cardKey of scrubbedCardKeys) {
      const data = scrubbedEventOf({ cardKey });
      try {
        if (!this.#sender) throw new Error("signup_card is not registered in this process");
        await this.#sender.send({ ...data, tenantId: PLATFORM_TENANT_ID });
        await this.deps.cards.clearUnsent({ cardKey, eventKey: data.eventKey });
      } catch (error) {
        failed.push(error);
      }
    }
    if (failed.length > 0) throw failed[0];
  }

  /** Cards older than 90 days go with the attempts' sweep; answers how many went. */
  async sweep(): Promise<number> {
    return this.deps.cards.deleteCreatedBefore({
      before: this.deps.now().subtract({ hours: 24 * CARD_RETENTION_DAYS }),
    });
  }
}
