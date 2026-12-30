/** The cases every plus-address allowlist answers alike, in memory and on Postgres (ADR-221). */
import { nowInstant } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import type {
  PlusAddressDomainRepository,
  PlusAddressDomainRow,
} from "../plus-address-domain.repository.ts";

/** Overlapping writes run this many times, so an interleaving a store allows shows up. */
const RACES = 10;

export function describePlusAddressDomainRepositoryContract({
  create,
  domain,
}: {
  create: () => PlusAddressDomainRepository;
  /** A domain name no other case or run uses. */
  domain: () => string;
}): void {
  let nextId = 0;
  const rowOf = (name: string): PlusAddressDomainRow => ({
    id: `plusaddressdomain_contract_${Date.now()}_${(nextId += 1)}`,
    domain: name,
    reason: null,
    allowedById: "user_ops",
    via: "ops",
    staffAccessRequestId: null,
    createdAt: nowInstant(),
  });
  const listedAmong = async (repository: PlusAddressDomainRepository, names: string[]) =>
    (await repository.findAnyOf({ domains: names })).map((row) => row.domain).toSorted();

  describe("when an operator's batch is written whole", () => {
    it("writes every domain, and refuses a batch naming a listed one by name, writing none", async () => {
      const repository = create();
      const [a, b, c] = [domain(), domain(), domain()];

      await expect(repository.createAll({ rows: [rowOf(a), rowOf(b)] })).resolves.toEqual({
        created: true,
      });
      await expect(repository.createAll({ rows: [rowOf(c), rowOf(b)] })).resolves.toEqual({
        created: false,
        duplicate: b,
      });
      await expect(listedAmong(repository, [a, b, c])).resolves.toEqual([a, b].toSorted());
    });
  });

  describe("when an agent's batch skips what is already listed", () => {
    it("answers only the rows its own insert wrote", async () => {
      const repository = create();
      const [listed, fresh] = [domain(), domain()];
      await repository.createAll({ rows: [rowOf(listed)] });
      const ours = [rowOf(listed), rowOf(fresh)];

      const written = await repository.createUnlisted({ rows: ours });

      expect(written.map((row) => row.id)).toEqual([ours[1]?.id]);
      await expect(repository.createUnlisted({ rows: [rowOf(fresh)] })).resolves.toEqual([]);
    });

    it("answers a domain it wrote even when a removal takes it straight after", async () => {
      const repository = create();
      for (let race = 0; race < RACES; race += 1) {
        const name = domain();

        const [written] = await Promise.all([
          repository.createUnlisted({ rows: [rowOf(name)] }),
          repository.deleteListed({ domains: [name] }),
        ]);

        expect(written.map((row) => row.domain)).toEqual([name]);
      }
    });
  });

  describe("when an operator's batch is removed whole", () => {
    it("removes every domain, and refuses a batch naming an unlisted one by name, removing none", async () => {
      const repository = create();
      const [a, b, never] = [domain(), domain(), domain()];
      await repository.createAll({ rows: [rowOf(a), rowOf(b)] });

      await expect(repository.deleteAll({ domains: [a, never] })).resolves.toEqual({
        deleted: false,
        missing: never,
      });
      await expect(listedAmong(repository, [a, b])).resolves.toEqual([a, b].toSorted());
      await expect(repository.deleteAll({ domains: [a, b] })).resolves.toEqual({ deleted: true });
      await expect(listedAmong(repository, [a, b])).resolves.toEqual([]);
    });

    it("never lets two overlapping batches both succeed", async () => {
      const repository = create();
      for (let race = 0; race < RACES; race += 1) {
        const [x, shared, z] = [domain(), domain(), domain()];
        await repository.createAll({ rows: [rowOf(x), rowOf(shared), rowOf(z)] });

        const outcomes = await Promise.all([
          repository.deleteAll({ domains: [x, shared] }),
          repository.deleteAll({ domains: [shared, z] }),
        ]);

        expect(outcomes.filter((outcome) => outcome.deleted)).toHaveLength(1);
        expect(outcomes).toContainEqual({ deleted: false, missing: shared });
        const loser = outcomes[0]?.deleted ? z : x;
        await expect(listedAmong(repository, [x, shared, z])).resolves.toEqual([loser]);
      }
    });
  });

  describe("when an agent's removal skips what is already gone", () => {
    it("answers only the domains it removed", async () => {
      const repository = create();
      const [listed, never] = [domain(), domain()];
      await repository.createAll({ rows: [rowOf(listed)] });

      await expect(repository.deleteListed({ domains: [listed, never] })).resolves.toEqual([
        listed,
      ]);
      await expect(repository.deleteListed({ domains: [listed] })).resolves.toEqual([]);
    });

    it("answers a domain once between two removals running together", async () => {
      const repository = create();
      for (let race = 0; race < RACES; race += 1) {
        const name = domain();
        await repository.createAll({ rows: [rowOf(name)] });

        const answers = await Promise.all([
          repository.deleteListed({ domains: [name] }),
          repository.deleteListed({ domains: [name] }),
        ]);

        expect(answers.flat()).toEqual([name]);
      }
    });
  });

  describe("when the list is read", () => {
    it("finds exact names only, and lists newest first", async () => {
      const repository = create();
      const [older, newer] = [domain(), domain()];
      await repository.createAll({
        rows: [{ ...rowOf(older), createdAt: nowInstant().subtract({ seconds: 60 }) }],
      });
      await repository.createAll({ rows: [rowOf(newer)] });

      await expect(repository.findAnyOf({ domains: [`eu.${older}`] })).resolves.toEqual([]);
      const mine = (await repository.findAll())
        .map((row) => row.domain)
        .filter((name) => name === older || name === newer);
      expect(mine).toEqual([newer, older]);
    });
  });
}
