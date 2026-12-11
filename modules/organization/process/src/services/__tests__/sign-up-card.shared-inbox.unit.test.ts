/**
 * @vitest-environment node
 *
 * Two accounts on one inbox share a card (ADR-228 v4 bot review): its buttons act on its verdict's
 * account, and erasing one leaves the card to the other with nothing of it, row, state or Slack.
 * @see specs/internal-notices/sign-up-cards.feature
 */
import { describe, expect, it } from "vitest";

import { MemorySignUpCardChannel } from "../../channels/memory/memory.sign-up-card.channel.ts";
import type { SignUpCardRecord } from "../sign-up-card.service.ts";
import { START, cardWorld, shown } from "./support/sign-up-card-service-world.ts";

const FIRST = { userId: "user_riley_first", email: "riley@mailbox.example" };
const SECOND = { userId: "user_riley_second", email: "riley+qa@mailbox.example" };

const screenedFor = ({
  account,
  key,
  held,
}: {
  account: { userId: string; email: string };
  key: string;
  held: boolean;
}): SignUpCardRecord => ({
  email: account.email,
  details: { userId: account.userId },
  event: {
    eventKey: key,
    kind: "screened",
    door: "email",
    decision: held ? "unsure" : "allow",
    decidedBy: "score",
    signalIds: held ? ["random_address"] : [],
    underReview: held,
  },
});

describe("SignUpCardService with two accounts on one inbox", () => {
  const world = cardWorld();

  /** Runs the card lane for every command sent since `before`, as the worker would. */
  async function runLanes(before: number): Promise<void> {
    for (const { tenantId: _, ...event } of world.sent.slice(before))
      await world.service.sync({ event });
  }

  /** The first account allowed, then the invited second linked to the same card. */
  async function firstAllowedSecondLinked(): Promise<void> {
    await world.happen(screenedFor({ account: FIRST, key: "screened:first", held: false }));
    world.now = START.add({ minutes: 1 });
    const before = world.sent.length;
    await world.service.recordAccount(SECOND);
    await runLanes(before);
    world.now = START.add({ minutes: 2 });
  }

  async function eraseSecond(): Promise<void> {
    const before = world.sent.length;
    await world.service.eraseForPerson({ userId: SECOND.userId, email: null });
    await runLanes(before);
  }

  /** Nothing of the second account in the card row, its state, the log or Slack. */
  function expectNothingOfSecond(): void {
    const live = [...world.cards.rows.values()].filter((row) => !row.erased);
    expect(live).toHaveLength(1);
    expect(live[0]!.userIds).toEqual([FIRST.userId]);
    expect(live[0]!.email).toBe(FIRST.email);
    for (const kept of [JSON.stringify(live[0]), JSON.stringify(world.channel.posted)]) {
      expect(kept).not.toContain(SECOND.userId);
      expect(kept).not.toContain(SECOND.email);
    }
    expect(JSON.stringify(world.sent)).not.toContain(SECOND.userId);
  }

  /** The card reads as the first account's own events made it: Allowed, with its Ops button. */
  function expectFirstAccountsCard(): void {
    const [card] = world.channel.posted;
    expect(world.channel.posted).toHaveLength(1);
    expect(shown(card!.message)).toContain("*Allowed*");
    expect(shown(card!.message)).toContain(`/ops/users?q=${FIRST.userId}"`);
    expect(shown(card!.message)).not.toContain("Accept");
    expect(card!.lines.map((line) => line.text)).toEqual([expect.stringContaining("Allowed")]);
    const [row] = [...world.cards.rows.values()].filter((one) => !one.erased);
    expect(row!.state?.verdict).toMatchObject({ word: "allowed", userId: FIRST.userId });
    expect(row!.state?.signals).toEqual([]);
  }

  /** @scenario "Two accounts on one inbox share a card, and erasing one leaves only the other" */
  it("draws the review buttons for the account the hold is about", async () => {
    await firstAllowedSecondLinked();
    await world.happen(screenedFor({ account: SECOND, key: "screened:second", held: true }));

    expect(world.channel.posted).toHaveLength(1);
    const card = shown(world.channel.posted[0]!.message);
    expect(card).toContain(`/ops/users?q=${SECOND.userId}&review=accept`);
    expect(card).toContain(`/ops/suspensions?suspend=${SECOND.userId}`);
    expect(card).not.toContain(FIRST.userId);
  });

  /** @scenario "Two accounts on one inbox share a card, and erasing one leaves only the other" */
  it("edits Slack from no snapshot a scrub overtook, and redraws from the scrubbed card", async () => {
    await firstAllowedSecondLinked();
    await world.happen(screenedFor({ account: SECOND, key: "screened:second", held: true }));
    const drawn = world.channel.posted[0]!.message;
    // The lane reads the card, then the second account is scrubbed off it before Slack is edited.
    const before = world.sent.length;
    world.cards.afterNextRead = () =>
      world.service.eraseForPerson({ userId: SECOND.userId, email: null });
    await expect(
      world.happen({
        email: FIRST.email,
        details: { userId: FIRST.userId, organizationId: "org_acme", organisationName: "ACME" },
        event: { eventKey: "joined:org_acme:first", kind: "joined" },
      }),
    ).rejects.toMatchObject({ code: "sign_up_card_scrubbed" });
    expect(world.channel.posted[0]!.message).toBe(drawn);

    await runLanes(before);
    await world.replayLast();
    expectNothingOfSecond();
  });

  /** @scenario "Two accounts on one inbox share a card, and erasing one leaves only the other" */
  it("keeps an erased account's bot replies to delete while only the webhook is set", async () => {
    await firstAllowedSecondLinked();
    await world.happen(screenedFor({ account: SECOND, key: "screened:second", held: true }));
    expect(world.channel.posted[0]!.lines).toHaveLength(2);
    const bot = world.service;
    world.service = world.build(MemorySignUpCardChannel.create({ edits: false }));
    await eraseSecond();
    const [row] = [...world.cards.rows.values()].filter((one) => !one.erased);
    expect(row!.scrubbedLineKeys).toHaveLength(1);
    expect(world.channel.posted[0]!.lines).toHaveLength(2);

    world.service = bot;
    await world.replayLast();
    expectNothingOfSecond();
    expect(world.channel.posted[0]!.lines).toHaveLength(1);
  });

  /** @scenario "Two accounts on one inbox share a card, and erasing one leaves only the other" */
  it("erasing the second account leaves the card live for the first, with nothing of the second", async () => {
    await firstAllowedSecondLinked();
    await world.happen(screenedFor({ account: SECOND, key: "screened:second", held: true }));
    expect(world.channel.posted[0]!.lines).toHaveLength(2);

    await eraseSecond();

    expectNothingOfSecond();
    // The second account's hold, its reason and its Held reply are gone, not left to the first.
    expectFirstAccountsCard();

    const afterErasure = world.sent.length;
    await world.happen(screenedFor({ account: SECOND, key: "screened:second:2", held: false }));
    expect(world.sent).toHaveLength(afterErasure);
    world.now = START.add({ minutes: 3 });
    await world.happen({
      email: FIRST.email,
      details: { userId: FIRST.userId, organisationName: "Riley Labs", organizationId: "org_r" },
      event: { eventKey: "organisation:org_r", kind: "organisation" },
    });
    expect(world.sent).toHaveLength(afterErasure + 1);
    expect(world.channel.posted[0]!.lines.map((line) => line.text)).toEqual([
      expect.stringContaining("Allowed"),
      expect.stringContaining("Company Riley Labs"),
    ]);
  });

  /** @scenario "Two accounts on one inbox share a card, and erasing one leaves only the other" */
  it("never folds the erased account's event that was queued before the erasure", async () => {
    await firstAllowedSecondLinked();
    const before = world.sent.length;
    await world.service.record(
      screenedFor({ account: SECOND, key: "screened:second", held: true }),
    );
    const queued = world.sent.slice(before);

    await eraseSecond();
    for (const { tenantId: _, ...event } of queued) await world.service.sync({ event });

    expectNothingOfSecond();
    expectFirstAccountsCard();
  });

  /** @scenario "Two accounts on one inbox share a card, and erasing one leaves only the other" */
  it("sends nothing for the erased account when the erasure lands between claim and details", async () => {
    await firstAllowedSecondLinked();
    const claim = world.cards.claimCard.bind(world.cards);
    world.cards.claimCard = async (input) => {
      world.cards.claimCard = claim;
      const keys = await claim(input);
      await eraseSecond();
      return keys;
    };
    const before = world.sent.length;

    await world.service.record(screenedFor({ account: SECOND, key: "screened:late", held: true }));

    // Only the erasure's own command; nothing for the late screening.
    expect(world.sent.slice(before).map(({ kind }) => kind)).toEqual(["scrubbed"]);
    expectNothingOfSecond();
    expectFirstAccountsCard();
  });

  /** @scenario "Two accounts on one inbox share a card, and erasing one leaves only the other" */
  it("never lets a lane that read the card before the erasure write the erased account back", async () => {
    // The second account's address opened the card, so its state names it, with no line.
    await world.service.recordAccount(SECOND);
    await runLanes(0);
    world.now = START.add({ minutes: 1 });
    const before = world.sent.length;
    await world.service.record(screenedFor({ account: FIRST, key: "screened:first", held: false }));
    world.cards.afterNextRead = () =>
      world.service.eraseForPerson({ userId: SECOND.userId, email: null });
    const [stale, ...rest] = world.sent.slice(before);
    const { tenantId: _, ...event } = stale!;
    // The stale run may fail and be retried by the queue; the retry reads the card afresh.
    await world.service.sync({ event }).catch(() => world.service.sync({ event }));
    await runLanes(before + 1 + rest.length);

    expectNothingOfSecond();
    expectFirstAccountsCard();
  });
  /** @scenario "Two accounts on one inbox share a card, and erasing one leaves only the other" */
  it("keeps the Slack cleanup of every card an erasure scrubbed when a send fails", async () => {
    const OTHER = { userId: "user_casey", email: "casey@mailbox.example" };
    await firstAllowedSecondLinked();
    await world.happen(screenedFor({ account: OTHER, key: "screened:casey", held: false }));
    await world.service.recordAccount({
      userId: SECOND.userId,
      email: "casey+riley@mailbox.example",
    });
    await runLanes(world.sent.length - 1);
    let failures = 1;
    world.service.connect({
      send: async (data) => {
        if (data.kind === "scrubbed" && failures-- > 0)
          throw Object.assign(new Error("queue down"), { code: "test_queue_down" });
        world.sent.push(data);
      },
    });

    await expect(
      world.service.eraseForPerson({ userId: SECOND.userId, email: null }),
    ).rejects.toMatchObject({ code: "test_queue_down" });

    const pending = await world.cards.findUnsent({ limit: 10 });
    expect(pending.map(({ data }) => data.kind)).toEqual(["scrubbed"]);
    expect(world.sent.filter(({ kind }) => kind === "scrubbed")).toHaveLength(1);
    expect(
      new Set([...pending.map(({ cardKey }) => cardKey), world.sent.at(-1)!.cardKey]).size,
    ).toBe(2);
  });
  /** @scenario "Two accounts on one inbox share a card, and erasing one leaves only the other" */
  it("shows the address that claimed the card, whichever event its lane folds first", async () => {
    const before = world.sent.length;
    await world.service.record(screenedFor({ account: FIRST, key: "screened:first", held: false }));
    await world.service.record(
      screenedFor({ account: SECOND, key: "screened:second", held: true }),
    );
    const [first, second] = world.sent.slice(before);

    for (const { tenantId: _, ...event } of [second!, first!]) await world.service.sync({ event });

    expect(shown(world.channel.posted[0]!.message)).toContain(FIRST.email);
    expect(shown(world.channel.posted[0]!.message)).not.toContain(SECOND.email);
  });
  /** @scenario "Two accounts on one inbox share a card, and erasing one leaves only the other" */
  it("refuses an event naming only the erased address, while the remaining address still lands", async () => {
    await firstAllowedSecondLinked();
    await world.happen(screenedFor({ account: SECOND, key: "screened:second", held: true }));
    await eraseSecond();
    const before = world.sent.length;

    // Auth's refusal of the erased address, delivered after the scrub: an address, no account.
    await world.happen({
      email: ` ${SECOND.email.toUpperCase()} `,
      event: { eventKey: "blocked:email:challenge_failed:1", kind: "refused", door: "email" },
    });
    await world.happen({
      email: FIRST.email.replace("riley@", "riley+lw@"),
      details: { aliasEmail: SECOND.email },
      event: { eventKey: "alias:late", kind: "alias", door: "email" },
    });

    expect(world.sent.slice(before)).toEqual([]);
    expectNothingOfSecond();
    await world.happen({
      email: FIRST.email,
      event: { eventKey: "refused:email:invite_only:1", kind: "refused", door: "email" },
    });
    expect(world.sent.slice(before)).toHaveLength(1);
  });
});
