/**
 * Which catalogue columns a restricted attribute reaches, and the statement a caller with
 * restricted attributes is sent as.
 * @see specs/lwql/restricted-attributes.feature
 */
import {
  LangWatchQLShadowedViewError,
  LangWatchQLTableModifierError,
} from "@langwatch/analytics-contract";
import { describe, expect, it } from "vitest";

import { SHIPPED_LWQL_DEDUP } from "../../features/provisioning/services/langwatch-ql-view-statements.service.ts";
import { scopeLangWatchQL } from "../langwatch-ql-query-scope.rules.ts";
import { floorLangWatchQLDedup } from "../lwql-dedup-floor.rules.ts";
import { isAttributeColumnWithheld, isAttributeHidden } from "../lwql-hidden-attributes.rules.ts";
import { LWQL_VIEW_CATALOG } from "../lwql-view-catalog.rules.ts";

const HIDDEN = ["acme.payroll.*"];
const scope = (sql: string, hiddenAttributes: readonly string[] = HIDDEN) =>
  scopeLangWatchQL({ sql, database: "analytics", views: LWQL_VIEW_CATALOG, hiddenAttributes });

function refusalOf(sql: string): unknown {
  try {
    scope(sql);
  } catch (error) {
    return error;
  }
  throw new Error("expected the rewrite to refuse");
}

describe("given the shipped catalogue", () => {
  describe("when an attribute is restricted from the caller", () => {
    /** @scenario "Every catalogue column that holds attributes is covered" */
    it("filters each string map and withholds each column holding attributes in one text", () => {
      // Named like attributes, holding none a rule can name: counts, an evaluator's mapped inputs,
      // and PostgreSQL settings records, which are gated on output.
      const holdsNoAttribute = new Set([
        "ResourceDroppedAttributesCount",
        "ScopeDroppedAttributesCount",
        "DroppedAttributesCount",
        "PlanPayload",
        "ToolCallsPayload",
      ]);
      const uncovered = LWQL_VIEW_CATALOG.flatMap((view) =>
        view.columns
          .filter(
            ({ name }) =>
              /Attributes|Payload$|^Metadata$|RawOcsf/.test(name) && !holdsNoAttribute.has(name),
          )
          .filter(
            (column) =>
              column.type !== "Map(String, String)" &&
              !isAttributeColumnWithheld({ column, hiddenAttributes: HIDDEN }),
          )
          .map(({ name }) => `${view.name}.${name}`),
      );
      const maps = LWQL_VIEW_CATALOG.flatMap((view) =>
        view.columns.filter(({ type }) => type.startsWith("Map(")).map(({ type }) => type),
      );

      expect(uncovered).toEqual([]);
      // A map to numbers holds counts by name, and no attribute; any other type is a new case.
      expect(
        new Set(maps.filter((type) => !/^Map\(String, (UInt|Float)\d+\)$/.test(type))),
      ).toEqual(new Set(["Map(String, String)"]));
    });
  });
});

describe("isAttributeHidden", () => {
  it("matches a key, a wildcard and a record the key is nested in", () => {
    const hiddenAttributes = ["acme.payroll.*", "profile"];

    expect(isAttributeHidden({ key: "acme.payroll.amount", hiddenAttributes })).toBe(true);
    expect(isAttributeHidden({ key: "profile.age", hiddenAttributes })).toBe(true);
    expect(isAttributeHidden({ key: "acme.plan", hiddenAttributes })).toBe(false);
    expect(isAttributeHidden({ key: "profiles", hiddenAttributes })).toBe(false);
  });
});

describe("scopeLangWatchQL with hidden attributes", () => {
  describe("given a caller with none, or a statement that names no attribute map", () => {
    /** @scenario "A statement is sent as written when no attribute is restricted from the caller" */
    it("returns the statement byte for byte", () => {
      const named = "SELECT  Attributes['a']\nFROM traces -- as written";
      const unnamed = "WITH traces AS (SELECT 1 AS n)\nSELECT  n FROM traces";
      const plain = "SELECT count() FROM traces  WHERE OccurredAt >= today()";

      expect(scope(named, [])).toBe(named);
      expect(scope(unnamed)).toBe(unnamed);
      expect(scope(plain)).toBe(plain);
    });
  });

  describe("given a statement that bounds a view's time and reads its map", () => {
    /** @scenario "A time bound still limits what is read when attributes are withheld" */
    it("repeats the bound around the view, so the floored view still answers it", () => {
      const sql = "SELECT SpanAttributes FROM spans WHERE StartTime >= toDateTime('2026-03-01')";
      const scoped = scope(sql);
      const floored = floorLangWatchQLDedup({
        sql: scoped,
        database: "analytics",
        views: LWQL_VIEW_CATALOG,
      });

      expect(SHIPPED_LWQL_DEDUP).toBeDefined();
      expect(scoped).toContain("StartTime >= (toDateTime('2026-03-01'))) AS spans WHERE");
      expect(
        floorLangWatchQLDedup({ sql, database: "analytics", views: LWQL_VIEW_CATALOG }),
      ).toContain("spans__floor");
      expect(floored).toContain("spans__floor");
    });
  });

  describe("given a statement whose names the rewrite would change", () => {
    /** @scenario "A statement the rewrite cannot keep safe is refused" */
    it("refuses columns named by position, and a WITH by the view's name", () => {
      const positional = refusalOf("SELECT Attributes FROM traces AS t (Attributes, b)");
      const shadowed = refusalOf(
        "SELECT Attributes FROM traces WHERE TraceId IN (WITH traces AS (SELECT 'a' AS id) SELECT id FROM traces)",
      );

      expect(positional).toMatchObject({
        code: new LangWatchQLTableModifierError({ modifiers: [] }).code,
      });
      expect(shadowed).toBeInstanceOf(LangWatchQLShadowedViewError);
    });
  });
});
