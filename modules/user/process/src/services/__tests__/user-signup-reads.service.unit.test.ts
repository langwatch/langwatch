import type { UserAccountOnDomain, UserProfile } from "@langwatch/user-contract";
import { describe, expect, it, vi } from "vitest";

import { UserSignupReadsService } from "../user-signup-reads.service.ts";

function readsOver() {
  const repository = {
    findCreatedSince: vi.fn(async (): Promise<UserProfile[]> => []),
    findAccountsOnDomain: vi.fn(async (): Promise<UserAccountOnDomain[]> => []),
  };
  return { service: UserSignupReadsService.create({ repository }), repository };
}

describe("given an operator reading recent and same-company accounts", () => {
  it("clamps the limit of a created-since read to 1..500", async () => {
    const { service, repository } = readsOver();
    const since = 5;

    await service.findCreatedSince({ since, limit: 0 });
    await service.findCreatedSince({ since, limit: 9000 });

    expect(repository.findCreatedSince).toHaveBeenNthCalledWith(1, { since, limit: 1 });
    expect(repository.findCreatedSince).toHaveBeenNthCalledWith(2, { since, limit: 500 });
  });

  it("asks for both forms of an international domain, lower-cased, once", async () => {
    const { service, repository } = readsOver();

    await service.findAccountsOnDomain({ domain: " Bücher.Example ", limit: 10 });
    await service.findAccountsOnDomain({ domain: "ACME.example", limit: 1000 });

    expect(repository.findAccountsOnDomain).toHaveBeenNthCalledWith(1, {
      domains: ["xn--bcher-kva.example", "bücher.example"],
      limit: 10,
    });
    expect(repository.findAccountsOnDomain).toHaveBeenNthCalledWith(2, {
      domains: ["acme.example"],
      limit: 500,
    });
  });

  it("matches nobody for a domain that is empty, has a wildcard or an address", async () => {
    const { service, repository } = readsOver();

    for (const domain of ["", "  ", "%", "a_b.example", "x@acme.example"]) {
      await expect(service.findAccountsOnDomain({ domain, limit: 5 })).resolves.toEqual([]);
    }
    expect(repository.findAccountsOnDomain).not.toHaveBeenCalled();
  });
});
