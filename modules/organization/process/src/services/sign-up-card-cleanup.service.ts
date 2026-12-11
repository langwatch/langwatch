/**
 * Takes an erased sign-up card's messages out of Slack (ADR-228): the leftovers a lane failed to
 * remove and a crashed post found by its key. What is not removed stays on the tombstone for the
 * retry, and the run throws so the queue retries it.
 */
import type { Logger } from "@langwatch/observability";
import { SignUpCardError } from "@langwatch/organization-contract/sign-up-card.errors";

import type { SignUpCardChannel, SignUpCardMessageRef } from "../channels/sign-up-card.channel.ts";
import {
  type SignUpCardRepository,
  type SignUpCardRow,
} from "../repositories/sign-up-card.repository.ts";
import { lookBackWindow, removalOutcome, uniqueRefs } from "../rules/sign-up-card-slack.rules.ts";

type SignUpCardCleanupDependencies = Readonly<{
  logger: Pick<Logger, "error">;
  cards: Pick<SignUpCardRepository, "keepLeftovers" | "clearErasedPost">;
  channel: SignUpCardChannel | undefined;
}>;

export class SignUpCardCleanupService {
  private constructor(private readonly deps: SignUpCardCleanupDependencies) {}

  static create(deps: SignUpCardCleanupDependencies): SignUpCardCleanupService {
    return new SignUpCardCleanupService(deps);
  }

  /**
   * A tombstone's known leftovers go even when the search for its crashed post fails: that
   * search is kept for the retry and its failure thrown once the progress is saved.
   */
  async removeErasedPost({ row }: { row: SignUpCardRow }): Promise<void> {
    const channel = this.deps.channel;
    if (!row.erasedPost || !channel?.edits) return;
    const { cardKey } = row;
    const { search, leftovers } = row.erasedPost;
    const lookup: { found: SignUpCardMessageRef[]; error?: unknown } = search
      ? await channel
          .findCard({
            messageKey: search.messageKey,
            ...lookBackWindow({ at: search.postingSince }),
          })
          .then(
            (found) => ({ found }),
            (error: unknown) => ({ found: [], error }),
          )
      : { found: [] };
    const refs = uniqueRefs({ refs: [...leftovers, ...lookup.found] });
    const failed = await this.removeEach({ channel, refs });
    const { lost, removed } = removalOutcome({ leftovers, failed });
    // Found but not removed: kept as a leftover before the search is forgotten.
    if (lost.length > 0) await this.deps.cards.keepLeftovers({ cardKey, refs: lost });
    const searched = "error" in lookup ? null : search;
    await this.deps.cards.clearErasedPost({
      cardKey,
      handled: { search: searched, leftovers: removed },
    });
    if ("error" in lookup) throw lookup.error;
    if (failed.length > 0) throw SignUpCardError.notRemoved({ count: failed.length });
  }

  /** Removes each message, each tried even when another fails; answers the ones not removed. */
  async removeEach({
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
        this.deps.logger.error(
          { error },
          "A sign-up card message of an erased card was not removed",
        );
      });
    }
    return failed;
  }
}
