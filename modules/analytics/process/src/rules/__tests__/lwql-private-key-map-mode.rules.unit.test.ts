import { privateRouteNameOf } from "@langwatch/process-stores";
import { describe, expect, it } from "vitest";

import {
  keyMapModeOf,
  parsePrivateKeyMapModes,
  pushedOrganizationIds,
} from "../lwql-private-key-map-mode.rules.ts";

const parse = (source: Record<string, string | undefined>) =>
  parsePrivateKeyMapModes({ source, nameOf: privateRouteNameOf });

const VARIABLE = "LWQL_PRIVATE_KEY_MAP__label__org-a";

describe("parsePrivateKeyMapModes", () => {
  describe.each([
    { value: "pushed", expected: { kind: "mode", mode: "pushed" } },
    { value: "postgres", expected: { kind: "mode", mode: "postgres" } },
    { value: "local", expected: { kind: "mode", mode: "local" } },
    { value: undefined, expected: { kind: "mode", mode: "postgres" } },
    { value: "Pushed", expected: { kind: "refused", variables: [VARIABLE] } },
    { value: "push", expected: { kind: "refused", variables: [VARIABLE] } },
    { value: "", expected: { kind: "refused", variables: [VARIABLE] } },
  ])("given the value $value", ({ value, expected }) => {
    /** @scenario "The key map mode is read from the organisation's own variable, case-sensitively" */
    it("gives the row's mode, or refuses it", () => {
      const parsed = parse({ [VARIABLE]: value });

      expect(keyMapModeOf({ organizationId: "org-a", parsed })).toEqual(expected);
    });
  });

  /** @scenario "Two key map variables naming one organisation refuse it everywhere" */
  it("refuses an organisation named by two variables, naming both, and leaves the rest", () => {
    const parsed = parse({
      "LWQL_PRIVATE_KEY_MAP__a__org-a": "pushed",
      "LWQL_PRIVATE_KEY_MAP__b__org-a": "pushed",
      "LWQL_PRIVATE_KEY_MAP__a__org-b": "pushed",
    });

    expect(keyMapModeOf({ organizationId: "org-a", parsed })).toEqual({
      kind: "refused",
      variables: ["LWQL_PRIVATE_KEY_MAP__a__org-a", "LWQL_PRIVATE_KEY_MAP__b__org-a"],
    });
    expect(keyMapModeOf({ organizationId: "org-b", parsed })).toEqual({
      kind: "mode",
      mode: "pushed",
    });
    expect(keyMapModeOf({ organizationId: "org-c", parsed })).toEqual({
      kind: "mode",
      mode: "postgres",
    });
  });

  /** @scenario "A placement of many organisations cannot have a pushed key map" */
  it("refuses pushed for a placement, and takes postgres there", () => {
    const variable = "LWQL_PRIVATE_KEY_MAP__free1__placement_free1";
    const modeOf = (value: string) =>
      keyMapModeOf({ organizationId: "placement_free1", parsed: parse({ [variable]: value }) });

    expect(modeOf("pushed")).toEqual({ kind: "refused", variables: [variable] });
    expect(modeOf("postgres")).toEqual({ kind: "mode", mode: "postgres" });
    expect(modeOf("local")).toEqual({ kind: "mode", mode: "local" });
  });

  /** @scenario "Two key map variables naming one organisation refuse it everywhere" */
  it("refuses two variables even when one reads postgres", () => {
    const parsed = parse({
      "LWQL_PRIVATE_KEY_MAP__a__org-a": "postgres",
      "LWQL_PRIVATE_KEY_MAP__b__org-a": "postgres",
    });

    expect(keyMapModeOf({ organizationId: "org-a", parsed }).kind).toBe("refused");
  });

  /** @scenario "A key map variable naming no organisation, or one with no route, is ignored with a warning" */
  it("ignores an empty or underscore-led organisation id, naming the variable only", () => {
    const parsed = parse({
      LWQL_PRIVATE_KEY_MAP__label__: "pushed-secret-looking",
      LWQL_PRIVATE_KEY_MAP___org: "pushed",
      "LWQL_PRIVATE_KEY_MAP__label__org-a": "pushed",
      LWQL_UNRELATED: "pushed",
    });

    expect(parsed.ignored).toEqual(["LWQL_PRIVATE_KEY_MAP__label__", "LWQL_PRIVATE_KEY_MAP___org"]);
    expect(JSON.stringify(parsed.ignored)).not.toContain("secret-looking");
    expect([...parsed.modes]).toEqual([["org-a", "pushed"]]);
    expect(parsed.refused.size).toBe(0);
  });
});

describe("pushedOrganizationIds", () => {
  describe("given organisations in each mode and one with an unreadable value", () => {
    /** @scenario "The reconvergence schedule pushes only the organisations in pushed mode" */
    it("when they are listed, then only the readable pushed ones come back, in id order", () => {
      const parsed = parse({
        "LWQL_PRIVATE_KEY_MAP__a__org-b": "pushed",
        "LWQL_PRIVATE_KEY_MAP__b__org-a": "pushed",
        "LWQL_PRIVATE_KEY_MAP__c__org-c": "postgres",
        "LWQL_PRIVATE_KEY_MAP__d__org-d": "Pushed",
        "LWQL_PRIVATE_KEY_MAP__e__org-e": "local",
      });

      expect(pushedOrganizationIds({ parsed })).toEqual(["org-a", "org-b"]);
    });
  });
});
