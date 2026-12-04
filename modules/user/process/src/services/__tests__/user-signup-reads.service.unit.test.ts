import { InMemoryProcessStore } from "@langwatch/eventing";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { MemoryUserDatabase } from "../../repositories/memory/memory.user.database.ts";
import { MemoryUserRepository } from "../../repositories/memory/memory.user.repository.ts";
import { UserSignupReadsService } from "../user-signup-reads.service.ts";

const AT = Temporal.Instant.from("2026-11-02T10:00:00Z");

/** The reads over the memory twin, seeded with accounts made `hoursAgo` before AT. */
async function readsOver(accounts: { email: string; hoursAgo: number }[]) {
  const database = MemoryUserDatabase.create({
    processStore: InMemoryProcessStore.createForTesting(),
  });
  const repository = MemoryUserRepository.create({ database });
  const emails = new Map<string, string>();
  for (const [index, { email, hoursAgo }] of accounts.entries()) {
    const user = await repository.create({ name: `Person ${index}`, email });
    emails.set(user.id, email);
    const [row] = database.usersById([user.id]);
    if (row) database.writeUser({ ...row, createdAt: AT.subtract({ hours: hoursAgo }) });
  }
  const service = UserSignupReadsService.create({ repository });
  return {
    service,
    emailsOf: (rows: readonly { id: string }[]) => rows.map(({ id }) => emails.get(id)),
  };
}

describe("given an operator reading recent and same-company accounts", () => {
  it("answers the accounts created since, newest first, at most 500 and at least 1", async () => {
    const { service, emailsOf } = await readsOver([
      { email: "old@acme.example", hoursAgo: 72 },
      { email: "sam@acme.example", hoursAgo: 2 },
      { email: "tom@acme.example", hoursAgo: 1 },
    ]);
    const since = AT.subtract({ hours: 48 }).epochMilliseconds;

    expect(emailsOf(await service.findCreatedSince({ since, limit: 9000 }))).toEqual([
      "tom@acme.example",
      "sam@acme.example",
    ]);
    expect(emailsOf(await service.findCreatedSince({ since, limit: 0 }))).toEqual([
      "tom@acme.example",
    ]);
  });

  it("finds the accounts on a domain and its subdomains in either form, whatever its case", async () => {
    const { service, emailsOf } = await readsOver([
      { email: "anna@xn--bcher-kva.example", hoursAgo: 1 },
      { email: "ben@eu.bücher.example", hoursAgo: 1 },
      { email: "cleo@acme.example", hoursAgo: 1 },
    ]);

    const found = await service.findAccountsOnDomain({ domain: " Bücher.Example ", limit: 10 });

    expect(emailsOf(found).toSorted((a = "", b = "") => a.localeCompare(b))).toEqual([
      "anna@xn--bcher-kva.example",
      "ben@eu.bücher.example",
    ]);
  });

  it("asks a domain that does not decode as written, so its accounts are still found", async () => {
    const undecodable = "a\u200d.example";
    const { service, emailsOf } = await readsOver([{ email: `dan@${undecodable}`, hoursAgo: 1 }]);

    const found = await service.findAccountsOnDomain({ domain: undecodable, limit: 10 });

    expect(emailsOf(found)).toEqual([`dan@${undecodable}`]);
  });

  it("matches nobody for a domain that is empty, has a wildcard or an address", async () => {
    const { service } = await readsOver([{ email: "x@acme.example", hoursAgo: 1 }]);

    for (const domain of ["", "  ", "%", "a_b.example", "x@acme.example"]) {
      await expect(service.findAccountsOnDomain({ domain, limit: 5 })).resolves.toEqual([]);
    }
  });
});
