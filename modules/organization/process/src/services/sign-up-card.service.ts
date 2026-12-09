/**
 * One sign-up card per person in #new-signups (ADR-228). `record` keeps an event's details and
 * sends one command to the person's card; `sync` runs in that card's ordered lane, folds the event,
 * redraws the message and threads its lines; a throw is retried. Spec: sign-up-cards.feature
 */
import { createHash, randomBytes } from "node:crypto";

import { PLATFORM_TENANT_ID } from "@langwatch/authz-contract";
import type { EventingCommandSender } from "@langwatch/eventing";
import {
  renderSignUpCardLine,
  signUpCardNotice,
  signUpRefusalDigestNotice,
  type SlackNoticeMessage,
} from "@langwatch/internal-slack";
import type { Logger } from "@langwatch/observability";
import type {
  SignUpCardDoor,
  SignUpCardEventRecordedData,
  SignUpScreenedEventData,
  SignUpVerdict,
} from "@langwatch/organization-contract";
import type { Instant } from "@langwatch/time";

import type { BlockedSignUpChannel } from "../channels/blocked-sign-up.channel.ts";
import type { SignUpCardChannel, SignUpCardMessageRef } from "../channels/sign-up-card.channel.ts";
import type { RecordSignUpCardEventCommandData } from "../eventing/sign-up-card.events.ts";
import type { SignUpAttemptRepository } from "../repositories/sign-up-attempt.repository.ts";
import type {
  SignUpCardRepository,
  SignUpCardRow,
} from "../repositories/sign-up-card.repository.ts";
import {
  applyCardEvent,
  cardInboxOf,
  cardNoticeProps,
  hashedKey,
  isShown,
  linesToPost,
  needsFloodCount,
  type SignUpCardDetails,
  type SignUpCardState,
} from "../rules/sign-up-card.rules.ts";
import { tallyReasons } from "../rules/sign-up-screening-reason.rules.ts";

/** ADR-223's flood: more than 10 refusals within 15 minutes wait for one digest. */
const FLOOD_WINDOW_MINUTES = 15;
const REFUSALS_BEFORE_DIGEST = 10;
const DIGEST_BATCH = 5_000;
const CARD_RETENTION_DAYS = 90;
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

  private constructor(private readonly deps: SignUpCardDependencies) {}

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
      await sender.send({ ...event, eventKey, cardKey, occurredAt, tenantId: PLATFORM_TENANT_ID });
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
    const seriesCount =
      company && row.companySeriesKey
        ? await screening.attempts.countCompanySeries({
            seriesKey: row.companySeriesKey,
            since: row.createdAt.subtract({ hours: screening.companySeriesWindowHours }),
            before: row.createdAt,
            excludingUserId: row.userId,
            excludingName: row.companyFoldedName ?? null,
          })
        : undefined;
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
   * A new account (worker, user's created fact) joins the card its address already has, so erasing
   * the account finds a refusal card no screening linked. No card, nothing: none is opened.
   */
  async recordAccount({ userId, email }: { userId: string; email: string }): Promise<void> {
    const sender = this.#sender;
    if (!sender) throw new Error("signup_card is not registered in this process");
    const [cardKey] = await this.deps.cards.findLiveCardKeys({ inbox: cardInboxOf({ email }) });
    if (!cardKey) return;
    const eventKey = hashedKey(cardKey, `account:${userId}`);
    await this.deps.cards.keepDetails({ cardKey, eventKey, details: { email, userId } });
    await sender.send({
      tenantId: PLATFORM_TENANT_ID,
      cardKey,
      eventKey,
      kind: "linked",
      occurredAt: this.deps.now().epochMilliseconds,
    });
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
        eventKey: `blocked:${blockId}`,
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
    if (!row || row.erased) return;
    const details = row.details[event.eventKey] ?? { email: row.email };
    const carded = { ...event, details };
    const flooding = needsFloodCount({ state: row.state, event: carded })
      ? (await this.deps.cards.countRefusalsShownSince({
          since: this.deps.now().subtract({ minutes: FLOOD_WINDOW_MINUTES }),
        })) >= REFUSALS_BEFORE_DIGEST
      : false;
    const { state, changed } = applyCardEvent({ state: row.state, event: carded, flooding });
    // A replay of a card Slack already has whole: no call to Slack, nothing to save.
    const settled =
      row.pendingLineKey === null &&
      linesToPost({ state, posted: row.postedLineKeys }).length === 0 &&
      (row.slackTs !== null || !isShown(state) || !this.deps.channel?.edits);
    if (!changed && settled) return;
    const channel = this.deps.channel;
    if (!channel || !isShown(state)) {
      await this.#save({ row, state });
      return;
    }
    if (!channel.edits) {
      await this.#postOnWebhook({ row, state, channel });
      return;
    }
    await this.#syncBot({ row, state, channel });
  }

  async #syncBot({
    row,
    state,
    channel,
  }: {
    row: SignUpCardRow;
    state: SignUpCardState;
    channel: SignUpCardChannel;
  }): Promise<void> {
    const message = this.#render(state);
    let ref: SignUpCardMessageRef | undefined =
      row.slackChannel && row.slackTs ? { channel: row.slackChannel, ts: row.slackTs } : undefined;
    let posted = [...row.postedLineKeys];
    let pending = row.pendingLineKey;
    if (ref) {
      // Deleted in Slack (`message_not_found`): a fresh card with its whole thread.
      [ref] = await channel.update({ ref, message });
      if (!ref) [posted, pending] = [[], null];
    } else {
      [ref] = await channel.findCard({ cardKey: row.cardKey, since: row.createdAt });
      if (ref) [ref] = await channel.update({ ref, message });
    }
    if (!ref) [ref] = await channel.post({ message, cardKey: row.cardKey });
    if (!ref) throw new Error("Slack answered a sign-up card post without its message id");
    await this.#save({ row, state, ref, posted, pending });
    for (const line of linesToPost({ state, posted })) {
      const lineKey = hashedKey(row.cardKey, line.key);
      const already = pending === line.key && (await channel.hasLine({ ref, lineKey }));
      if (!already) {
        await this.#save({ row, state, ref, posted, pending: line.key });
        await channel.postLine({ ref, lineKey, text: renderSignUpCardLine(line).text });
      }
      posted.push(line.key);
    }
    await this.#save({ row, state, ref, posted, pending: null });
  }

  /** The webhook cannot edit: it posts when the card first shows and when its verdict changes. */
  async #postOnWebhook({
    row,
    state,
    channel,
  }: {
    row: SignUpCardRow;
    state: SignUpCardState;
    channel: SignUpCardChannel;
  }): Promise<void> {
    const { verdict } = cardNoticeProps({ state, appUrl: this.deps.appUrl });
    if (state.postedVerdict !== verdict) {
      await channel.post({ message: this.#render(state) });
    }
    await this.#save({ row, state: { ...state, postedVerdict: verdict } });
  }

  #render(state: SignUpCardState): SlackNoticeMessage {
    return signUpCardNotice.render({
      props: cardNoticeProps({ state, appUrl: this.deps.appUrl }),
      origin: this.#origin(),
    });
  }

  #origin() {
    return {
      environment: new URL(this.deps.appUrl).host,
      sentAt: this.deps.now().epochMilliseconds,
    };
  }

  async #save({
    row,
    state,
    ref,
    posted,
    pending,
  }: {
    row: SignUpCardRow;
    state: SignUpCardState;
    ref?: SignUpCardMessageRef;
    posted?: readonly string[];
    pending?: string | null;
  }): Promise<void> {
    await this.deps.cards.save({
      cardKey: row.cardKey,
      state,
      postedLineKeys: posted ?? row.postedLineKeys,
      pendingLineKey: pending === undefined ? row.pendingLineKey : pending,
      slackChannel: ref?.channel ?? row.slackChannel,
      slackTs: ref?.ts ?? row.slackTs,
    });
  }

  /** The held refusals in one post, counts and words only; nothing held, nothing posted. */
  async digest(): Promise<void> {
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
    // The held set is its key: a retry before the lanes marked them finds its own post.
    const digestKey = createHash("sha256")
      .update(
        held
          .map((row) => row.cardKey)
          .toSorted()
          .join(","),
      )
      .digest("hex");
    const channel = this.deps.channel;
    const [already] = channel
      ? await channel.findCard({
          cardKey: digestKey,
          since: this.deps.now().subtract({ hours: DIGEST_LOOK_BACK_HOURS }),
        })
      : [];
    if (channel && !already)
      await channel.post({
        cardKey: digestKey,
        message: signUpRefusalDigestNotice.render({
          props: {
            refused: states.length,
            windowMinutes: FLOOD_WINDOW_MINUTES,
            mode: watch ? "watch" : "enforce",
            reasons,
            appUrl: this.deps.appUrl,
          },
          origin: this.#origin(),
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
        eventKey: hashedKey(row.cardKey, `digested:${digestKey}`),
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
