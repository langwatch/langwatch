import type { AuthzAccessBinding } from "@langwatch/authz-contract";
import { describe, expect, it, vi } from "vitest";

import type { AuthzListingRepository } from "../../repositories/authz-listing.repository.ts";
import { AuthzOrganizationBindingsService } from "../authz-organization-bindings.service.ts";

const ORG = "org-1";

function binding(id: string): AuthzAccessBinding {
  return {
    id,
    organizationId: ORG,
    userId: "user-1",
    groupId: null,
    apiKeyId: null,
    role: "ADMIN",
    customRoleId: null,
    scopeType: "ORGANIZATION",
    scopeId: ORG,
    createdAt: new Date(0),
    user: null,
    group: null,
    apiKey: null,
    customRole: null,
  };
}

/** Each listing snapshots the stored rows when it begins and answers when the test says so. */
function heldListing(stored: AuthzAccessBinding[] = [binding("b-1")]) {
  const held: { answer: () => void; fail: (error: Error) => void }[] = [];
  const findOrganizationBindings = vi.fn<AuthzListingRepository["findOrganizationBindings"]>(() => {
    const snapshot = [...stored];
    return new Promise((resolve, reject) => {
      held.push({ answer: () => resolve(snapshot), fail: reject });
    });
  });
  const service = AuthzOrganizationBindingsService.create({
    listing: { findOrganizationBindings },
  });

  return {
    stored,
    findOrganizationBindings,
    ask: (organizationId = ORG) => service.listOrganizationBindings({ organizationId }),
    /** Answers the nth listing, once it has begun. */
    settle: async (index: number, error?: Error) => {
      await vi.waitFor(() => expect(held.length).toBeGreaterThan(index));
      if (error) held[index]!.fail(error);
      else held[index]!.answer();
    },
  };
}

describe("AuthzOrganizationBindingsService", () => {
  describe("given a listing of an organization's bindings is running", () => {
    /** @scenario "Callers who ask while a listing is running share the next one" */
    it("runs one more listing for every caller who asks meanwhile", async () => {
      const { ask, settle, findOrganizationBindings } = heldListing();
      const first = ask();
      const waiting = [ask(), ask(), ask()];
      expect(findOrganizationBindings).toHaveBeenCalledTimes(1);

      await settle(0);
      await first;
      await settle(1);
      const answers = await Promise.all(waiting);

      expect(answers.map((rows) => rows.map(({ id }) => id))).toEqual([["b-1"], ["b-1"], ["b-1"]]);
      expect(answers[0]).not.toBe(answers[1]);
      expect(findOrganizationBindings).toHaveBeenCalledTimes(2);
    });

    /** @scenario "A caller sees an access change made before it asked" */
    it("never answers from the listing that began before a revocation", async () => {
      const { ask, settle, stored } = heldListing();
      const before = ask();
      stored.pop();
      const after = ask();

      await settle(0);
      await expect(before).resolves.toHaveLength(1);
      await settle(1);
      await expect(after).resolves.toEqual([]);
    });

    /** @scenario "Organizations never share a listing" */
    it("starts another organization's listing at once", async () => {
      const { ask, settle, findOrganizationBindings } = heldListing();
      const mine = ask();
      const theirs = ask("org-2");

      expect(findOrganizationBindings.mock.calls).toEqual([
        [{ organizationId: ORG }],
        [{ organizationId: "org-2" }],
      ]);
      await settle(0);
      await settle(1);
      await Promise.all([mine, theirs]);
    });

    /** @scenario "A failed listing does not fail the callers waiting for the next one" */
    it("refuses only the caller whose own listing failed", async () => {
      const { ask, settle } = heldListing();
      const first = ask();
      const second = ask();
      const outcomes = Promise.allSettled([first, second]);

      await settle(0, new Error("connection lost"));
      await settle(1);

      expect((await outcomes).map(({ status }) => status)).toEqual(["rejected", "fulfilled"]);
    });
  });

  describe("given a listing has answered", () => {
    /** @scenario "Nothing is kept once a listing has answered" */
    it("lists again for the next caller", async () => {
      const { ask, settle, stored, findOrganizationBindings } = heldListing();
      const first = ask();
      await settle(0);
      await first;
      stored.push(binding("b-2"));

      const second = ask();
      await settle(1);

      await expect(second).resolves.toHaveLength(2);
      expect(findOrganizationBindings).toHaveBeenCalledTimes(2);
    });
  });
});
