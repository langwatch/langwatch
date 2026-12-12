/**
 * @vitest-environment node
 * Whom a reader names: the system names no person, so it owns no key or budget of its own and
 * sees others' only through the permission check the services ask first.
 * @see modules/gateway/specs/gateway-budget-service.feature
 */
import { describe, expect, it } from "vitest";

import { isReader, opensFor } from "../gateway-budget-visibility.rules.ts";

const MEMBERS_OWN = {
  scopeType: "PRINCIPAL",
  scopeId: "usr_owner",
  scopeKeyOwner: null,
} as const;

describe("isReader", () => {
  describe("given the system reader", () => {
    /** @scenario "The system reader sees every key and budget and is asked no permission" */
    it("names no person, whoever the user id is", () => {
      for (const userId of ["usr_owner", "", null, undefined]) {
        expect(isReader({ userId, reader: { kind: "system" } })).toBe(false);
      }
    });

    /** @scenario "The system reader sees every key and budget and is asked no permission" */
    it("opens no member's own budget by the rule alone", () => {
      expect(opensFor({ scope: MEMBERS_OWN, reader: { kind: "system" } })).toBe(false);
    });
  });

  describe("given a reader with no person behind it", () => {
    /** @scenario "A run with no person behind it reads only shared-key gateway spend" */
    it("names no one, for a project key and for an API key acting for no user", () => {
      expect(isReader({ userId: "usr_owner", reader: { kind: "projectKey" } })).toBe(false);
      const keyForNoOne = { kind: "apiKey", apiKeyId: "key_1", userId: null } as const;
      expect(isReader({ userId: "usr_owner", reader: keyForNoOne })).toBe(false);
      expect(isReader({ userId: null, reader: keyForNoOne })).toBe(false);
    });
  });

  describe("given a member", () => {
    /** @scenario "A budget scoped to one person or to a personal key opens only for that person and those allowed to see other members' personal keys" */
    it("names that member and no one else", () => {
      const reader = { kind: "member", userId: "usr_owner" } as const;

      expect(isReader({ userId: "usr_owner", reader })).toBe(true);
      expect(isReader({ userId: "usr_other", reader })).toBe(false);
      expect(isReader({ userId: null, reader })).toBe(false);
    });
  });
});
