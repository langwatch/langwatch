/**
 * The classifier reads violations off a handled error's `meta`, so it is handed whatever the
 * wire carried: it answers "access" only when every violation says what the caller lacks.
 * @see modules/analytics/specs/dashboard-widget-frame-states.feature
 */
import { describe, expect, it } from "vitest";

import {
  classifyLangWatchQLRunRefusal,
  findLangWatchQLMissingGates,
} from "../langwatch-ql-access-refusal.ts";
import { LangWatchQLNotPermittedError } from "../langwatch-ql-validation.errors.ts";

describe("findLangWatchQLMissingGates", () => {
  describe("given violations that each name the gates the caller lacks", () => {
    it("answers every gate once, sorted", () => {
      expect(
        findLangWatchQLMissingGates([
          { code: "GATED_COLUMN", missingGates: ["cost:view"] },
          { code: "APP_FUNCTION_GATED", missingGates: ["output", "cost:view"] },
        ]),
      ).toEqual(["cost:view", "output"]);
    });
  });

  describe("given one violation that names no gate", () => {
    /** @scenario "A refusal about the query's shape is not one of access" */
    it("answers no gate, so the refusal is not one of access", () => {
      expect(
        findLangWatchQLMissingGates([
          { code: "GATED_COLUMN", missingGates: ["cost:view"] },
          { code: "SETTINGS_CLAUSE" },
        ]),
      ).toEqual([]);
    });
  });

  describe("given something that is not a list of violations", () => {
    it.each([
      ["no violations", []],
      ["nothing", undefined],
      ["a violation that is not an object", ["GATED_COLUMN"]],
      ["an empty gate list", [{ missingGates: [] }]],
      ["gates that are not text", [{ missingGates: [1, null] }]],
      ["a gate list that is not a list", [{ missingGates: "cost:view" }]],
    ])("answers no gate for %s", (_case, violations) => {
      expect(findLangWatchQLMissingGates(violations)).toEqual([]);
    });
  });
});

describe("classifyLangWatchQLRunRefusal", () => {
  const protections = { catalogue: { permissions: [] } };
  const hidden = new LangWatchQLNotPermittedError([
    {
      code: "GATED_COLUMN",
      message: "hidden",
      clause: "filter",
      hint: "Select another column.",
      missingGates: ["output"],
    },
  ]);

  it("answers the gates of a refusal the privacy settings made", () => {
    expect(classifyLangWatchQLRunRefusal({ error: hidden, protections })).toEqual({
      kind: "withheld",
      gates: ["output"],
    });
  });

  it("answers unverified when the privacy policy could not be read", () => {
    expect(
      classifyLangWatchQLRunRefusal({
        error: hidden,
        protections: { ...protections, isContentPolicyUnreadable: true },
      }),
    ).toEqual({ kind: "unverified" });
  });

  it.each([
    [
      "a refusal about the query's shape",
      new LangWatchQLNotPermittedError([
        {
          code: "WILDCARD_NOT_ALLOWED",
          message: "a wildcard is not allowed",
          clause: "filter",
          hint: "Select another column.",
        },
      ]),
    ],
    ["a failure of ClickHouse", new Error("the connection closed")],
  ])("answers other for %s", (_case, error) => {
    expect(
      classifyLangWatchQLRunRefusal({
        error,
        protections: { ...protections, isContentPolicyUnreadable: true },
      }),
    ).toEqual({ kind: "other" });
  });
});
