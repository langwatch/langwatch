/**
 * @vitest-environment node
 */
import { describe, expect, it } from "vitest";

import { authorOfCaller, readerOfCaller, viewerOfActor } from "../dashboard-viewer.rules.ts";

describe("viewerOfActor()", () => {
  describe("given the actor a personal key or an access token resolves to", () => {
    /** @scenario "AC196 Scope: a key that names a person reads and writes as that person over REST" */
    it("names that person as the viewer", () => {
      expect(viewerOfActor({ actor: { type: "user", id: "user-1" } })).toEqual({
        viewer: { userId: "user-1" },
      });
    });
  });

  describe("given a key that names no person", () => {
    /** @scenario "AC197 Scope: a key that names no person stands where a project credential does" */
    it.each([
      { key: "a legacy project key or a service key", actor: null },
      { key: "an unattended run's key", actor: { type: "system", name: "unattendedRun" } as const },
      { key: "a key acting as itself", actor: { type: "api_key", id: "key-1" } as const },
    ])("names no viewer for $key", ({ actor }) => {
      expect(viewerOfActor({ actor })).toEqual({});
    });
  });
});

describe("readerOfCaller() and authorOfCaller()", () => {
  const OWNERLESS_KEY = { apiKeyId: "key-1" };

  describe("given a key that names a person", () => {
    /** @scenario "AC196 Scope: a key that names a person reads and writes as that person over REST" */
    it("reads and authors as that person, never as the key", () => {
      const caller = { actor: { type: "user", id: "user-1" } as const, key: OWNERLESS_KEY };

      expect([readerOfCaller(caller), authorOfCaller(caller)]).toEqual([
        { viewer: { userId: "user-1" } },
        { createdById: "user-1" },
      ]);
    });
  });

  describe("given an API key that names nobody", () => {
    /** @scenario "A key that names nobody reaches only the boards it made, not another key's" */
    it("reads and authors as the key itself, by its id", () => {
      const caller = { actor: null, key: OWNERLESS_KEY };

      expect([readerOfCaller(caller), authorOfCaller(caller)]).toEqual([
        { apiKeyId: "key-1" },
        { createdByApiKeyId: "key-1" },
      ]);
    });
  });

  describe("given a legacy project key, with no person and no key id", () => {
    /** @scenario "AC197 Scope: a key that names no person stands where a project credential does" */
    it("names neither, so the board rules read it as a project credential", () => {
      const caller = { actor: null, key: { apiKeyId: null } };

      expect([readerOfCaller(caller), authorOfCaller(caller)]).toEqual([{}, {}]);
    });
  });
});
