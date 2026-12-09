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
    cardKey?: string;
  }): Promise<SignUpCardMessageRef[]>;
  /** Redraws the message; answers none when it is gone from Slack (`message_not_found`). */
  abstract update(input: {
    ref: SignUpCardMessageRef;
    message: SlackNoticeMessage;
  }): Promise<SignUpCardMessageRef[]>;
  /** This card's message posted since `since`, found by its metadata key. */
  abstract findCard(input: { cardKey: string; since: Instant }): Promise<SignUpCardMessageRef[]>;
  abstract postLine(input: {
    ref: SignUpCardMessageRef;
    lineKey: string;
    text: string;
  }): Promise<void>;
  /** Whether the thread already holds the line with this key. */
  abstract hasLine(input: { ref: SignUpCardMessageRef; lineKey: string }): Promise<boolean>;
}
