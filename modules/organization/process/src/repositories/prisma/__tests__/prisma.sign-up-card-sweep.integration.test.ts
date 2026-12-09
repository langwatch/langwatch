/**
 * @vitest-environment node
 * Erasure and the sweep in the sign-up card store (ADR-228), memory and Prisma alike: tombstones
 * that refuse a new card, and the 90-day sweep, isolated from the basic contract.
 * @see specs/internal-notices/sign-up-cards.feature
 */
import { nanoid } from "nanoid";
import { describe, expect, it } from "vitest";

import {
  cardsIn,
  contractStores,
  scrubbedEventOf,
  START,
  stateFor,
} from "./support/sign-up-card-store-contract.ts";

describe.each(contractStores())(
  "SignUpCardRepository erasure and sweep (%s)",
  (store, repository, namespace) => {
    const { scope, keyOf, card } = cardsIn({ store, repository, namespace });

    /** @scenario "Erasing a person deletes their card, and cards are swept with the attempts" */
    it("turns an erased person's cards into tombstones that refuse a new card, and sweeps them", async () => {
      const userId = `user_${scope}`;
      const linked = await card({
        name: "h",
        minutes: 500,
        state: stateFor({ email: "", verdict: "allowed", announcement: "card", userId }),
        userId,
      });
      const byAddress = await card({ name: "i", minutes: 500 });
      const unseen = `k-${scope}@acme.example`;
      const at = START.add({ minutes: 600 });

      await expect(
        repository.eraseForPerson({
          userId,
          inboxes: [byAddress.email, unseen],
          emails: [],
          newCardKeys: () => keyOf(`t${nanoid(4).toLowerCase()}`),
          scrubbedEventOf,
          at,
        }),
      ).resolves.toEqual({ erased: 2, scrubbedCardKeys: [] });
      for (const { cardKey } of [linked, byAddress]) {
        const [row] = await repository.findCard({ cardKey });
        expect(row).toMatchObject({
          erased: true,
          email: "",
          details: {},
          state: null,
          slackTs: null,
        });
        expect(row?.createdAt.epochMilliseconds).toBe(at.epochMilliseconds);
      }
      const claim = (inbox: string, claimant: string | null) =>
        repository.claimCard({
          inbox,
          userId: claimant,
          email: inbox,
          newCardKey: keyOf(`n${nanoid(4).toLowerCase()}`),
          at,
        });
      await expect(claim(linked.email, null)).resolves.toEqual([]);
      await repository.keepDetails({
        cardKey: linked.cardKey,
        eventKey: "late",
        details: { email: linked.email },
      });
      expect((await repository.findCard({ cardKey: linked.cardKey }))[0]?.details).toEqual({});
      await expect(claim(unseen, null)).resolves.toEqual([]);
      await expect(claim(`fresh-${scope}@acme.example`, userId)).resolves.toEqual([]);
      await repository.save({
        cardKey: linked.cardKey,
        state: stateFor({ email: linked.email, verdict: "allowed", announcement: "card" }),
        postedLineKeys: [],
        pendingLineKey: null,
        slackChannel: null,
        slackTs: null,
        scrubs: 0,
      });
      expect((await repository.findCard({ cardKey: linked.cardKey }))[0]?.state).toBeNull();

      const old = await card({ name: "j", minutes: -10 });
      await expect(
        repository.deleteCreatedBefore({ before: START.subtract({ minutes: 5 }) }),
      ).resolves.toBeGreaterThanOrEqual(1);
      expect(await repository.findCard({ cardKey: old.cardKey })).toEqual([]);
      await repository.deleteCreatedBefore({ before: at.add({ minutes: 1 }) });
      expect(await repository.findCard({ cardKey: linked.cardKey })).toEqual([]);
    });
  },
);
