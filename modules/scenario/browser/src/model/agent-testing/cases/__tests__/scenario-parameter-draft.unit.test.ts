/**
 * The scenario editor's parameter rows.
 * @see specs/features/agent-testing/cases-table.feature
 */

import type { ConnectorFixtureType } from "@langwatch/agent-contract";
import type { ScenarioParameterDefinition } from "@langwatch/scenario-contract";
import { describe, expect, it } from "vitest";

import {
  definitionsFromDraft,
  draftFromDefinitions,
  fixtureFieldSources,
} from "../scenario-parameter-draft.ts";

describe("given a typed scalar, a fixture and a secret", () => {
  const definitions: ScenarioParameterDefinition[] = [
    { name: "order_id", type: "string", description: "The order", defaultValue: "007" },
    { name: "users", defaultValue: [{ role: "ADMIN" }, { role: "MEMBER", name: "Bo" }] },
    { name: "api_token", secret: true },
  ];

  describe("when they are read as rows and turned back into declarations", () => {
    /** @scenario "The parameter rows turn into declarations and back" */
    it("keeps the scalar's type, the fixture's value and the secret", () => {
      const draft = draftFromDefinitions(definitions);

      expect(draft).toEqual([
        { kind: "scalar", name: "order_id", raw: "007" },
        {
          kind: "fixture",
          name: "users",
          json: JSON.stringify([{ role: "ADMIN" }, { role: "MEMBER", name: "Bo" }], null, 2),
        },
      ]);
      expect(definitionsFromDraft({ draft, existing: definitions })).toEqual(definitions);
    });
  });
});

describe("given a fixture type with set, defaulted, required and optional fields", () => {
  const users: ConnectorFixtureType = {
    name: "users",
    list: true,
    schema: {
      type: "object",
      properties: {
        email: { type: "string" },
        role: { type: "string", enum: ["ADMIN", "MEMBER"], default: "MEMBER" },
        name: { type: "string" },
        nickname: { type: "string" },
      },
      required: ["name"],
    },
  };

  describe("when the sources of a user's fields are read", () => {
    /** @scenario "Each field of a fixture is sorted by where its value comes from" */
    it("reads scenario, default, missing and setup, one list per user", () => {
      expect(fixtureFieldSources({ value: [{ email: "ann@example.com" }], type: users })).toEqual([
        [
          { field: "email", source: "scenario" },
          { field: "role", source: "default", value: "MEMBER" },
          { field: "name", source: "missing", value: "" },
          { field: "nickname", source: "setup", value: "" },
        ],
      ]);
    });
  });
});
