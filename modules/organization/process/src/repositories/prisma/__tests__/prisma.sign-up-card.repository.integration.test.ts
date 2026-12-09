/**
 * @vitest-environment node
 * The sign-up card store contract (ADR-228), memory and Prisma alike, and the Postgres faults, in
 * one file so their cases never race each other's serializable writes; the sweep runs last.
 * @see specs/internal-notices/sign-up-cards.feature
 */
import { describe } from "vitest";

import { basicContract } from "./support/sign-up-card-basic-contract.ts";
import { faultsSuite } from "./support/sign-up-card-faults-suite.ts";
import { sharedInboxContract } from "./support/sign-up-card-shared-inbox-contract.ts";
import { cardsIn, contractStores } from "./support/sign-up-card-store-contract.ts";
import { sweepContract } from "./support/sign-up-card-sweep-contract.ts";

faultsSuite();

describe.each(contractStores())("SignUpCardRepository (%s)", (store, repository, namespace) => {
  const cards = cardsIn({ store, repository, namespace });

  describe("given one account per inbox", () => {
    basicContract({ repository, ...cards });
  });
  describe("given two accounts on one inbox", () => {
    sharedInboxContract({ repository, ...cards });
  });
  // Last: its sweep deletes every older row in the database.
  describe("when a person is erased and the sweep runs", () => {
    sweepContract({ repository, ...cards });
  });
});
