/**
 * Draws one sign-up card in Slack from its folded state (ADR-228 decision 4): the bot edits the
 * message and threads its lines, the webhook posts on first show and on a verdict change, and
 * every step is saved on the card row so a retry picks up where a crash left off.
 */
import { randomBytes } from "node:crypto";

import {
  renderSignUpCardLine,
  signUpCardNotice,
  type SlackNoticeMessage,
} from "@langwatch/internal-slack";
import type { Logger } from "@langwatch/observability";
import { type Instant, Temporal } from "@langwatch/time";

import type { SignUpCardChannel, SignUpCardMessageRef } from "../channels/sign-up-card.channel.ts";
import type {
  SignUpCardRepository,
  SignUpCardRow,
} from "../repositories/sign-up-card.repository.ts";
import { cardNoticeProps, isShown, linesToPost } from "../rules/sign-up-card-notice.rules.ts";
import { type SignUpCardState } from "../rules/sign-up-card-state.rules.ts";
import { hashedKey } from "../rules/sign-up-card.rules.ts";

/** Slack's clock and ours may differ a little: the look-back starts this much earlier. */
const LOOK_BACK_MARGIN_MINUTES = 5;

const notRemoved = (failed: readonly SignUpCardMessageRef[]): Error =>
  new Error(`${failed.length} message(s) of an erased sign-up card were not removed`);

/** One lane run's Slack writes, taken back if the card turns out erased before they are saved. */
type DrawRun = {
  row: SignUpCardRow;
  channel: SignUpCardChannel;
  wrote: SignUpCardMessageRef[];
};

type SignUpCardDrawingDependencies = Readonly<{
  logger: Pick<Logger, "warn" | "error">;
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
  async draw({ row: read, state }: { row: SignUpCardRow; state: SignUpCardState }): Promise<void> {
    const row = await this.#dropScrubbed({ row: read, state });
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

  /**
   * An erased account's thread replies go from Slack before the card is redrawn without it: the
   * scrubbed lines, and any posted line the scrubbed state no longer holds (a stale run's).
   */
  async #dropScrubbed({
    row,
    state,
  }: {
    row: SignUpCardRow;
    state: SignUpCardState;
  }): Promise<SignUpCardRow> {
    const held = new Set(state.lines.map((line) => line.key));
    const written = [...row.postedLineKeys, ...(row.pendingLineKey ? [row.pendingLineKey] : [])];
    const lineKeys = [
      ...new Set([...row.scrubbedLineKeys, ...written.filter((key) => !held.has(key))]),
    ];
    if (lineKeys.length === 0) return row;
    const { channel } = this.deps;
    const { messageKey } = state;
    if (channel?.edits && row.slackChannel && row.slackTs && messageKey !== undefined) {
      await channel.removeLines({
        ref: { channel: row.slackChannel, ts: row.slackTs },
        lineKeys: lineKeys.map((key) => hashedKey(messageKey, key)),
      });
    }
    await this.deps.cards.clearScrubbed({ cardKey: row.cardKey, lineKeys });
    const pending = row.pendingLineKey;
    return {
      ...row,
      postedLineKeys: row.postedLineKeys.filter((key) => !lineKeys.includes(key)),
      pendingLineKey: pending !== null && lineKeys.includes(pending) ? null : pending,
      scrubbedLineKeys: [],
    };
  }

  /** A tombstone's crashed post is found and deleted; a message not removed stays for the retry. */
  async removeErasedPost(row: SignUpCardRow): Promise<void> {
    const channel = this.deps.channel;
    if (!row.erasedPost || !channel?.edits) return;
    const { cardKey } = row;
    const { search, leftovers } = row.erasedPost;
    const found = search ? await this.#findErasedPost({ channel, search }) : [];
    const failed = await this.#removeEach({ channel, refs: [...leftovers, ...found] });
    // Found but not removed: kept as a leftover before the search is forgotten.
    const lost = failed.filter((ref) => !leftovers.includes(ref));
    if (lost.length > 0) await this.deps.cards.keepLeftovers({ cardKey, refs: lost });
    const removed = leftovers.filter((ref) => !failed.includes(ref));
    await this.deps.cards.clearErasedPost({ cardKey, handled: { search, leftovers: removed } });
    if (failed.length > 0) throw notRemoved(failed);
  }

  /** Removes each message, each tried even when another fails; answers the ones not removed. */
  async #removeEach({
    channel,
    refs,
  }: {
    channel: SignUpCardChannel;
    refs: readonly SignUpCardMessageRef[];
  }): Promise<SignUpCardMessageRef[]> {
    const failed: SignUpCardMessageRef[] = [];
    for (const ref of refs) {
      await channel.remove({ ref }).catch((error: unknown) => {
        failed.push(ref);
        this.deps.logger.error({ error }, "A sign-up card message of an erased card was not removed");
      });
    }
    return failed;
  }

  #findErasedPost({
    channel,
    search,
  }: {
    channel: SignUpCardChannel;
    search: { messageKey: string; postingSince: number };
  }): Promise<SignUpCardMessageRef[]> {
    const at = Temporal.Instant.fromEpochMilliseconds(search.postingSince);
    const margin = { minutes: LOOK_BACK_MARGIN_MINUTES };
    return channel.findCard({
      messageKey: search.messageKey,
      since: at.subtract(margin),
      until: at.add(margin),
    });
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
    const run: DrawRun = { row, channel, wrote: [] };
    let ref: SignUpCardMessageRef | undefined =
      row.slackChannel && row.slackTs ? { channel: row.slackChannel, ts: row.slackTs } : undefined;
    let posted = [...row.postedLineKeys];
    let pending = row.pendingLineKey;
    const keyed = await this.#keyed({ run, state: folded });
    if (!keyed) return;
    if (ref) {
      if (!(await this.#live(row))) return;
      // Deleted in Slack (`message_not_found`): a fresh card with its whole thread.
      [ref] = await channel.update({ ref, message });
      if (ref) run.wrote.push(ref);
      else {
        // Saved before the replacement is posted, so a failed post is retried, not settled.
        [posted, pending] = [[], null];
        run.row = {
          ...run.row,
          slackChannel: null,
          slackTs: null,
          postedLineKeys: [],
          pendingLineKey: null,
        };
        if (!(await this.#save({ row: run.row, state: keyed }))) return;
      }
    }
    const drawn = ref
      ? { ref, state: keyed }
      : await this.#adoptOrPost({ run, state: keyed, message });
    if (!drawn.ref) return;
    await this.#postLines({ run, state: drawn.state, ref: drawn.ref, posted, pending });
  }

  async #postLines({
    run,
    state,
    ref,
    posted,
    pending,
  }: {
    run: DrawRun;
    state: SignUpCardState & { messageKey: string };
    ref: SignUpCardMessageRef;
    posted: string[];
    pending: string | null;
  }): Promise<void> {
    if (!(await this.#saved({ run, state, ref, posted, pending }))) return;
    let current = state;
    for (const line of linesToPost({ state, posted })) {
      const lineKey = hashedKey(state.messageKey, line.key);
      const already =
        pending === line.key && (await this.#hasLine({ run, ref, lineKey, state: current }));
      if (!already) {
        current = { ...current, lineSince: this.deps.now().epochMilliseconds };
        // The guarded save is the erasure check right before the post.
        const saving = { run, state: current, ref, posted, pending: line.key };
        if (!(await this.#saved(saving))) return;
        const postedAt = current.lineSince ?? this.deps.now().epochMilliseconds;
        const text = renderSignUpCardLine({ ...line, postedAt }).text;
        run.wrote.push(...(await run.channel.postLine({ ref, lineKey, text })));
      }
      posted.push(line.key);
    }
    await this.#saved({ run, state: current, ref, posted, pending: null });
  }

  /** Looks for a crashed line only around its own last attempt, as the card post does. */
  #hasLine({
    run,
    ref,
    lineKey,
    state,
  }: {
    run: DrawRun;
    ref: SignUpCardMessageRef;
    lineKey: string;
    state: SignUpCardState;
  }): Promise<boolean> {
    const margin = { minutes: LOOK_BACK_MARGIN_MINUTES };
    const at = Temporal.Instant.fromEpochMilliseconds(state.lineSince ?? 0);
    const since = state.lineSince === undefined ? at : at.subtract(margin);
    return run.channel.hasLine({ ref, lineKey, since, until: at.add(margin) });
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
      if (!(await this.#live(row))) return;
      await channel.post({ message: this.#render(state) });
    }
    // The webhook cannot delete: a card erased right after its post is only reported.
    if (!(await this.#save({ row, state: { ...state, postedVerdict: verdict } }))) {
      this.deps.logger.error("A sign-up card was erased while the webhook posted it");
    }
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

  /**
   * No message yet, or a deleted one: a card the last attempt posted before its save failed is
   * found by its key around that attempt's saved time, not twinned. A new attempt saves its time
   * first; that guarded save is also the erasure check right before the post.
   */
  async #adoptOrPost({
    run,
    state,
    message,
  }: {
    run: DrawRun;
    state: SignUpCardState & { messageKey: string };
    message: SlackNoticeMessage;
  }): Promise<{ ref?: SignUpCardMessageRef; state: SignUpCardState & { messageKey: string } }> {
    const { row, channel } = run;
    if (state.postingSince !== undefined) {
      const at = Temporal.Instant.fromEpochMilliseconds(state.postingSince);
      const margin = { minutes: LOOK_BACK_MARGIN_MINUTES };
      const [found] = await channel.findCard({
        messageKey: state.messageKey,
        since: at.subtract(margin),
        until: at.add(margin),
      });
      if (found && !(await this.#live(row))) {
        // Erased since a crashed attempt posted it: its id was never saved, so it goes now.
        await channel.remove({ ref: found });
        return { state };
      }
      const [adopted] = found ? await channel.update({ ref: found, message }) : [];
      if (adopted) {
        run.wrote.push(adopted);
        return { ref: adopted, state };
      }
    }
    const marked = { ...state, postingSince: this.deps.now().epochMilliseconds };
    if (!(await this.#save({ row, state: marked }))) return { state: marked };
    const [ref] = await channel.post({ message, messageKey: marked.messageKey });
    if (!ref) throw new Error("Slack answered a sign-up card post without its message id");
    run.wrote.push(ref);
    return { ref, state: marked };
  }

  /** The card's own random Slack key, saved before Slack sees it: never the card key. */
  async #keyed({
    run,
    state,
  }: {
    run: DrawRun;
    state: SignUpCardState;
  }): Promise<(SignUpCardState & { messageKey: string }) | undefined> {
    const { messageKey } = state;
    if (messageKey !== undefined) return { ...state, messageKey };
    const keyed = { ...state, messageKey: randomBytes(32).toString("hex") };
    return (await this.#save({ row: run.row, state: keyed })) ? keyed : undefined;
  }

  /** Erased or swept since the lane read it: nothing more goes to Slack. */
  async #live(row: SignUpCardRow): Promise<boolean> {
    const [now] = await this.deps.cards.findCard({ cardKey: row.cardKey });
    return now !== undefined && !now.erased;
  }

  /** A save that finds the card erased takes back what this run put in Slack. */
  async #saved({
    run,
    ...save
  }: {
    run: DrawRun;
    state: SignUpCardState;
    ref: SignUpCardMessageRef;
    posted: readonly string[];
    pending: string | null;
  }): Promise<boolean> {
    if (await this.#save({ row: run.row, ...save })) return true;
    // A failure fails the run, and is kept, so its retry cleans up.
    const failed = await this.#removeEach({ channel: run.channel, refs: run.wrote.toReversed() });
    if (failed.length > 0) {
      await this.deps.cards.keepLeftovers({ cardKey: run.row.cardKey, refs: failed });
      throw notRemoved(failed);
    }
    this.deps.logger.warn(
      { removed: run.wrote.length },
      "A sign-up card was erased while its lane drew it; what it posted was removed",
    );
    return false;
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
  }): Promise<boolean> {
    return this.deps.cards.save({
      cardKey: row.cardKey,
      state,
      postedLineKeys: posted ?? row.postedLineKeys,
      pendingLineKey: pending === undefined ? row.pendingLineKey : pending,
      slackChannel: ref?.channel ?? row.slackChannel,
      slackTs: ref?.ts ?? row.slackTs,
      scrubs: row.scrubs,
    });
  }
}
