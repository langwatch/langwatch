/**
 * One person's card in #new-signups (ADR-228): the state it is drawn from, the details each event
 * brought (the address and names no event carries), and its Slack message. Platform-wide, keyed
 * by its inbox; swept at 90 days and deleted when the account is erased.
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
  createdAt: Instant;
}>;

export abstract class SignUpCardRepository {
  /** The inbox's card key: made from `newCardKey` with the row if missing, else the kept one. */
  abstract claimCard(input: {
    inbox: string;
    email: string;
    newCardKey: string;
    at: Instant;
  }): Promise<string>;
  /** Keeps one event's details before its command is sent; a key kept already stays as it was. */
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
  /** Deletes the cards linked to an account or found by this inbox; answers how many went. */
  abstract deleteForPerson(input: { userId: string | null; inbox: string | null }): Promise<number>;
  /** Deletes every card created before `before`; answers how many went. */
  abstract deleteCreatedBefore(input: { before: Instant }): Promise<number>;
}
