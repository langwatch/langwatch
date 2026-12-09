/**
 * Two accounts on one inbox (ADR-228 v4): both linked, erasing one scrubs and re-indexes the
 * card, the only one tombstones it. Run per store by the repository integration test.
 */
import { nanoid } from "nanoid";
import { expect, it } from "vitest";

import type { SignUpCardRepository } from "../../../sign-up-card.repository.ts";
import {
  type ContractCards,
  scrubbedEventOf,
  START,
  stateFor,
} from "./sign-up-card-store-contract.ts";

export function sharedInboxContract({
  repository,
  scope,
  keyOf,
}: { repository: SignUpCardRepository } & ContractCards): void {
  /** @scenario "Two accounts on one inbox share a card, and erasing one leaves only the other" */
  it("links every account on one inbox; erasing one scrubs it and keeps the card, the only one tombstones it", async () => {
    const first = `user_first_${scope}`;
    const second = `user_second_${scope}`;
    const inbox = `two-${scope}@acme.example`;
    const secondEmail = `two-qa-${scope}@acme.example`;
    const claim = (userId: string, email: string) =>
      repository.claimCard({ inbox, userId, email, newCardKey: keyOf("two"), at: START });
    const [cardKey] = await claim(first, inbox);
    await repository.keepDetails({
      cardKey: cardKey!,
      eventKey: "e1",
      details: { email: inbox, userId: first },
    });
    await expect(claim(second, secondEmail)).resolves.toEqual([cardKey]);
    await repository.keepDetails({
      cardKey: cardKey!,
      eventKey: "e2",
      details: { email: secondEmail, userId: second, companyName: "Second Co" },
    });
    const base = stateFor({ email: inbox, verdict: "allowed", announcement: "card" });
    const allowedMove = { key: "e1", word: "allowed", at: 1, rank: 1, userId: first } as const;
    const heldMove = { key: "e2", word: "held", at: 2, rank: 1, userId: second } as const;
    await repository.save({
      cardKey: cardKey!,
      state: {
        ...base,
        verdict: { ...heldMove },
        decidedBy: { kind: "rule", words: "Random-looking address" },
        decidedAt: { at: 2, rank: 1, key: "e2" },
        signals: ["random_address"],
        moves: [
          { ...allowedMove, decidedBy: { kind: "rule", words: "No warning signs" }, signals: [] },
          {
            ...heldMove,
            decidedBy: { kind: "rule", words: "Random-looking address" },
            signals: ["random_address"],
          },
        ],
        company: { name: "Second Co", seriesCount: 0, at: 1, counts: {} },
        userId: first,
        lines: [
          { key: "e1", at: 1, words: "Allowed" },
          { key: "e2", at: 2, words: "Held" },
        ],
        appliedKeys: ["e1"],
      },
      postedLineKeys: ["e1", "e2"],
      pendingLineKey: null,
      slackChannel: "C0SIGNUPS",
      slackTs: "1796750100.000200",
      scrubs: 0,
    });
    expect((await repository.findCard({ cardKey: cardKey! }))[0]?.userIds).toEqual([first, second]);

    await expect(
      repository.eraseForPerson({
        userId: second,
        inboxes: [],
        emails: [],
        newCardKeys: () => keyOf(`s${nanoid(4).toLowerCase()}`),
        scrubbedEventOf,
        at: START.add({ minutes: 900 }),
      }),
    ).resolves.toEqual({ erased: 0, scrubbedCardKeys: [cardKey] });
    // The scrub's Slack cleanup is kept unsent in its own transaction, until a send clears it.
    const cleanup = scrubbedEventOf();
    const pending = async () =>
      (await repository.findUnsent({ limit: 1_000 })).filter((one) => one.cardKey === cardKey);
    expect(await pending()).toEqual([{ cardKey, eventKey: cleanup.eventKey, data: cleanup }]);
    await repository.clearUnsent({ cardKey: cardKey!, eventKey: cleanup.eventKey });
    expect(await pending()).toEqual([]);
    const [scrubbed] = await repository.findCard({ cardKey: cardKey! });
    expect(scrubbed).toMatchObject({
      erased: false,
      email: inbox,
      userIds: [first],
      details: { e1: { email: inbox, userId: first } },
      postedLineKeys: ["e1", "e2"],
      scrubbedLineKeys: ["e2"],
      scrubs: 1,
    });
    // The verdict and who decided are the first account's own again; the erased one's are inert.
    expect(scrubbed?.state).toMatchObject({
      verdict: { word: "allowed", key: "e1", userId: first },
      decidedBy: { kind: "rule", words: "No warning signs" },
      decidedAt: { key: "e1" },
      signals: [],
      lines: [{ key: "e1", at: 1, words: "Allowed" }],
    });
    expect(scrubbed?.state?.appliedKeys).toContain("e2");
    expect(JSON.stringify(scrubbed)).not.toContain(second);
    expect(JSON.stringify(scrubbed)).not.toContain(secondEmail);
    expect(JSON.stringify(scrubbed)).not.toContain("Second Co");
    expect(JSON.stringify(scrubbed)).not.toContain("Random-looking");
    // A lane that read the card before the scrub cannot write the old state back.
    await expect(
      repository.save({
        cardKey: cardKey!,
        state: base,
        postedLineKeys: ["e1", "e2"],
        pendingLineKey: null,
        slackChannel: "C0SIGNUPS",
        slackTs: "1796750100.000200",
        scrubs: 0,
      }),
    ).rejects.toMatchObject({ code: "sign_up_card_scrubbed" });
    // A request that claimed before the erasure cannot bring the account back with its details.
    await repository.keepDetails({
      cardKey: cardKey!,
      eventKey: "e3",
      details: { email: secondEmail, userId: second },
    });
    expect((await repository.findCard({ cardKey: cardKey! }))[0]).toMatchObject({
      userIds: [first],
      details: { e1: { email: inbox, userId: first } },
    });
    expect(JSON.stringify(await repository.findCard({ cardKey: cardKey! }))).not.toContain(second);
    await expect(
      repository.claimCard({
        inbox: `other-${scope}@acme.example`,
        userId: second,
        email: `other-${scope}@acme.example`,
        newCardKey: keyOf("other"),
        at: START,
      }),
    ).resolves.toEqual([]);
    // An event naming only the erased address is refused; the remaining address still lands.
    await expect(
      repository.claimCard({
        inbox,
        userId: null,
        email: ` ${secondEmail.toUpperCase()} `,
        newCardKey: keyOf("addr"),
        at: START,
      }),
    ).resolves.toEqual([]);
    await expect(
      repository.keepDetails({
        cardKey: cardKey!,
        eventKey: "e4",
        details: { email: `two+lw-${scope}@acme.example`, aliasEmail: secondEmail },
      }),
    ).resolves.toBe(false);
    await expect(
      repository.keepDetails({ cardKey: cardKey!, eventKey: "e5", details: { email: inbox } }),
    ).resolves.toBe(true);
    await expect(claim(first, inbox)).resolves.toEqual([cardKey]);
    await repository.clearScrubbed({ cardKey: cardKey!, lineKeys: ["e2"] });
    expect((await repository.findCard({ cardKey: cardKey! }))[0]).toMatchObject({
      postedLineKeys: ["e1"],
      scrubbedLineKeys: [],
    });

    await expect(
      repository.eraseForPerson({
        userId: first,
        inboxes: [],
        emails: [],
        newCardKeys: () => keyOf(`s${nanoid(4).toLowerCase()}`),
        scrubbedEventOf,
        at: START.add({ minutes: 901 }),
      }),
    ).resolves.toEqual({ erased: 1, scrubbedCardKeys: [] });
    expect((await repository.findCard({ cardKey: cardKey! }))[0]).toMatchObject({
      erased: true,
      email: "",
      details: {},
      state: null,
      userIds: [first],
    });
  });

  /** @scenario "Two accounts on one inbox share a card, and erasing one leaves only the other" */
  it("keeps the card for an account that only claimed it when the other account is erased", async () => {
    const owner = `user_keep1_${scope}`;
    const claimer = `user_keep2_${scope}`;
    const inbox = `keep-${scope}@acme.example`;
    const claimerEmail = `keep-qa-${scope}@acme.example`;
    const claim = ({ userId, email }: { userId: string; email: string }) =>
      repository.claimCard({ inbox, userId, email, newCardKey: keyOf("keep"), at: START });
    const [cardKey] = await claim({ userId: owner, email: inbox });
    await repository.keepDetails({
      cardKey: cardKey!,
      eventKey: "k1",
      details: { email: inbox, userId: owner },
    });
    // The claimer's own details have not landed yet when the owner is erased.
    await claim({ userId: claimer, email: claimerEmail });
    await expect(
      repository.eraseForPerson({
        userId: owner,
        inboxes: [],
        emails: [inbox],
        newCardKeys: () => keyOf(`k${nanoid(4).toLowerCase()}`),
        scrubbedEventOf,
        at: START.add({ minutes: 940 }),
      }),
    ).resolves.toEqual({ erased: 0, scrubbedCardKeys: [cardKey] });
    const [kept] = await repository.findCard({ cardKey: cardKey! });
    expect(kept).toMatchObject({ erased: false, email: claimerEmail, userIds: [claimer] });
    expect(JSON.stringify(kept)).not.toContain(owner);
    await expect(claim({ userId: claimer, email: claimerEmail })).resolves.toEqual([cardKey]);
  });

  /** @scenario "Two accounts on one inbox share a card, and erasing one leaves only the other" */
  it("refuses only the erased account when a shared card is tombstoned whole", async () => {
    const first = `user_whole1_${scope}`;
    const second = `user_whole2_${scope}`;
    const inbox = `whole-${scope}@acme.example`;
    const claim = ({ userId, on }: { userId: string; on: string }) =>
      repository.claimCard({
        inbox: on,
        userId,
        email: on,
        newCardKey: keyOf(`w${nanoid(4).toLowerCase()}`),
        at: START,
      });
    const [cardKey] = await claim({ userId: first, on: inbox });
    await claim({ userId: second, on: inbox });
    // Erased by address only: no account to scrub, so the card is tombstoned whole.
    await repository.eraseForPerson({
      userId: null,
      inboxes: [inbox],
      emails: [inbox],
      newCardKeys: () => keyOf(`w${nanoid(4).toLowerCase()}`),
      scrubbedEventOf,
      at: START.add({ minutes: 950 }),
    });
    expect((await repository.findCard({ cardKey: cardKey! }))[0]).toMatchObject({
      erased: true,
      userIds: [],
    });
    const fresh = `whole-fresh-${scope}@acme.example`;
    await expect(claim({ userId: first, on: fresh })).resolves.toHaveLength(1);

    // Erasing an account whose card keeps no other address tombstones it, refusing that one only.
    const lone = `whole-lone-${scope}@acme.example`;
    const [loneKey] = await claim({ userId: first, on: lone });
    await claim({ userId: second, on: lone });
    await repository.keepDetails({
      cardKey: loneKey!,
      eventKey: "w1",
      details: { email: lone, userId: second },
    });
    await repository.eraseForPerson({
      userId: second,
      inboxes: [],
      emails: [lone],
      newCardKeys: () => keyOf(`w${nanoid(4).toLowerCase()}`),
      scrubbedEventOf,
      at: START.add({ minutes: 951 }),
    });
    expect((await repository.findCard({ cardKey: loneKey! }))[0]).toMatchObject({
      erased: true,
      userIds: [second],
    });
    await expect(
      claim({ userId: first, on: `whole-other-${scope}@acme.example` }),
    ).resolves.toHaveLength(1);
  });

  /** @scenario "Past 10 refusals in 15 minutes the rest wait for one digest" */
  it("counts the card by the remaining account's verdict once the erased one's refusal is gone", async () => {
    // Further ahead than the basic contract's flood window: the count is this card's alone.
    const shownAt = START.add({ hours: 24 * 365 * 400 });
    const first = `user_index1_${scope}`;
    const second = `user_index2_${scope}`;
    const inbox = `index-${scope}@acme.example`;
    const secondEmail = `index-qa-${scope}@acme.example`;
    // Each account claims with its own address, as a request does.
    const claim = (userId: string, email: string) =>
      repository.claimCard({ inbox, userId, email, newCardKey: keyOf("index"), at: START });
    const [cardKey] = await claim(first, inbox);
    await claim(second, secondEmail);
    await repository.keepDetails({
      cardKey: cardKey!,
      eventKey: "i1",
      details: { email: inbox, userId: first },
    });
    await repository.keepDetails({
      cardKey: cardKey!,
      eventKey: "i2",
      details: { email: secondEmail, userId: second },
    });
    const allowed = { key: "i1", word: "allowed", at: 1, rank: 1, userId: first } as const;
    const refused = { key: "i2", word: "refused", at: 2, rank: 1, userId: second } as const;
    await repository.save({
      cardKey: cardKey!,
      state: {
        ...stateFor({ email: inbox, verdict: "refused", announcement: "card" }),
        verdict: refused,
        moves: [allowed, refused],
        appliedKeys: ["i1", "i2"],
        announcedAt: shownAt.epochMilliseconds,
      },
      postedLineKeys: [],
      pendingLineKey: null,
      slackChannel: "C0SIGNUPS",
      slackTs: "1796750100.000300",
      scrubs: 0,
    });
    expect(await repository.countRefusalsShownSince({ since: shownAt })).toBe(1);

    await repository.eraseForPerson({
      userId: second,
      inboxes: [],
      emails: [],
      newCardKeys: () => keyOf(`i${nanoid(4).toLowerCase()}`),
      scrubbedEventOf,
      at: START.add({ minutes: 960 }),
    });

    expect((await repository.findCard({ cardKey: cardKey! }))[0]?.state?.verdict).toMatchObject({
      word: "allowed",
    });
    expect(await repository.countRefusalsShownSince({ since: shownAt })).toBe(0);
  });
}
