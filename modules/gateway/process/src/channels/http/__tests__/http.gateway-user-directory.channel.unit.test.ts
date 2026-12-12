/**
 * Whether key creators' accounts still exist, asked of the user module this tier is bound to in
 * one lookup per read.
 * @see modules/gateway/specs/gateway-budget-service.feature
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi, UserFullProfile } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import { HttpGatewayUserDirectoryChannel } from "../http.gateway-user-directory.channel.ts";

const AT = new Date("2026-01-01T00:00:00.000Z");

function profileOf(id: string): UserFullProfile {
  return {
    id,
    name: id,
    email: null,
    emailVerified: false,
    image: null,
    pendingSsoSetup: false,
    createdAt: AT,
    updatedAt: AT,
    lastLoginAt: null,
    deactivatedAt: null,
    lastHomePath: null,
    tracesExplorerTourDismissedAt: null,
  };
}

function directoryOver(getProfiles: UserApi["getProfiles"]) {
  return HttpGatewayUserDirectoryChannel.create({
    users: createApiFixture<UserApi>({ getProfiles }),
  });
}

describe("HttpGatewayUserDirectoryChannel", () => {
  describe("given the user module finds some of the accounts", () => {
    /** @scenario "The ledger rows of a key with no owner whose creator's account is gone count as personal on a budget's detail" */
    it("answers the ones it finds as existing, the rest as gone, in one lookup", async () => {
      const asked: string[][] = [];
      const directory = directoryOver(async ({ userIds }) => {
        asked.push(userIds);
        return userIds.filter((id) => id !== "usr_erased").map(profileOf);
      });

      const existing = await directory.existingAccounts({
        userIds: ["usr_creator", "usr_erased"],
      });

      expect([...existing]).toEqual(["usr_creator"]);
      expect(asked).toEqual([["usr_creator", "usr_erased"]]);
    });
  });

  describe("given no account to ask about", () => {
    /** @scenario "The ledger rows of a key with no owner whose creator's account is gone count as personal on a budget's detail" */
    it("asks the user module nothing", async () => {
      const asked: string[][] = [];
      const directory = directoryOver(async ({ userIds }) => {
        asked.push(userIds);
        return [];
      });

      expect(await directory.existingAccounts({ userIds: [] })).toEqual(new Set());
      expect(asked).toEqual([]);
    });
  });

  describe("given the user module's read fails", () => {
    /** @scenario "The ledger rows of a key with no owner whose creator's account is gone count as personal on a budget's detail" */
    it("fails the lookup rather than answering that the accounts are gone", async () => {
      const outage = new Error("the user module did not answer");
      const directory = directoryOver(() => Promise.reject(outage));

      await expect(directory.existingAccounts({ userIds: ["usr_creator"] })).rejects.toBe(outage);
    });
  });
});
