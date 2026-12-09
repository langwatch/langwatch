/**
 * The basic store contract (ADR-228): claim, details merged per event key, the state read
 * back, the flood reads and unsent events. Run per store by the repository integration test.
 */
import { nanoid } from "nanoid";
import { expect, it } from "vitest";

import type { SignUpCardState } from "../../../../rules/sign-up-card-state.rules.ts";
import type { SignUpCardRepository } from "../../../sign-up-card.repository.ts";
import {
  type ContractCards,
  scrubbedEventOf,
  START,
  stateFor,
} from "./sign-up-card-store-contract.ts";

export function basicContract({
  repository,
  scope,
  keyOf,
  card,
}: { repository: SignUpCardRepository } & ContractCards): void {
  it("keeps one card per inbox and each event's details once, merging a second event's", async () => {
    const { cardKey, email } = await card({ name: "a" });
    await expect(
      repository.claimCard({
        inbox: email,
        userId: null,
        email: "a+2@acme.example",
        newCardKey: keyOf("a2"),
        at: START.add({ minutes: 9 }),
      }),
    ).resolves.toEqual([cardKey]);
    await repository.keepDetails({
      cardKey,
      eventKey: "refused:1",
      details: { email: "other@acme.example" },
    });
    await repository.keepDetails({
      cardKey,
      eventKey: "company:acme",
      details: { email, companyName: "ACME" },
    });

    const [found] = await repository.findCard({ cardKey });
    expect(found?.email).toBe(email);
    expect(found?.details).toEqual({
      "refused:1": { email },
      "company:acme": { email, companyName: "ACME" },
    });
    expect(found?.createdAt.epochMilliseconds).toBe(START.epochMilliseconds);
    expect(await repository.findCard({ cardKey: keyOf("missing") })).toEqual([]);
  });

  it("adds the fields a second keep under one key brings, links its account, and refuses an erased card", async () => {
    const { cardKey, email } = await card({ name: "m", minutes: 700 });
    const userId = `user_merge_${scope}`;
    await expect(
      repository.keepDetails({
        cardKey,
        eventKey: "screened:s",
        details: { email, door: "email" },
      }),
    ).resolves.toBe(true);
    await expect(
      repository.keepDetails({
        cardKey,
        eventKey: "screened:s",
        details: { email, userId, screeningId: "s" },
      }),
    ).resolves.toBe(true);
    const [merged] = await repository.findCard({ cardKey });
    expect(merged?.details["screened:s"]).toEqual({
      email,
      door: "email",
      userId,
      screeningId: "s",
    });
    expect(merged?.userIds).toContain(userId);

    await repository.eraseForPerson({
      userId: null,
      inboxes: [email],
      emails: [],
      newCardKeys: () => keyOf(`t${nanoid(4).toLowerCase()}`),
      scrubbedEventOf,
      at: START.add({ minutes: 701 }),
    });
    await expect(
      repository.keepDetails({ cardKey, eventKey: "late:1", details: { email } }),
    ).resolves.toBe(false);
  });

  it("stores the folded state, the posted lines and the Slack message, and reads them back", async () => {
    const state = stateFor({
      email: "",
      verdict: "allowed",
      announcement: "card",
      userId: "user_b",
    });
    const { cardKey, email } = await card({ name: "b", state });

    const [found] = await repository.findCard({ cardKey });
    expect(found).toMatchObject({
      state: { ...state, email },
      postedLineKeys: ["refused:1"],
      pendingLineKey: null,
      slackChannel: "C0SIGNUPS",
      slackTs: "1796750100.000100",
    });
  });

  /** @scenario "Past 10 refusals in 15 minutes the rest wait for one digest" */
  it("counts shown refusals from an instant and lists the held ones oldest first", async () => {
    // Far ahead, where no other suite shows a card: the count is these cards' alone.
    const ahead = 300 * 365 * 24 * 60;
    const since = START.add({ minutes: ahead + 100 });
    const refused = (announcement: SignUpCardState["announcement"]) =>
      stateFor({ email: "", verdict: "refused", announcement });
    await card({ name: "c", minutes: ahead + 99, state: refused("card") });
    await card({ name: "d", minutes: ahead + 101, state: refused("card") });
    const held = await card({ name: "e", minutes: ahead + 102, state: refused("held") });
    await card({
      name: "f",
      minutes: ahead + 103,
      state: stateFor({ email: "", verdict: "allowed", announcement: "card" }),
    });
    await card({ name: "g", minutes: ahead + 104 });

    const counted = await repository.countRefusalsShownSince({ since });
    // The refusal before the window, the allowed card and the unfolded one are not counted.
    expect(counted).toBe(2);
    const mine = (await repository.findHeld({ limit: 1_000 })).filter((row) =>
      row.email.includes(scope),
    );
    expect(mine.map((row) => row.cardKey)).toEqual([held.cardKey]);
    // A held card staff accepted since is no refusal, and never takes a slot from one.
    await card({
      name: "e0",
      minutes: -1_000_000,
      state: stateFor({ email: "", verdict: "allowed", announcement: "held" }),
    });
    expect((await repository.findHeld({ limit: 1 })).map((row) => row.cardKey)).not.toContain(
      keyOf("e0"),
    );
  });

  /** @scenario "Erasing an account finds its refusal card even when screening was off" */
  it("refuses a card for an account erased before it had any, and links the account on claim", async () => {
    const userId = `user_marker_${scope}`;
    await repository.eraseForPerson({
      userId,
      inboxes: [],
      emails: [],
      newCardKeys: () => keyOf(`w${nanoid(4).toLowerCase()}`),
      scrubbedEventOf,
      at: START.add({ minutes: 850 }),
    });
    const inbox = `marker-${scope}@acme.example`;
    await expect(
      repository.claimCard({ inbox, userId, email: inbox, newCardKey: keyOf("x"), at: START }),
    ).resolves.toEqual([]);

    const other = `linked-${scope}@acme.example`;
    const [cardKey] = await repository.claimCard({
      inbox: other,
      userId: `user_linked_${scope}`,
      email: other,
      newCardKey: keyOf("y"),
      at: START,
    });
    expect((await repository.findCard({ cardKey: cardKey! }))[0]?.userIds).toEqual([
      `user_linked_${scope}`,
    ]);
  });

  /** @scenario "Slack down never touches the sign-up, and the card is posted once it is back" */
  it("keeps an unsent event until it is cleared, and never one of an erased card", async () => {
    const { cardKey, email } = await card({ name: "u", minutes: 800 });
    const data = {
      // The event's own card key is opaque to the store: any hex key.
      cardKey: "c".repeat(64),
      eventKey: "b".repeat(64),
      kind: "refused" as const,
      door: "email" as const,
      refusal: "disposable_email" as const,
      occurredAt: START.epochMilliseconds,
    };
    await repository.keepUnsent({ cardKey, eventKey: data.eventKey, data });
    const mine = async () =>
      (await repository.findUnsent({ limit: 1_000 })).filter((one) => one.cardKey === cardKey);
    expect(await mine()).toEqual([{ cardKey, eventKey: data.eventKey, data }]);
    await repository.clearUnsent({ cardKey, eventKey: data.eventKey });
    expect(await mine()).toEqual([]);

    await repository.keepUnsent({ cardKey, eventKey: data.eventKey, data });
    await repository.eraseForPerson({
      userId: null,
      inboxes: [email],
      emails: [],
      newCardKeys: () => keyOf(`v${nanoid(4).toLowerCase()}`),
      scrubbedEventOf,
      at: START.add({ minutes: 801 }),
    });
    expect(await mine()).toEqual([]);
  });
}
