/**
 * What the schema-discovery endpoint publishes.
 * @see specs/lwql/api.feature
 */

import type { LangWatchQLProtections } from "@langwatch/analytics-contract";
import { describe, expect, it } from "vitest";

import { LWQL_CATALOG, LWQL_VIEW_CATALOG } from "../../rules/lwql-view-catalog.rules.ts";
import { LangWatchQLCatalogShapesService } from "../../services/langwatch-ql-catalog-shapes.service.ts";
import {
  BOUNDABLE_TIME_COLUMN_TYPE,
  LangWatchQLSchemaService,
} from "../../services/langwatch-ql-schema.service.ts";

const lwqlSchema = LangWatchQLSchemaService.create();
import { EVERY_CATALOGUE_PERMISSION } from "../../services/__tests__/lwql-catalogue-access.fixture.ts";
import { GATED_DATASET, GATED_DATASET_QUALIFIED_NAME } from "./gatedDatasetFixture.ts";
import { validateLangWatchQL } from "./lwql-validate.ts";

const catalogShapes = LangWatchQLCatalogShapesService.create();

const DATABASE = "analytics";

const FULLY_PERMITTED: LangWatchQLProtections = {
  catalogue: EVERY_CATALOGUE_PERMISSION,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
  canSeeCosts: true,
  contentCategories: { tools: { canSee: true } },
};

const WITHOUT_CONTENT: LangWatchQLProtections = {
  catalogue: EVERY_CATALOGUE_PERMISSION,
  canSeeCapturedInput: false,
  canSeeCapturedOutput: false,
  canSeeCosts: true,
};

const WITHOUT_ANYTHING: LangWatchQLProtections = { catalogue: EVERY_CATALOGUE_PERMISSION };

function schemaFor(protections: LangWatchQLProtections) {
  return lwqlSchema.describe({ database: DATABASE, protections });
}

function columnsOf(protections: LangWatchQLProtections) {
  return schemaFor(protections).views.flatMap((dataset) =>
    dataset.columns.map((column) => ({ dataset: dataset.name, ...column })),
  );
}

/**
 * A dataset's time column can only bound an example query's lookback when it is
 * temporal or numeric — a derived model with no `CreatedAt` and no `DateTime64`
 * column falls back to an opaque key, which cannot be compared to a date.
 */
function hasBoundableTimeColumn(dataset: {
  timeColumn: string | null;
  columns: readonly { name: string; type: string }[];
}) {
  const timeColumn = dataset.columns.find((column) => column.name === dataset.timeColumn);

  return !!timeColumn && BOUNDABLE_TIME_COLUMN_TYPE.test(timeColumn.type);
}

function policyFor(protections: LangWatchQLProtections) {
  return {
    allowedTables: catalogShapes.allowedTables({
      database: DATABASE,
      views: LWQL_VIEW_CATALOG,
    }),
    gatedColumns: catalogShapes.gatedColumns({
      protections,
      views: LWQL_VIEW_CATALOG,
    }),
    defaultDatabase: DATABASE,
  };
}

describe("given the LangWatchQL schema catalog when it is published for a caller", () => {
  it("names every dataset bare, as a statement writes it", () => {
    expect(schemaFor(FULLY_PERMITTED).views.map((d) => d.name)).toEqual(
      LWQL_VIEW_CATALOG.map((view) => view.name),
    );
  });

  /** @scenario "Authenticated client discovers its LangWatchQL schema scoped to its own permissions" */
  it("carries the grain, join keys, partition-pruning column and freshness of each dataset", () => {
    for (const dataset of schemaFor(FULLY_PERMITTED).views) {
      expect(dataset.grain, dataset.name).not.toBe("");
      expect(dataset.joinKeys.length, dataset.name).toBeGreaterThan(0);
      expect(dataset.timeColumn, dataset.name).not.toBe("");
      expect(dataset.freshness, dataset.name).not.toBe("");
      expect(dataset.description, dataset.name).not.toBe("");
    }
  });

  /** @scenario "Authenticated client discovers its LangWatchQL schema scoped to its own permissions" */
  it("gives every column a type and a description", () => {
    for (const column of columnsOf(FULLY_PERMITTED)) {
      expect(column.type, `${column.dataset}.${column.name}`).not.toBe("");
      expect(column.description, `${column.dataset}.${column.name}`).not.toBe("");
    }
  });

  /**
   * `null` rather than an absent key, because a consumer has to be able to
   * tell "this column has no unit" from "this response predates units".
   */
  it("answers the unit question for every column, including with no", () => {
    const columns = columnsOf(FULLY_PERMITTED);
    for (const column of columns) {
      expect(
        Object.hasOwn(column, "unit"),
        `${column.dataset}.${column.name} does not answer the unit question`,
      ).toBe(true);
    }
    expect(
      columns.filter((column) => column.unit === null).length,
      "every column carries a unit — the null case is untested",
    ).toBeGreaterThan(0);
  });

  it("publishes the unit of a measured column", () => {
    const byName = new Map(
      columnsOf(FULLY_PERMITTED).map((column) => [`${column.dataset}.${column.name}`, column]),
    );
    expect(byName.get("traces.TotalDurationMs")!.unit).toBe("ms");
    expect(byName.get("traces.TotalCost")!.unit).toBe("USD");
    expect(byName.get("traces.TotalPromptTokenCount")!.unit).toBe("tokens");
    expect(byName.get("spans.Cost")!.unit).toBe("USD");
    // An identifier measures nothing, and says so.
    expect(byName.get("traces.TraceId")!.unit).toBeNull();
  });
});

describe("given the LangWatchQL schema catalog when a column is withheld from the caller", () => {
  /** @scenario "The schema endpoint names which permission unlocks each gated column" */
  it("names the permission kinds that unlock it rather than a bare refusal", () => {
    const withheld = columnsOf(WITHOUT_CONTENT).filter((column) => !column.available);
    expect(
      withheld.length,
      "no column is withheld from a caller with no content permission — the claim below is vacuous",
    ).toBeGreaterThan(0);
    for (const column of withheld) {
      expect(
        column.gates.length,
        `${column.dataset}.${column.name} is withheld but names no permission`,
      ).toBeGreaterThan(0);
    }

    const byName = new Map(
      columnsOf(WITHOUT_CONTENT).map((column) => [`${column.dataset}.${column.name}`, column]),
    );
    // The three gate kinds, each read off a column the catalog declares it
    // for, so a collapsed boolean could not pass this.
    expect(byName.get("traces.CapturedInput")!.gates).toEqual(["input"]);
    expect(byName.get("traces.CapturedOutput")!.gates).toEqual(["output"]);
    expect(byName.get("traces.TotalCost")!.gates).toEqual(["costs", "cost:view"]);
    // A column that needs several permissions says them all.
    expect(byName.get("simulations.MessageContents")!.gates).toEqual(["input", "output", "tools"]);
  });

  /** @scenario "The schema endpoint names which permission unlocks each gated column" */
  it("still lists it, because the gate is what makes the refusal actionable", () => {
    expect(columnsOf(WITHOUT_CONTENT).map((column) => column.name)).toEqual(
      columnsOf(FULLY_PERMITTED).map((column) => column.name),
    );
  });

  it("marks a costs column available for a caller who holds only that permission", () => {
    const costs = columnsOf(WITHOUT_CONTENT).filter(
      (column) =>
        column.gates.includes("costs") &&
        column.gates.every((gate) => gate === "costs" || gate === "cost:view"),
    );
    expect(costs.length).toBeGreaterThan(0);
    for (const column of costs) {
      expect(column.available, `${column.dataset}.${column.name}`).toBe(true);
    }
  });

  it("marks a column that needs costs and content available only to a caller who holds both", () => {
    const costsAndContent = (protections: LangWatchQLProtections) =>
      columnsOf(protections)
        .filter(
          ({ gates }) =>
            gates.includes("costs") && (gates.includes("input") || gates.includes("output")),
        )
        .map((column) => ({
          name: `${column.dataset}.${column.name}`,
          available: column.available,
        }));
    const withoutContent = costsAndContent(WITHOUT_CONTENT);
    const fullyPermitted = costsAndContent(FULLY_PERMITTED);

    expect(withoutContent).toContainEqual({ name: "trace_edit_overlays.Patch", available: false });
    expect(withoutContent.filter((column) => column.available)).toEqual([]);
    expect(fullyPermitted).toContainEqual({ name: "trace_edit_overlays.Patch", available: true });
    expect(fullyPermitted.filter((column) => !column.available)).toEqual([]);
  });

  it("withholds every gated column when permissions are unresolved", () => {
    const gated = columnsOf(WITHOUT_ANYTHING).filter((column) => column.gates.length > 0);
    expect(gated.length).toBeGreaterThan(0);
    for (const column of gated) {
      expect(column.available, `${column.dataset}.${column.name}`).toBe(false);
    }
  });

  it("withholds nothing from a fully-permitted caller", () => {
    expect(
      columnsOf(FULLY_PERMITTED)
        .filter((column) => !column.available)
        .map((column) => `${column.dataset}.${column.name}`),
    ).toEqual([]);
  });
});

describe("given the LangWatchQL schema catalog when the published availability is checked against the validator", () => {
  /**
   * The consistency claim over every column of every dataset, for three
   * permission shapes: the endpoint and the gate never disagree about a column.
   * About 5,700 parses, hence the explicit timeout past vitest's 5s default.
   */
  it("accepts exactly the columns it advertises, and refuses exactly the rest", () => {
    for (const protections of [FULLY_PERMITTED, WITHOUT_CONTENT, WITHOUT_ANYTHING]) {
      const policy = policyFor(protections);
      for (const column of columnsOf(protections)) {
        const result = validateLangWatchQL({
          sql: `SELECT ${column.name} FROM ${column.dataset}`,
          ...policy,
        });
        expect(
          result.ok,
          `${column.dataset}.${column.name}: published available=${column.available}, validator said ok=${result.ok}`,
        ).toBe(column.available);
      }
    }
  }, 60_000);
});

describe("given the LangWatchQL schema catalog when a dataset's example query is read", () => {
  /**
   * An example a caller cannot run teaches them the wrong thing about the
   * API, so it is checked against the gate for the most restricted caller
   * there is — not against the one it was generated for.
   */
  it("is valid LangWatchQL for a caller with no permissions at all", () => {
    const policy = policyFor(WITHOUT_ANYTHING);
    for (const dataset of schemaFor(WITHOUT_ANYTHING).views) {
      const result = validateLangWatchQL({
        sql: dataset.exampleSql,
        ...policy,
      });
      expect(
        result.ok ? [] : result.violations,
        `${dataset.name}'s example query is refused by the gate`,
      ).toEqual([]);
    }
  });

  it("filters on the column that prunes the dataset's partitions", () => {
    for (const dataset of schemaFor(FULLY_PERMITTED).views) {
      if (!hasBoundableTimeColumn(dataset)) {
        continue;
      }

      expect(dataset.exampleSql, dataset.name).toContain(`WHERE ${dataset.timeColumn} >=`);
    }
  });

  /** @scenario "The schema's example query for a dataset without a time column is runnable" */
  it("orders by the time column instead of filtering it, when it cannot be bounded", () => {
    const unboundable = schemaFor(FULLY_PERMITTED).views.filter(
      (dataset) => !hasBoundableTimeColumn(dataset),
    );
    // Guards against a vacuous pass: the shipped catalog must actually carry a
    // dataset whose time column is an opaque key.
    expect(
      unboundable.length,
      "expected at least one shipped dataset with an unboundable time column",
    ).toBeGreaterThan(0);
    for (const dataset of unboundable) {
      expect(dataset.exampleSql, dataset.name).not.toContain("WHERE");
      // No temporal column at all: a bare projection with a LIMIT rather than
      // `ORDER BY null`; a present-but-unboundable one (an opaque key) still orders.
      const orderBy = dataset.timeColumn === null ? "" : `ORDER BY ${dataset.timeColumn} DESC\n`;
      expect(dataset.exampleSql.includes("ORDER BY"), dataset.name).toBe(orderBy !== "");
      expect(dataset.exampleSql, dataset.name).toContain(`${orderBy}LIMIT`);
    }
  });

  /**
   * The server pins every query to one tenant, so `TenantId` is a single repeated value — an
   * example selecting it teaches a member to select a constant. The column stays published
   * and selectable; only the example skips it.
   */
  it("never puts the tenant scope column in its projection", () => {
    for (const dataset of schemaFor(FULLY_PERMITTED).views) {
      const projection = /select\s+([\s\S]*?)\s+from\b/i.exec(dataset.exampleSql)?.[1];
      expect(projection, `${dataset.name}: no SELECT ... FROM found`).toBeDefined();
      expect(projection, dataset.name).not.toContain("TenantId");
    }
  });
});

/**
 * A dataset a caller may read nothing in. Exercised on the shared fixture
 * (`./gatedDatasetFixture`): no shipped dataset is gated as a whole (the catalog suite pins
 * that), so a case against the real catalog would assert that nothing happens.
 */
describe("given the LangWatchQL schema catalog when a dataset is outside the caller's permissions", () => {
  const views = [...LWQL_VIEW_CATALOG, GATED_DATASET];
  const schemaWith = (protections: LangWatchQLProtections) =>
    lwqlSchema.describe({
      database: DATABASE,
      protections,
      views,
      catalog: { ...LWQL_CATALOG, [GATED_DATASET.name]: LWQL_CATALOG.traces },
    });

  /** @scenario "Authenticated client discovers its LangWatchQL schema scoped to its own permissions" */
  it("leaves it out of the published schema entirely", () => {
    expect(schemaWith(WITHOUT_CONTENT).views.map((dataset) => dataset.name)).not.toContain(
      GATED_DATASET.name,
    );
  });

  it("publishes it to a caller who holds the permission, so absence is about the permission", () => {
    expect(schemaWith(FULLY_PERMITTED).views.map((dataset) => dataset.name)).toContain(
      GATED_DATASET.name,
    );
  });

  it("keeps every other dataset, rather than hiding the schema", () => {
    expect(schemaWith(WITHOUT_CONTENT).views.map((dataset) => dataset.name)).toEqual(
      LWQL_VIEW_CATALOG.map((view) => view.name),
    );
  });

  it("names the dataset's permission on each of its columns", () => {
    const dataset = schemaWith(FULLY_PERMITTED).views.find(
      (candidate) => candidate.name === GATED_DATASET.name,
    )!;
    expect(dataset.columns.map((column) => column.gates)).toEqual([
      ["input"],
      ["input"],
      ["input", "output"],
    ]);
  });

  /**
   * The example is generated from columns' own gates, not the combined dataset-plus-column
   * ones — combined, a whole-gated dataset has no ungated column and the example degenerates
   * to `SELECT ` with nothing to select, published as "a runnable query over this dataset".
   */
  it("publishes a runnable example for the gated dataset", () => {
    const dataset = schemaWith(FULLY_PERMITTED).views.find(
      (candidate) => candidate.name === GATED_DATASET.name,
    )!;
    const result = validateLangWatchQL({
      sql: dataset.exampleSql,
      allowedTables: catalogShapes.allowedTables({ database: DATABASE, views }),
      gatedColumns: catalogShapes.gatedColumns({
        protections: FULLY_PERMITTED,
        views,
      }),
      defaultDatabase: DATABASE,
    });
    expect(
      result.ok ? [] : result.violations,
      `${dataset.name}'s example query is refused by the gate`,
    ).toEqual([]);
  });

  /**
   * The half that keeps the endpoint and the gate agreeing. A dataset the
   * endpoint hides must not be quietly readable, and every column of it being
   * withheld is what makes that true without a second mechanism.
   */
  it("refuses every column of the hidden dataset at the gate", () => {
    const policy = {
      allowedTables: catalogShapes.allowedTables({ database: DATABASE, views }),
      gatedColumns: catalogShapes.gatedColumns({
        protections: WITHOUT_CONTENT,
        views,
      }),
      defaultDatabase: DATABASE,
    };
    for (const column of GATED_DATASET.columns) {
      const result = validateLangWatchQL({
        sql: `SELECT ${column.name} FROM ${GATED_DATASET_QUALIFIED_NAME}`,
        ...policy,
      });
      expect(result.ok, `${column.name} was readable in a hidden dataset`).toBe(false);
    }
  });
});

describe("given the schema for a fully permitted caller", () => {
  /** @scenario "Every view publishes a project identifier column to filter on" */
  it("lists an ungated, available TenantId column and join key on every view", () => {
    for (const dataset of schemaFor(FULLY_PERMITTED).views) {
      const column = dataset.columns.find((candidate) => candidate.name === "TenantId");

      expect(column, `${dataset.name} lists no TenantId column`).toBeDefined();
      expect(column?.gates, dataset.name).toEqual([]);
      expect(column?.available, dataset.name).toBe(true);
      expect(dataset.joinKeys, dataset.name).toContain("TenantId");
    }
  });
});
