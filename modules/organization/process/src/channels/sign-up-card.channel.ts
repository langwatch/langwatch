import type { SlackNoticeMessage } from "@langwatch/internal-slack";
import type { Instant } from "@langwatch/time";

/** Where one card's message sits in LangWatch's own #new-signups. */
export type SignUpCardMessageRef = Readonly<{ channel: string; ts: string }>;

/**
 * LangWatch's own sign-ups channel (ADR-228); never a Slack a customer configured. The bot can
 * edit, thread and find its own messages by their metadata key; the webhook fallback only posts.
 */
export abstract class SignUpCardChannel {
  abstract readonly edits: boolean;
  /** Posts a message; answers where it sits, or none on the webhook. */
  abstract post(input: {
    message: SlackNoticeMessage;
    messageKey?: string;
  }): Promise<SignUpCardMessageRef[]>;
  /** Redraws the message; answers none when it is gone from Slack (`message_not_found`). */
  abstract update(input: {
    ref: SignUpCardMessageRef;
    message: SlackNoticeMessage;
  }): Promise<SignUpCardMessageRef[]>;
  /** The message posted between `since` and `until` with this metadata key (never the card key). */
  abstract findCard(input: {
    messageKey: string;
    since: Instant;
    until: Instant;
  }): Promise<SignUpCardMessageRef[]>;
  /** Posts one thread line; answers where it sits. */
  abstract postLine(input: {
    ref: SignUpCardMessageRef;
    lineKey: string;
    text: string;
  }): Promise<SignUpCardMessageRef[]>;
  /** Deletes a message this bot posted: what went out for a card erased meanwhile. */
  abstract remove(input: { ref: SignUpCardMessageRef }): Promise<void>;
  /** Deletes the thread replies with these line keys: an erased account's, on a shared card. */
  abstract removeLines(input: {
    ref: SignUpCardMessageRef;
    lineKeys: readonly string[];
  }): Promise<void>;
  /** Whether the thread holds the line with this key, posted between `since` and `until`. */
  abstract hasLine(input: {
    ref: SignUpCardMessageRef;
    lineKey: string;
    since: Instant;
    until: Instant;
  }): Promise<boolean>;
}
