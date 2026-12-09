/**
 * Draws one sign-up card in Slack from its folded state (ADR-228 decision 4): the bot edits the
 * message and threads its lines, the webhook posts on first show and on a verdict change, and
 * every step is saved on the card row so a retry picks up where a crash left off.
 */
import {
  renderSignUpCardLine,
  signUpCardNotice,
  type SlackNoticeMessage,
} from "@langwatch/internal-slack";
import { type Instant, Temporal } from "@langwatch/time";

import type { SignUpCardChannel, SignUpCardMessageRef } from "../channels/sign-up-card.channel.ts";
import type {
  SignUpCardRepository,
  SignUpCardRow,
} from "../repositories/sign-up-card.repository.ts";
import {
  cardNoticeProps,
  hashedKey,
  isShown,
  linesToPost,
  type SignUpCardState,
} from "../rules/sign-up-card.rules.ts";

/** Slack's clock and ours may differ a little: the look-back starts this much earlier. */
const LOOK_BACK_MARGIN_MINUTES = 5;

type SignUpCardDrawingDependencies = Readonly<{
  cards: SignUpCardRepository;
  /** Absent where neither the bot nor the webhook is set: the state is saved, nothing drawn. */
  channel: SignUpCardChannel | undefined;
  appUrl: string;
  now: () => Instant;
}>;

export class SignUpCardDrawingService {
  private constructor(private readonly deps: SignUpCardDrawingDependencies) {}

  static create(deps: SignUpCardDrawingDependencies): SignUpCardDrawingService {
    return new SignUpCardDrawingService(deps);
  }

  /** Saves the folded state and draws it on whichever channel is set; Slack down throws. */
  async draw({ row, state }: { row: SignUpCardRow; state: SignUpCardState }): Promise<void> {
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
    state: folded,
    channel,
  }: {
    row: SignUpCardRow;
    state: SignUpCardState;
    channel: SignUpCardChannel;
  }): Promise<void> {
    const message = this.#render(folded);
    let ref: SignUpCardMessageRef | undefined =
      row.slackChannel && row.slackTs ? { channel: row.slackChannel, ts: row.slackTs } : undefined;
    let posted = [...row.postedLineKeys];
    let pending = row.pendingLineKey;
    if (ref) {
      // Deleted in Slack (`message_not_found`): a fresh card with its whole thread.
      [ref] = await channel.update({ ref, message });
      if (!ref) [posted, pending] = [[], null];
    }
    const state = ref ? folded : await this.#markPosting({ row, state: folded });
    ref ??= await this.#adoptOrPost({ row, state, channel, message });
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
      origin: this.origin(),
    });
  }

  /** Where and when a notice was drawn, for its footer. */
  origin(): { environment: string; sentAt: number } {
    return {
      environment: new URL(this.deps.appUrl).host,
      sentAt: this.deps.now().epochMilliseconds,
    };
  }

  /** No message yet, or a deleted one: a card posted before a failed save is found, not twinned. */
  async #adoptOrPost({
    row,
    state,
    channel,
    message,
  }: {
    row: SignUpCardRow;
    state: SignUpCardState;
    channel: SignUpCardChannel;
    message: SlackNoticeMessage;
  }): Promise<SignUpCardMessageRef | undefined> {
    const since = Temporal.Instant.fromEpochMilliseconds(
      state.postingSince ?? this.deps.now().epochMilliseconds,
    ).subtract({ minutes: LOOK_BACK_MARGIN_MINUTES });
    const [found] = await channel.findCard({ cardKey: row.cardKey, since });
    const [adopted] = found ? await channel.update({ ref: found, message }) : [];
    if (adopted) return adopted;
    const [ref] = await channel.post({ message, cardKey: row.cardKey });
    return ref;
  }

  /** The first post attempt's time, saved before Slack is called: a crash's look-back bound. */
  async #markPosting({
    row,
    state,
  }: {
    row: SignUpCardRow;
    state: SignUpCardState;
  }): Promise<SignUpCardState> {
    if (state.postingSince !== undefined) return state;
    const marked = { ...state, postingSince: this.deps.now().epochMilliseconds };
    await this.#save({ row, state: marked });
    return marked;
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
}
