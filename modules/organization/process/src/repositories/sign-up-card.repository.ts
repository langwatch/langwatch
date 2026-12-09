/**
 * One person's card in #new-signups (ADR-228): the state it is drawn from, the details each event
 * brought (the address and names no event carries), and its Slack message. Platform-wide, found
 * by its inbox; swept at 90 days. Erasure leaves a tombstone with no address until the sweep.
 */
import type { Instant } from "@langwatch/time";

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
  /** The live card an inbox already has; none for no card or a tombstone. Never creates one. */
  abstract findLiveCardKeys(input: { inbox: string }): Promise<string[]>;
  abstract keepDetails(input: {
    cardKey: string;
    eventKey: string;
    details: SignUpCardDetails;
  }): Promise<void>;
  /** The card, or none. */
  abstract findCard(input: { cardKey: string }): Promise<SignUpCardRow[]>;
  /** Saves what the card lane folded and posted; the lane is the only writer of these. */
  abstract save(input: {
    cardKey: string;
    state: SignUpCardState;
    postedLineKeys: readonly string[];
    pendingLineKey: string | null;
    slackChannel: string | null;
    slackTs: string | null;
  }): Promise<void>;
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
