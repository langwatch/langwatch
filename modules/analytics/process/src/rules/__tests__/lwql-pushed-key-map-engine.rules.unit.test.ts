import { describe, expect, it } from "vitest";

import { isKeyMapReplaced, keyMapEngineFor } from "../lwql-pushed-key-map-engine.rules.ts";

describe("keyMapEngineFor", () => {
  describe.each([
    { databaseEngine: "Replicated", expected: "ReplicatedMergeTree" },
    { databaseEngine: "Atomic", expected: "MergeTree" },
    { databaseEngine: "Ordinary", expected: "MergeTree" },
    { databaseEngine: undefined, expected: "MergeTree" },
  ])("given a $databaseEngine database", ({ databaseEngine, expected }) => {
    /** @scenario "A pushed key map on a Replicated database is replicated" */
    it(`gives the key map the ${expected} engine`, () => {
      expect(keyMapEngineFor({ databaseEngine })).toBe(expected);
    });
  });
});

describe("isKeyMapReplaced", () => {
  describe.each([
    { existingEngine: "PostgreSQL", databaseEngine: "Atomic", expected: true },
    { existingEngine: "PostgreSQL", databaseEngine: "Replicated", expected: true },
    { existingEngine: undefined, databaseEngine: "Atomic", expected: false },
  ])(
    "given a $existingEngine key map on a $databaseEngine database",
    ({ existingEngine, databaseEngine, expected }) => {
      /** @scenario "A server switched from postgres to pushed gets a local key map with its policies intact" */
      it(`${expected ? "replaces" : "keeps"} the existing key map`, () => {
        expect(isKeyMapReplaced({ existingEngine, databaseEngine })).toBe(expected);
      });
    },
  );

  describe.each([
    { existingEngine: "MergeTree", databaseEngine: "Replicated", expected: true },
    { existingEngine: "MergeTree", databaseEngine: "Atomic", expected: false },
    { existingEngine: "ReplicatedMergeTree", databaseEngine: "Replicated", expected: false },
    { existingEngine: "SharedMergeTree", databaseEngine: "Replicated", expected: false },
    { existingEngine: undefined, databaseEngine: "Replicated", expected: false },
  ])(
    "given a $existingEngine key map on a $databaseEngine database",
    ({ existingEngine, databaseEngine, expected }) => {
      /** @scenario "A plain MergeTree key map left on a Replicated database is replaced" */
      it(`${expected ? "replaces" : "keeps"} the existing key map`, () => {
        expect(isKeyMapReplaced({ existingEngine, databaseEngine })).toBe(expected);
      });
    },
  );
});
