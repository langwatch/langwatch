/**
 * One person's card in #new-signups (ADR-228): the state it is drawn from, the details each event
 * brought (the address and names no event carries), and its Slack message. Platform-wide, found
 * by its inbox; swept at 90 days. Erasure leaves a tombstone with no address until the sweep.
 */
import type { SignUpCardEventRecordedData } from "@langwatch/organization-contract";
import type { Instant } from "@langwatch/time";

import type { ErasedPost } from "../rules/sign-up-card-notice.rules.ts";
import type { SignUpCardDetails, SignUpCardState } from "../rules/sign-up-card-state.rules.ts";

export type SignUpCardRow = Readonly<{
  cardKey: string;
  /** The inbox the card is found by (`cardInboxOf`). */
  inbox: string;
  /** The first address seen for this inbox. */
  email: string;
  /** Each event's personal details, by event key. */
  details: Readonly<Record<string, SignUpCardDetails>>;
  /** Null until the card lane folded its first event. */
  state: SignUpCardState | null;
  postedLineKeys: readonly string[];
  pendingLineKey: string | null;
  slackChannel: string | null;
  slackTs: string | null;
  /** Live: every account linked to its inbox. Tombstone: the accounts it refuses. */
  userIds: readonly string[];
  /** Line keys of an erased account scrubbed from this live card, for its lane to delete. */
  scrubbedLineKeys: readonly string[];
  /** How many times an erased account was scrubbed from it: the save guard. */
  scrubs: number;
  /** Erased: no address, no details, no message; a new card for its inbox or account is refused. */
  erased: boolean;
  /** On a tombstone: a post whose id was never saved, to find and delete; none otherwise. */
  erasedPost: ErasedPost | null;
  createdAt: Instant;
}>;

export abstract class SignUpCardRepository {
  /**
   * The inbox's card key, made from `newCardKey` if missing, linking `userId` to it; none once
   * the inbox or that account was erased.
   */
  abstract claimCard(input: {
    inbox: string;
    userId: string | null;
    email: string;
    newCardKey: string;
    at: Instant;
  }): Promise<string[]>;
  /**
   * Keeps one event's details before its command is sent; a key kept already keeps what it has and
   * only gains what it lacked. False when the card or the account is erased: nothing is sent.
   */
  abstract keepDetails(input: {
    cardKey: string;
    eventKey: string;
    details: SignUpCardDetails;
  }): Promise<boolean>;
  /** Keeps an event whose send failed, for the digest run to send again. */
  abstract keepUnsent(input: {
    cardKey: string;
    eventKey: string;
    data: SignUpCardEventRecordedData;
  }): Promise<void>;
  /** Unsent events on live cards, at most `limit` cards' worth. */
  abstract findUnsent(input: {
    limit: number;
  }): Promise<{ cardKey: string; eventKey: string; data: SignUpCardEventRecordedData }[]>;
  /** Keeps on a tombstone the Slack messages its lane failed to remove, for the retry. */
  abstract keepLeftovers(input: {
    cardKey: string;
    refs: readonly { channel: string; ts: string }[];
  }): Promise<void>;
  /** Forgets what a run `handled` of a tombstone's erased post; anything added since stays. */
  abstract clearErasedPost(input: { cardKey: string; handled: ErasedPost }): Promise<void>;
  /** Forgets an unsent event once it went out. */
  abstract clearUnsent(input: { cardKey: string; eventKey: string }): Promise<void>;
  /** The card, or none. */
  abstract findCard(input: { cardKey: string }): Promise<SignUpCardRow[]>;
  /**
   * Saves what the card lane folded and posted; false when the card is erased or gone. Throws
   * when an account was scrubbed since the lane read `scrubs`, so the run is retried afresh.
   */
  abstract save(input: {
    cardKey: string;
    state: SignUpCardState;
    postedLineKeys: readonly string[];
    pendingLineKey: string | null;
    slackChannel: string | null;
    slackTs: string | null;
    scrubs: number;
  }): Promise<boolean>;
  /** Forgets scrubbed lines once their Slack replies are deleted, and their posted keys. */
  abstract clearScrubbed(input: { cardKey: string; lineKeys: readonly string[] }): Promise<void>;
  /** Cards a refusal showed or held since `since`: the flood count. */
  abstract countRefusalsShownSince(input: { since: Instant }): Promise<number>;
  /** Cards waiting for the flood digest, oldest first. */
  abstract findHeld(input: { limit: number }): Promise<SignUpCardRow[]>;
  /**
   * Erases the cards linked to an account or found by these inboxes: a shared one is scrubbed of
   * it (and its `emails`) and keeps its cleanup event unsent, any other is tombstoned, and an inbox
   * with no card gets a tombstone. Answers the counts and the scrubbed cards.
   */
  abstract eraseForPerson(input: {
    userId: string | null;
    inboxes: readonly string[];
    emails: readonly string[];
    newCardKeys: () => string;
    scrubbedEventOf: (input: { cardKey: string }) => SignUpCardEventRecordedData;
    at: Instant;
  }): Promise<{ erased: number; scrubbedCardKeys: string[] }>;
  /** Deletes every card created before `before`; answers how many went. */
  abstract deleteCreatedBefore(input: { before: Instant }): Promise<number>;
}

/** Why a card lane gives up a run for the queue to retry, told apart by code, not by words. */
export type SignUpCardErrorCode = "sign_up_card_scrubbed" | "sign_up_card_messages_not_removed";

/** A card lane failure with a stable code; its words are for the log alone. */
export class SignUpCardError extends Error {
  readonly code: SignUpCardErrorCode;

  constructor({ code, message }: { code: SignUpCardErrorCode; message: string }) {
    super(message);
    this.name = "SignUpCardError";
    this.code = code;
  }

  /** A lane read the card before a scrub: the retry starts from the scrubbed row. */
  static scrubbedSinceRead({ cardKey }: { cardKey: string }): SignUpCardError {
    return new SignUpCardError({
      code: "sign_up_card_scrubbed",
      message: `Sign-up card ${cardKey} was scrubbed since its lane read it; retry`,
    });
  }

  /** Messages of an erased card stayed in Slack: the run fails so its retry removes them. */
  static notRemoved({ count }: { count: number }): SignUpCardError {
    return new SignUpCardError({
      code: "sign_up_card_messages_not_removed",
      message: `${count} message(s) of an erased sign-up card were not removed`,
    });
  }
}
