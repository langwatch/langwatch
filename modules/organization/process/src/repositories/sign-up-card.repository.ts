/**
 * One person's card in #new-signups (ADR-228): the state it is drawn from, the details each event
 * brought (the address and names no event carries), and its Slack message. Platform-wide, found
 * by its inbox; swept at 90 days. Erasure leaves a tombstone with no address until the sweep.
 */
import type { SignUpCardEventRecordedData } from "@langwatch/organization-contract";
import type { Instant } from "@langwatch/time";

import type { ErasedPost } from "../rules/sign-up-card-notice.rules.ts";
import type { SignUpCardDetails, SignUpCardState } from "../rules/sign-up-card.rules.ts";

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
  /** The account the card is linked to, kept on a tombstone so it refuses that account too. */
  userId: string | null;
  /** Erased: no address, no details, no message; a new card for its inbox or account is refused. */
  erased: boolean;
  /** On a tombstone: a post whose id was never saved, to find and delete; none otherwise. */
  erasedPost: ErasedPost | null;
  createdAt: Instant;
}>;

export abstract class SignUpCardRepository {
  /** The inbox's card key, made from `newCardKey` if missing; none once the person was erased. */
  abstract claimCard(input: {
    inbox: string;
    userId: string | null;
    email: string;
    newCardKey: string;
    at: Instant;
  }): Promise<string[]>;
  /** Keeps one event's details before its command is sent; a key kept already stays as it was. */
  abstract keepDetails(input: {
    cardKey: string;
    eventKey: string;
    details: SignUpCardDetails;
  }): Promise<void>;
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
  /** Forgets a tombstone's crashed post once it is deleted or found absent. */
  abstract clearErasedPost(input: { cardKey: string }): Promise<void>;
  /** Forgets an unsent event once it went out. */
  abstract clearUnsent(input: { cardKey: string; eventKey: string }): Promise<void>;
  /** The card, or none. */
  abstract findCard(input: { cardKey: string }): Promise<SignUpCardRow[]>;
  /** Saves what the card lane folded and posted; false when the card is erased or gone. */
  abstract save(input: {
    cardKey: string;
    state: SignUpCardState;
    postedLineKeys: readonly string[];
    pendingLineKey: string | null;
    slackChannel: string | null;
    slackTs: string | null;
  }): Promise<boolean>;
  /** Cards a refusal showed or held since `since`: the flood count. */
  abstract countRefusalsShownSince(input: { since: Instant }): Promise<number>;
  /** Cards waiting for the flood digest, oldest first. */
  abstract findHeld(input: { limit: number }): Promise<SignUpCardRow[]>;
  /**
   * Erases the cards linked to an account or found by these inboxes into tombstones, and leaves one
   * for each inbox with no card, so a late producer cannot recreate it; answers how many.
   */
  abstract eraseForPerson(input: {
    userId: string | null;
    inboxes: readonly string[];
    newCardKeys: () => string;
    at: Instant;
  }): Promise<number>;
  /** Deletes every card created before `before`; answers how many went. */
  abstract deleteCreatedBefore(input: { before: Instant }): Promise<number>;
}
