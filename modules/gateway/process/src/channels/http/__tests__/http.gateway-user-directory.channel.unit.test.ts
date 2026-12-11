/**
 * Whether a key creator's account still exists, asked of the user module this tier is bound to.
 * @see modules/gateway/specs/gateway-budget-service.feature
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi, UserProfile } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import { HttpGatewayUserDirectoryChannel } from "../http.gateway-user-directory.channel.ts";

const AT = new Date("2026-01-01T00:00:00.000Z");

function profileOf(id: string): UserProfile {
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
  };
}

function directoryOver(findById: UserApi["findById"]) {
  return HttpGatewayUserDirectoryChannel.create({
    users: createApiFixture<UserApi>({ findById }),
  });
}

describe("HttpGatewayUserDirectoryChannel", () => {
  describe("given the user module finds the account", () => {
    /** @scenario "The ledger rows of a key with no owner whose creator's account is gone count as personal on a budget's detail" */
    it("answers that it exists", async () => {
      const directory = directoryOver(async ({ id }) => profileOf(id));

      await expect(directory.accountExists({ userId: "usr_creator" })).resolves.toBe(true);
    });
  });

  describe("given the user module answers null for the account", () => {
    /** @scenario "The ledger rows of a key with no owner whose creator's account is gone count as personal on a budget's detail" */
    it("answers that it is gone", async () => {
      const asked: string[] = [];
      const directory = directoryOver(async ({ id }) => {
        asked.push(id);
        return null;
      });

      await expect(directory.accountExists({ userId: "usr_erased" })).resolves.toBe(false);
      expect(asked).toEqual(["usr_erased"]);
    });
  });

  describe("given the user module's read fails", () => {
    /** @scenario "The ledger rows of a key with no owner whose creator's account is gone count as personal on a budget's detail" */
    it("fails the lookup rather than answering that the account is gone", async () => {
      const outage = new Error("the user module did not answer");
      const directory = directoryOver(() => Promise.reject(outage));

      await expect(directory.accountExists({ userId: "usr_creator" })).rejects.toBe(outage);
    });
  });
});
