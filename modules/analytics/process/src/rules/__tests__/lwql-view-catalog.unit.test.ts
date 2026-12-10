/**
 * Shape invariants of the LangWatchQL schema catalog.
 * @see specs/lwql/api.feature
 */

import {
  CONTENT_CATEGORIES,
  CONTENT_KEY_CATALOG,
  type ContentCategory,
} from "@langwatch/data-privacy-contract";
import { describe, expect, it } from "vitest";

import { GATED_DATASET } from "../../langwatch-ql/__tests__/gatedDatasetFixture.ts";
import {
  catalogueWithout,
  EVERY_CATALOGUE_PERMISSION,
} from "../../services/__tests__/lwql-catalogue-access.fixture.ts";
import {
  LangWatchQLCatalogShapesService,
  LWQL_COLUMN_UNITS,
} from "../../services/langwatch-ql-catalog-shapes.service.ts";
import {
  CONTENT_ATTRIBUTE_KEYS,
  contentKeyExclusionSql,
  gateForContentCategory,
  isContentAttributeKey,
} from "../lwql-content-gating.rules.ts";
import { heldLwqlGates } from "../lwql-gate.rules.ts";
import {
  LWQL_CATALOG,
  LWQL_VIEW_CATALOG,
  pickLwqlViewByName,
  TENANT_COLUMN,
} from "../lwql-view-catalog.rules.ts";
import type { LangWatchQLDedupStrategy } from "../lwql-view-dedup-shape.rules.ts";

const catalogShapes = LangWatchQLCatalogShapesService.create();

/** `Map['key']` accesses in a column expression, with the key captured. */
const MAP_KEY_ACCESS = /\[\s*'([^']+)'\s*\]/g;

/** Stands in for the view's source-table alias when an expression is built. */
const SOURCE = (name: string) => `SRC.\`${name}\``;

/** Stands in for a join's alias, for the one view whose columns read one. */
const JOINED = (name: string) => `JOINED.\`${name}\``;

/** A column's SQL, with source references qualified the way the generator does. */
const expressionOf = (column: Parameters<typeof catalogShapes.columnExpression>[0]["column"]) =>
  catalogShapes.columnExpression({ column, source: SOURCE, joined: JOINED });

/** Which content category a span-attribute key belongs to, if any. */
function contentCategoryOf(key: string): ContentCategory | null {
  return CONTENT_CATEGORIES.find((category) => CONTENT_KEY_CATALOG[category].includes(key)) ?? null;
}

type CatalogColumn = (typeof LWQL_VIEW_CATALOG)[number]["columns"][number];

/** The source columns a column's expression names bare, which a projection alias could shadow. */
function unqualifiedSources(column: CatalogColumn): string[] {
  // Strip the qualified references, then look for a bare name in what
  // is left: what remains would resolve against the projection.
  const bare = expressionOf(column).replaceAll(/(?:SRC|JOINED)\.`[^`]+`/g, "");
  return column.sourceColumns.filter((source) => bare.includes(source));
}

/** The unit a column measures in, read off its name and published sentence, never its field. */
function measuredUnitOf(column: CatalogColumn): string | null {
  if (column.name.endsWith("Ms")) return "ms";
  if (/\bin USD\b/.test(column.description)) return "USD";
  return column.name.endsWith("TokenCount") ? "tokens" : null;
}

/** Every column name two views gate differently, with each view's gates. */
function gateConflictsByName(): string[] {
  const gatesByName = new Map<string, Map<string, string[]>>();
  for (const view of LWQL_VIEW_CATALOG) {
    for (const column of view.columns) {
      const key = column.name.toLowerCase();
      const gates = [...catalogShapes.columnGates({ view, column })].toSorted();
      const perView = gatesByName.get(key) ?? new Map<string, string[]>();
      perView.set(view.name, gates);
      gatesByName.set(key, perView);
    }
  }

  const conflicts: string[] = [];
  for (const [name, perView] of gatesByName) {
    const distinct = new Set([...perView.values()].map((gates) => gates.join("+") || "-"));
    if (distinct.size > 1) {
      const detail = [...perView]
        .map(([view, gates]) => `${view}[${gates.join("+") || "-"}]`)
        .join(", ");
      conflicts.push(`${name}: ${detail}`);
    }
  }
  return conflicts;
}

/** Everything one catalog entry promises a caller, checked against what it exposes. */
function expectViewShapeDeclared(view: (typeof LWQL_VIEW_CATALOG)[number]): void {
  const columnNames = view.columns.map((column) => column.name);
  expect(view.grain.length, `${view.name} has no grain`).toBeGreaterThan(0);
  expect(view.freshness.length, `${view.name} has no freshness`).toBeGreaterThan(0);
  expect(view.joinKeys.length, `${view.name} declares no join keys`).toBeGreaterThan(0);

  // Everything the entry promises a caller can filter or join on has to
  // be a column the view actually exposes, or the schema endpoint is
  // telling callers to write queries that do not parse. A view with no
  // temporal column carries no time column at all — nothing to check.
  expect(
    [view.timeColumn ?? columnNames[0]],
    `${view.name} advertises a time column it does not expose`,
  ).toEqual([expect.toBeOneOf(columnNames)]);
  for (const key of view.joinKeys) {
    expect(columnNames, `${view.name} advertises a join key it does not expose`).toContain(key);
  }
  expect(view.dedup.keyColumns.length, `${view.name} has no dedup key`).toBeGreaterThan(0);

  // Both key sets are read against the columns a caller can actually name — the grain by
  // the fanout diagnostic, the engine key by the view body — so both have to be exposed,
  // whichever residence the dataset has. The exception is a grouped render: an engine-key
  // column outside the published grain is grouped away there, and exposing it would
  // reintroduce the breakdown the view exists to sum over.
  const grouped =
    view.dedup.aggregating === true &&
    catalogShapes.grainColumns(view).length < view.dedup.keyColumns.length;
  for (const column of [
    ...(grouped ? [] : view.dedup.keyColumns),
    ...catalogShapes.grainColumns(view),
  ]) {
    expect(columnNames, `${view.name} declares a key column it does not expose`).toContain(column);
  }

  // A grain wider than the key the engine collapses on would mean the
  // engine merges rows the dataset calls distinct — lost data, not a
  // duplicate. It is also what keeps the grant sufficient: the source
  // columns are derived from the key columns, and the `in-tuple` body
  // names the grain.
  for (const column of catalogShapes.grainColumns(view)) {
    expect(
      view.dedup.keyColumns,
      `${view.name} calls ${column} part of its grain, but its source does not sort by it`,
    ).toContain(column);
  }

  // `none` reads rows as written: pinned on a versioned source it would ship every unmerged
  // version as its own row, so it is only for a source that writes each row once.
  expect(
    view.dedup.strategy === "none" && view.dedup.versionColumn !== undefined,
    `${view.name} pins the dedup strategy that does not deduplicate over a versioned source`,
  ).toBe(false);

  // Nothing to collapse: PostgreSQL keeps one row per key, and a
  // version column here would be a claim about an engine that is not
  // underneath this dataset.
  expect(
    catalogShapes.isPostgresResident(view) ? view.dedup.versionColumn : undefined,
    `${view.name} is PostgreSQL-resident and has no versions to collapse`,
  ).toBeUndefined();
  if (catalogShapes.isPostgresResident(view)) return;

  // Asserted before the grant loop, not inside it: `versionColumn` is optional, and an
  // entry that forgot it would otherwise fail as "deduplicates on undefined without
  // granting it" — which reads as a broken guard rather than as the missing declaration
  // it is. An aggregating source is the one ClickHouse-resident shape with no version,
  // because its rows for a key are summed rather than superseded.
  const unversioned = view.dedup.aggregating === true || view.dedup.strategy === "none";
  expect(
    view.dedup.versionColumn === undefined,
    unversioned
      ? `${view.name} aggregates or writes each row once, so no version supersedes another and declaring one would be a claim about an engine that is not underneath it`
      : `${view.name} is ClickHouse-resident and declares no version column, so its view would silently double-count`,
  ).toBe(unversioned);

  // A ClickHouse-resident view builds its own dedup subquery, so the same
  // columns must additionally be granted on the source table — even when
  // nothing exposes them — or that subquery cannot be evaluated.
  const sourceColumns = catalogShapes.viewSourceColumns(view);
  for (const column of [
    // Key columns are exposed names; the grant (and the dedup subquery)
    // names the physical source column an alias renames.
    ...view.dedup.keyColumns.map((key) => catalogShapes.physicalColumn(view, key)),
    ...(view.dedup.versionColumn ? [view.dedup.versionColumn] : []),
  ]) {
    expect(sourceColumns, `${view.name} deduplicates on ${column} without granting it`).toContain(
      column,
    );
  }
}

describe("given the LangWatchQL view catalog when each entry's shape is checked", () => {
  /** @scenario "Every LangWatchQL view declares its grain, join keys, and time column" */
  it("declares a grain, join keys, a time column, and a dedup rule per view", () => {
    expect(LWQL_VIEW_CATALOG.length).toBeGreaterThan(0);

    for (const view of LWQL_VIEW_CATALOG) expectViewShapeDeclared(view);
  });

  /** @scenario "Every LangWatchQL view declares its grain, join keys, and time column" */
  it("names every view and every column of a view exactly once", () => {
    const viewNames = LWQL_VIEW_CATALOG.map((view) => view.name);
    expect(new Set(viewNames).size).toBe(viewNames.length);

    for (const view of LWQL_VIEW_CATALOG) {
      const names = view.columns.map((column) => column.name);
      expect(new Set(names).size, `${view.name} repeats a column`).toBe(names.length);
      for (const column of view.columns) {
        expect(
          column.description.trim().length,
          `${view.name}.${column.name} has no description for the schema endpoint`,
        ).toBeGreaterThan(0);
        expect(
          column.type.trim().length,
          `${view.name}.${column.name} has no type`,
        ).toBeGreaterThan(0);
        expect(
          column.sourceColumns.length + (column.joinedSourceColumns?.length ?? 0),
          `${view.name}.${column.name} reads no source column`,
        ).toBeGreaterThan(0);
      }
    }
  });

  /**
   * The bug this guards against shipped once and looked correct: the span
   * view exposes a content-filtered `SpanAttributes` and reads the caller's
   * input out of the unfiltered one, and a bare second reference resolved to
   * the projection alias — so `CapturedInput` was empty for every span while
   * every other assertion passed. A reference that skips the qualifier is not
   * a syntax error, it is a silently wrong answer.
   */
  /** @scenario "Every LangWatchQL view declares its grain, join keys, and time column" */
  it("qualifies every source-column reference, so no projection alias can shadow one", () => {
    const unqualified = LWQL_VIEW_CATALOG.flatMap((view) =>
      view.columns.flatMap((column) =>
        unqualifiedSources(column).map((source) => `${view.name}.${column.name} names ${source}`),
      ),
    );
    expect(unqualified).toEqual([]);
  });

  /**
   * The expectation is derived from what the column *is* — its name and the sentence the
   * endpoint publishes about it — rather than read back off the `unit` field, so a
   * millisecond column added without a unit turns this red instead of agreeing with itself.
   */
  it("declares a unit on every column that measures something", () => {
    let checked = 0;
    for (const view of LWQL_VIEW_CATALOG) {
      for (const column of view.columns) {
        const expected = measuredUnitOf(column);
        if (expected === null) continue;
        checked += 1;
        expect(column.unit, `${view.name}.${column.name} measures ${expected}`).toBe(expected);
      }
    }
    expect(
      checked,
      "no column looks like it measures anything — this guard is inspecting nothing",
    ).toBeGreaterThan(0);
  });

  it("declares no unit on a column that measures nothing", () => {
    const unitless = LWQL_VIEW_CATALOG.flatMap((view) =>
      view.columns.filter((column) => column.unit === undefined),
    );
    expect(unitless.length).toBeGreaterThan(0);
    for (const column of unitless) {
      expect(
        /millisecond|in USD|tokens per/i.test(column.description),
        `${column.name} describes a measurement but declares no unit`,
      ).toBe(false);
    }
  });

  it("uses only units from the published vocabulary", () => {
    for (const view of LWQL_VIEW_CATALOG) {
      for (const column of view.columns) {
        if (column.unit === undefined) continue;
        expect([...LWQL_COLUMN_UNITS], `${view.name}.${column.name}`).toContain(column.unit);
      }
    }
  });

  it("resolves a view by the name a caller writes, and nothing else", () => {
    expect(pickLwqlViewByName("traces")?.sourceTable).toBe("trace_summaries");
    expect(pickLwqlViewByName("trace_summaries")).toBeUndefined();
  });

  /**
   * The validator gates a column by its lowercased bare name across the whole catalog, so two
   * views cannot disagree about a name: gating `Output` on one view withholds `Output` on every
   * view that exposes it.
   */
  it("gates a column name identically on every view that exposes it", () => {
    const conflicts = gateConflictsByName();
    expect(conflicts, conflicts.join("\n")).toEqual([]);
  });

  it("qualifies allowed tables with the LangWatchQL database, never the physical one", () => {
    const allowed = catalogShapes.allowedTables({
      database: "analytics",
      views: LWQL_VIEW_CATALOG,
    });
    expect(allowed).toContain("analytics.traces");
    for (const view of LWQL_VIEW_CATALOG) {
      expect(
        allowed.some((entry) => entry.endsWith(`.${view.sourceTable}`)),
        `the physical table ${view.sourceTable} is nameable by a caller`,
      ).toBe(false);
    }
  });
});

describe("given the LangWatchQL view catalog when a column reads a key out of an attribute map", () => {
  /**
   * The check that can disagree with the catalog: the expectation comes from
   * the data-privacy key catalog, so declaring a column over `gen_ai.prompt`
   * and forgetting to gate it turns this red without anyone editing a list.
   */
  /** @scenario "The gated column set is derived from the data privacy policy, not hand-listed" */
  it("gates it exactly as the data-privacy policy classifies that key", () => {
    let checked = 0;
    for (const view of LWQL_VIEW_CATALOG) {
      for (const column of view.columns) {
        const expression = expressionOf(column);
        for (const match of expression.matchAll(MAP_KEY_ACCESS)) {
          const key = match[1]!;
          const category = contentCategoryOf(key);
          checked += 1;
          if (category === null) {
            // A column that also reads a joined content column is gated for
            // that joined content, not for this key — which it reads only to
            // match a row. Its gate is justified elsewhere.
            if ((column.joinedSourceColumns?.length ?? 0) > 0) {
              continue;
            }
          }
          expect(
            category === null && catalogShapes.isContentGated(column),
            `${view.name}.${column.name} reads the non-content key ${key} but is content-gated`,
          ).toBe(false);
          expect(
            column.gates,
            `${view.name}.${column.name} reads the content key ${key} without the gate the policy assigns it`,
          ).toEqual(
            expect.arrayContaining(category === null ? [] : [gateForContentCategory(category)]),
          );
        }
      }
    }
    expect(checked, "no column reads a map key — this guard is inspecting nothing").toBeGreaterThan(
      0,
    );
  });

  /**
   * The other half: no *ungated* column may be built over a content key, by
   * any route. Stated separately from the check above because the interesting
   * failure is a column added later whose expression names a key nobody
   * thought to classify.
   */
  /** @scenario "The gated column set is derived from the data privacy policy, not hand-listed" */
  it("keeps every content key out of the ungated columns", () => {
    for (const view of LWQL_VIEW_CATALOG) {
      for (const column of view.columns.filter(
        (candidate) => !catalogShapes.isContentGated(candidate),
      )) {
        const expression = expressionOf(column);
        for (const match of expression.matchAll(MAP_KEY_ACCESS)) {
          expect(
            isContentAttributeKey(match[1]!),
            `${view.name}.${column.name} is ungated and reads the content key ${match[1]}`,
          ).toBe(false);
        }
      }
    }
  });
});

describe("given the LangWatchQL view catalog when the map filter is compared with the data-privacy catalog", () => {
  /** @scenario "The gated column set is derived from the data privacy policy, not hand-listed" */
  it("excludes every key the policy classifies as content, and its exploded form", () => {
    const expected = [
      ...new Set(CONTENT_CATEGORIES.flatMap((category) => CONTENT_KEY_CATALOG[category])),
    ].toSorted();
    expect(
      [...CONTENT_ATTRIBUTE_KEYS],
      "the view's content keys are not the policy's content keys",
    ).toEqual(expected);

    const sql = contentKeyExclusionSql("k");
    expect(sql.startsWith("NOT match(k, '^(?:"), "the filter is one anchored match").toBe(true);
    expect(sql, "the filter must not run a lambda per key").not.toContain("arrayExists");
    for (const key of expected) {
      // In the SQL literal a regex `\.` is written `\\.`: an unescaped dot would match any byte.
      expect(sql, `the filter never names ${key}`).toContain(key.replaceAll(".", "\\\\."));
      expect(isContentAttributeKey(key)).toBe(true);
      expect(isContentAttributeKey(`${key}.0.content`)).toBe(true);
      const dotSwapped = key.includes(".")
        ? [key.replaceAll(".", "_"), key.replaceAll(".", "X")]
        : [];
      for (const probe of [`${key}x`, `x${key}`, ...dotSwapped]) {
        const isContent = expected.some((k) => probe === k || probe.startsWith(`${k}.`));
        expect(isContentAttributeKey(probe), probe).toBe(isContent);
      }
    }
    // A dimension the analytics views exist to group by must survive.
    expect(isContentAttributeKey("gen_ai.request.model")).toBe(false);
    expect(isContentAttributeKey("gen_ai.prompt_id")).toBe(false);
  });

  /**
   * The map is the one place a view can hand a caller captured content
   * without naming a gated column, because a ClickHouse grant bounds columns
   * and not keys inside one. Stated over the whole catalog rather than over
   * the maps someone remembered, so a dataset added with an unfiltered map
   * fails here.
   */
  /** @scenario "The analytics-optimised views expose no captured content" */
  it("filters the content keys out of every map column any dataset exposes", () => {
    let checked = 0;
    for (const view of LWQL_VIEW_CATALOG) {
      for (const column of view.columns.filter((candidate) => candidate.type.startsWith("Map("))) {
        checked += 1;
        expect(
          expressionOf(column),
          `${view.name}.${column.name} is a map the caller reads unfiltered`,
        ).toContain(contentKeyExclusionSql("k"));
      }
    }
    expect(checked, "no dataset exposes a map — this guard is inspecting nothing").toBeGreaterThan(
      0,
    );
  });
});

/**
 * The analytics projections and their rollups (issue #6856).
 */
describe("given the LangWatchQL view catalog when the analytics projections are inspected", () => {
  // The property, not a name list: an analytics dataset is one that reads a
  // fold projection or its rollup, so a sixth one added later is covered on
  // arrival rather than left off an "expected" list.
  const analyticsDatasets = LWQL_VIEW_CATALOG.filter((view) =>
    /_analytics(_rollup)?$/.test(view.sourceTable),
  );

  /** @scenario "The analytics-optimised views expose no captured content" */
  it("exposes no content-gated column on any of them", () => {
    expect(
      analyticsDatasets.length,
      "no dataset reads an analytics projection — this case is inspecting nothing",
    ).toBeGreaterThan(0);
    for (const view of analyticsDatasets) {
      expect(
        view.columns.filter(catalogShapes.isContentGated).map((column) => column.name),
        `${view.name} exposes captured content`,
      ).toEqual([]);
    }
  });

  /**
   * The control. Without it the case above passes on a catalog in which
   * nothing anywhere is content-gated, which would be the same words
   * describing a very different schema.
   */
  it("is a claim about those datasets, because the complete records do gate content", () => {
    for (const name of ["traces", "evaluations", "simulations"] as const) {
      const view = pickLwqlViewByName(name);
      expect(view, `${name} is not in the catalog`).toBeDefined();
      expect(
        view!.columns.filter(catalogShapes.isContentGated).length,
        `${name} gates no content, so the analytics case above distinguishes nothing`,
      ).toBeGreaterThan(0);
    }
  });
});

/**
 * An `AggregatingMergeTree` source: its rows for one key are summed rather
 * than one superseding the others, which is a third answer to "which row
 * survives" and the one that cannot be inferred from the other two.
 */
describe("given the LangWatchQL view catalog when a dataset's source aggregates rather than supersedes", () => {
  const aggregating = LWQL_VIEW_CATALOG.filter((view) => view.dedup.aggregating);

  /** @scenario "A pre-aggregated view declares that its rows merge rather than supersede" */
  it("declares every column that is not a measure as a key its rows merge on", () => {
    expect(
      aggregating.length,
      "no dataset aggregates — this case is inspecting nothing",
    ).toBeGreaterThan(0);

    for (const view of aggregating) {
      // Every column is one of two things: a dimension of the published grain, or a measure
      // that merges. A dimension missing from the grain is the silent failure — the view
      // would sum across it and add two models' costs together under one row that never says
      // so. Read against the grain rather than the engine key, because a grouped render
      // deliberately keeps engine-key breakdowns out of its columns.
      const measures = view.columns
        .filter((column) => column.summed || column.aggregate)
        .map((column) => column.name);
      expect(
        [...catalogShapes.grainColumns(view), ...measures].toSorted(),
        `${view.name} has a column that is neither a dimension of its published grain nor a measure that merges`,
      ).toEqual(view.columns.map((column) => column.name).toSorted());
      expect(
        view.dedup.keyColumns.filter((key) => measures.includes(key)),
        `${view.name} merges on a column that is itself a measure`,
      ).toEqual([]);
    }
  });

  /**
   * Every column of a rollup is a sum, so a join matching less than the whole
   * bucket key does not repeat a row — it adds several buckets' measures
   * together under one. Advertising the prefix as the join surface is
   * therefore advertising a wrong number.
   */
  /** @scenario "A pre-aggregated view advertises its whole bucket key as its join keys" */
  it("advertises the whole bucket key as its join keys, not a prefix of it", () => {
    for (const view of aggregating) {
      expect(
        [...view.joinKeys].toSorted(),
        `${view.name} advertises a join on part of its bucket key, which multiplies its measures`,
      ).toEqual([...catalogShapes.grainColumns(view)].toSorted());
    }
  });

  /**
   * The control for the case above: a dataset whose rows are records rather
   * than buckets legitimately advertises a foreign key it is *not* unique on
   * — `evaluations` joins to `traces` on `TraceId`, many to one — and the
   * fanout diagnostic is what tells a caller about that. Without this, the
   * rule above could be read as "join keys are always the grain", which the
   * shipped catalog does not say and must not start saying.
   */
  /** @scenario "A pre-aggregated view advertises its whole bucket key as its join keys" */
  it("leaves a record dataset free to advertise a foreign key it is not unique on", () => {
    const evaluations = pickLwqlViewByName("evaluations")!;
    expect([...evaluations.joinKeys].toSorted()).not.toEqual(
      [...catalogShapes.grainColumns(evaluations)].toSorted(),
    );
  });

  /** @scenario "A pre-aggregated view declares that its rows merge rather than supersede" */
  it("leaves a versioned dataset's version column required, so this is not a blanket exemption", () => {
    const versioned = LWQL_VIEW_CATALOG.filter(
      (view) =>
        !view.dedup.aggregating &&
        view.dedup.strategy !== "none" &&
        !catalogShapes.isPostgresResident(view),
    );
    expect(
      versioned.length,
      "no dataset keeps versions — this case is inspecting nothing",
    ).toBeGreaterThan(0);
    for (const view of versioned) {
      expect(view.dedup.versionColumn, `${view.name}`).toBeDefined();
    }
  });
});

/**
 * The dataset whose engine key and grain come apart.
 */
describe("given the LangWatchQL view catalog when a dataset's source sorts by a column its write path moves", () => {
  const evaluationMetrics = pickLwqlViewByName("evaluation_metrics")!;

  /** @scenario "A view whose sort key moves declares the strategy that deduplicates it" */
  it("deduplicates by the record rather than by the engine's key", () => {
    expect(
      evaluationMetrics.dedup.strategy,
      "evaluation_metrics takes the default strategy, which collapses on a key its source moves",
    ).toBe("in-tuple");
    expect([...catalogShapes.grainColumns(evaluationMetrics)]).toEqual([
      "TenantId",
      "EvaluationId",
    ]);
    expect(
      catalogShapes.grainColumns(evaluationMetrics).length,
      "the grain is the whole sort key, so this dataset needs no strategy of its own",
    ).toBeLessThan(evaluationMetrics.dedup.keyColumns.length);
    expect(evaluationMetrics.dedup.versionColumn).toBe("UpdatedAt");
  });

  /**
   * The control. Pinning a strategy is a claim about one source table, and a
   * catalog that pinned it everywhere would have moved the default instead —
   * paying an unbounded subquery per query on every dataset to fix one. The
   * property, not a name list: every pinned entry must be the shape that
   * needs one — a record grain narrower than the engine's key on a
   * versioned source. A name list would lock the next violation in as
   * "expected".
   */
  /** @scenario "A view whose sort key moves declares the strategy that deduplicates it" */
  it("leaves the datasets whose sort keys hold still on the shipped default or on latest-in-order", () => {
    const pinned = LWQL_VIEW_CATALOG.flatMap((view) =>
      view.dedup.strategy === undefined ? [] : [{ view, strategy: view.dedup.strategy }],
    );
    expect(
      pinned.length,
      "no dataset pins a strategy — this case is inspecting nothing",
    ).toBeGreaterThan(0);
    const narrowerThanKey = (view: (typeof LWQL_VIEW_CATALOG)[number]) =>
      catalogShapes.grainColumns(view).length < view.dedup.keyColumns.length;
    // What each strategy needs of its source (ADR-005, ADR-006, ADR-007); `final` is the
    // shipped default, so pinning it calls for nothing.
    const calledFor: Record<
      LangWatchQLDedupStrategy,
      (view: (typeof pinned)[number]["view"]) => boolean
    > = {
      "in-tuple": narrowerThanKey,
      "latest-in-order": (view) => view.dedup.versionColumn !== undefined,
      none: (view) => !narrowerThanKey(view) && view.dedup.versionColumn === undefined,
      settled: (view) =>
        view.dedup.signColumn !== undefined &&
        (view.dedup.versionColumn !== undefined || view.dedup.aggregating === true),
      final: () => false,
    };
    for (const { view, strategy } of pinned) {
      expect(
        calledFor[strategy](view),
        `${view.name} pins a strategy nothing calls for: in-tuple needs a grain narrower than the key, latest-in-order a version column, none no versions, settled a sign column and a version`,
      ).toBe(true);
      expect(
        view.dedup.aggregating === true && strategy !== "settled",
        `${view.name} aggregates, so its narrow grain is delivered by the GROUP BY render, not a pinned strategy other than settled`,
      ).toBe(false);
    }
  });

  /**
   * The catalog-wide invariant the `grainColumns` doc points at: a grain
   * narrower than the engine's key is a claim plain `FINAL` cannot honour —
   * the engine collapses to its own sort key and nothing narrower, so the
   * view would return extra rows per logical row. Only two shapes can
   * deliver a narrower grain: `in-tuple`, which selects by the grain
   * itself, and an aggregating source, whose view is rendered as a
   * `GROUP BY` over the grain.
   */
  /** @scenario "A view whose sort key moves declares the strategy that deduplicates it" */
  it("requires a grain narrower than the engine's key to name a strategy that can deliver it", () => {
    const narrower = LWQL_VIEW_CATALOG.filter(
      (view) =>
        !catalogShapes.isPostgresResident(view) &&
        catalogShapes.grainColumns(view).length < view.dedup.keyColumns.length,
    );
    expect(
      narrower.length,
      "no dataset narrows its grain — this case is inspecting nothing",
    ).toBeGreaterThan(0);
    // `latest-in-order` keeps one row per whole key; the tenant's row policy fixes the tenant
    // column, so that is one row per grain when the key adds only the tenant column (ADR-006).
    const addsOnlyTheTenant = (view: (typeof narrower)[number]) =>
      view.dedup.keyColumns
        .filter((key) => !catalogShapes.grainColumns(view).includes(key))
        .every((key) => key === (view.tenantColumn ?? TENANT_COLUMN));
    for (const view of narrower) {
      expect(
        view.dedup.strategy === "in-tuple" ||
          view.dedup.strategy === "settled" ||
          view.dedup.aggregating === true ||
          (view.dedup.strategy === "latest-in-order" && addsOnlyTheTenant(view)),
        `${view.name} publishes a grain narrower than its engine's key under plain FINAL, which merges on the whole key and cannot deliver it`,
      ).toBe(true);
    }
  });
});

/**
 * A measure's SQL, which is the one thing about a rollup column that can be wrong without
 * anything noticing: a cast returns a number whatever column it reads, and a fixture whose
 * measures share a value agrees with either reading.
 */
describe("given the LangWatchQL view catalog when a summed measure is declared", () => {
  const summed = LWQL_VIEW_CATALOG.flatMap((view) =>
    view.columns.filter((column) => column.summed).map((column) => ({ view, column })),
  );

  /** @scenario "A summed measure reads the column it is named after" */
  it("reads its own column, so no measure can be labelled as another", () => {
    expect(
      summed.length,
      "no dataset declares a summed measure — this case is inspecting nothing",
    ).toBeGreaterThan(0);

    for (const { view, column } of summed) {
      expect(
        [...column.sourceColumns],
        `${view.name}.${column.name} is a summed measure reading another column, which no cast or type would reveal`,
      ).toEqual([column.name]);
    }
  });

  /** @scenario "A summed measure reads the column it is named after" */
  it("casts it to exactly the type the schema endpoint publishes", () => {
    for (const { view, column } of summed) {
      expect(
        expressionOf(column),
        `${view.name}.${column.name} does not read back as the type it publishes`,
      ).toBe(`to${column.type}(${SOURCE(column.name)})`);
    }
  });

  /**
   * The flag says "the engine stores this as `SimpleAggregateFunction(sum,
   * …)`", which is only true under an `AggregatingMergeTree`. On any other
   * source the cast would be describing an engine that is not underneath it.
   */
  /** @scenario "A summed measure reads the column it is named after" */
  it("appears only on a dataset whose source aggregates", () => {
    for (const { view, column } of summed) {
      expect(
        view.dedup.aggregating,
        `${view.name}.${column.name} is summed, but ${view.sourceTable} does not aggregate`,
      ).toBe(true);
    }
  });

  /**
   * The derivation refuses to be talked out of itself. Both refusals are the
   * same guarantee from two directions: the SQL for a summed measure comes
   * from the column, and there is no way to supply SQL that says otherwise.
   */
  /** @scenario "A summed measure reads the column it is named after" */
  it("refuses a hand-written expression beside the flag", () => {
    expect(() =>
      expressionOf({
        name: "TraceCount",
        type: "UInt64",
        description: "Traces in the bucket.",
        gates: [],
        sourceColumns: ["TraceCount"],
        summed: true,
        expression: (source) => `toUInt64(${source("SpanCount")})`,
      }),
    ).toThrow(/summed measure and also declares an expression/);
  });

  it("refuses a type the merged total cannot be cast to", () => {
    expect(() =>
      expressionOf({
        name: "CostSum",
        type: "Nullable(Float64)",
        description: "Cost of the bucket.",
        gates: [],
        sourceColumns: ["CostSum"],
        summed: true,
      }),
    ).toThrow(/not a plain numeric type/);
  });
});

describe("given the LangWatchQL view catalog when a caller's permissions are turned into the validator's gated set", () => {
  /** @scenario "The gated column set is derived from the data privacy policy, not hand-listed" */
  it("withholds every gated column from a caller holding nothing", () => {
    const gated = catalogShapes.gatedColumns({
      protections: { catalogue: EVERY_CATALOGUE_PERMISSION },
      views: LWQL_VIEW_CATALOG,
    });
    // A column gated only by catalogue permissions (traces.Evaluations) is held by this caller.
    const held = heldLwqlGates({ catalogue: EVERY_CATALOGUE_PERMISSION });
    const everyGatedColumn = [
      ...new Set(
        LWQL_VIEW_CATALOG.flatMap((view) =>
          view.columns
            .filter((column) => column.gates.some((gate) => !held.has(gate)))
            .map((column) => column.name),
        ),
      ),
    ].toSorted();
    expect(gated, "an unresolved permission set withheld less than everything gated").toEqual(
      everyGatedColumn,
    );
  });

  /**
   * Fail-closed is the point: `getUserProtectionsForProject` returns
   * `undefined` flags on the path where the policy resolver is down, and that
   * path must withhold rather than expose.
   */
  /** @scenario "The gated column set is derived from the data privacy policy, not hand-listed" */
  it("treats an absent permission as withheld, not as held", () => {
    const undefinedFlags = catalogShapes.gatedColumns({
      protections: {
        catalogue: EVERY_CATALOGUE_PERMISSION,
        canSeeCapturedInput: undefined,
        canSeeCapturedOutput: null,
        canSeeCosts: undefined,
      },
      views: LWQL_VIEW_CATALOG,
    });
    expect(undefinedFlags.length).toBeGreaterThan(0);
    expect(undefinedFlags).toContain("CapturedInput");
    expect(undefinedFlags).toContain("TotalCost");
  });

  it("withholds nothing from a caller holding every permission", () => {
    expect(
      catalogShapes.gatedColumns({
        protections: {
          catalogue: EVERY_CATALOGUE_PERMISSION,
          canSeeCapturedInput: true,
          canSeeCapturedOutput: true,
          canSeeCosts: true,
        },
        views: LWQL_VIEW_CATALOG,
      }),
    ).toEqual([]);
  });

  /**
   * Cost visibility is a separate permission from content visibility, so a
   * caller who may see costs and not content keeps the cost columns.
   */
  it("separates the cost gate from the content gates", () => {
    const contentOnly = catalogShapes.gatedColumns({
      protections: {
        catalogue: EVERY_CATALOGUE_PERMISSION,
        canSeeCapturedInput: false,
        canSeeCapturedOutput: false,
        canSeeCosts: true,
      },
      views: LWQL_VIEW_CATALOG,
    });
    expect(contentOnly).not.toContain("TotalCost");
    expect(contentOnly).toEqual([...catalogShapes.contentGatedColumns(LWQL_VIEW_CATALOG)]);

    const costOnly = catalogShapes.gatedColumns({
      protections: {
        catalogue: EVERY_CATALOGUE_PERMISSION,
        canSeeCapturedInput: true,
        canSeeCapturedOutput: true,
        canSeeCosts: false,
      },
      views: LWQL_VIEW_CATALOG,
    });
    expect(costOnly).toContain("TotalCost");
    expect(costOnly).not.toContain("CapturedInput");
  });

  /**
   * A dataset can be gated as a whole, and the shipped catalog gates none —
   * pinned here so that gating one is a decision someone made rather than a
   * line that arrived with a copy-pasted entry.
   */
  it("gates no shipped dataset in its entirety", () => {
    for (const view of LWQL_VIEW_CATALOG) {
      expect(view.gates, `${view.name} is gated as a whole`).toEqual([]);
    }
  });

  /**
   * A column requiring two permissions is withheld unless both are held. Written as its own
   * case because "some gate is missing" and "every gate is missing" are easy to swap, and the
   * swap only shows up on a column with more than one.
   */
  it("withholds a column needing two permissions when only one is held", () => {
    const outputOnly = catalogShapes.gatedColumns({
      protections: {
        catalogue: EVERY_CATALOGUE_PERMISSION,
        canSeeCapturedInput: false,
        canSeeCapturedOutput: true,
        canSeeCosts: true,
      },
      views: LWQL_VIEW_CATALOG,
    });
    const bothGates = LWQL_VIEW_CATALOG.flatMap((view) =>
      view.columns.filter(
        (column) => column.gates.includes("input") && column.gates.includes("output"),
      ),
    );
    expect(
      bothGates.length,
      "no column needs two permissions — this case is inspecting nothing",
    ).toBeGreaterThan(0);
    for (const column of bothGates) {
      expect(outputOnly).toContain(column.name);
    }
  });
});

/**
 * Dataset-level gating, exercised on a fixture rather than on the shipped catalog — which
 * gates no dataset, so a case written against it would assert that nothing happens.
 */
describe("given the LangWatchQL view catalog when a dataset is gated as a whole", () => {
  const views = [...LWQL_VIEW_CATALOG, GATED_DATASET];
  const holding = (input: boolean, output: boolean) => ({
    catalogue: EVERY_CATALOGUE_PERMISSION,
    canSeeCapturedInput: input,
    canSeeCapturedOutput: output,
    canSeeCosts: true,
  });

  it("adds the dataset's permissions to every column's own", () => {
    // By name rather than by index, so a column added to the fixture cannot
    // silently shift which shape each assertion exercises.
    const column = (name: string) => {
      const found = GATED_DATASET.columns.find((candidate) => candidate.name === name);
      if (!found) throw new Error(`fixture lost its ${name} column`);
      return found;
    };
    expect(
      catalogShapes.columnGates({
        view: GATED_DATASET,
        column: column("TranscriptId"),
      }),
    ).toEqual(["input"]);
    expect(
      catalogShapes.columnGates({
        view: GATED_DATASET,
        column: column("Spoken"),
      }),
    ).toEqual(["input", "output"]);
  });

  it("leaves a column's gates alone when its dataset is ungated", () => {
    const traces = pickLwqlViewByName("traces")!;
    for (const column of traces.columns) {
      expect(catalogShapes.columnGates({ view: traces, column })).toBe(column.gates);
    }
  });

  const WITH_GATED_DATASET = { ...LWQL_CATALOG, [GATED_DATASET.name]: LWQL_CATALOG.traces };

  it("hides the dataset from a caller who lacks its permission", () => {
    expect(
      catalogShapes
        .visibleViews({
          protections: holding(false, true),
          views,
          catalog: WITH_GATED_DATASET,
        })
        .map((view) => view.name),
    ).not.toContain(GATED_DATASET.name);
  });

  it("shows it to a caller who holds it, so the case above is about the permission", () => {
    expect(
      catalogShapes
        .visibleViews({ protections: holding(true, true), views, catalog: WITH_GATED_DATASET })
        .map((view) => view.name),
    ).toContain(GATED_DATASET.name);
  });

  it("leaves every other dataset visible", () => {
    expect(
      catalogShapes
        .visibleViews({ protections: holding(false, false), views, catalog: WITH_GATED_DATASET })
        .map((view) => view.name),
    ).toEqual(LWQL_VIEW_CATALOG.map((view) => view.name));
  });

  /**
   * The half that keeps the schema endpoint and the validator agreeing: a
   * dataset the endpoint hides has every column in the withheld set, so
   * naming one is refused rather than silently answered.
   */
  it("withholds every column of the hidden dataset", () => {
    const withheld = catalogShapes.gatedColumns({
      protections: holding(false, true),
      views,
    });
    for (const column of GATED_DATASET.columns) {
      expect(withheld, `${column.name} is readable in a hidden dataset`).toContain(column.name);
    }
  });

  it("withholds none of them from a caller holding the dataset's permission", () => {
    expect(catalogShapes.gatedColumns({ protections: holding(true, true), views })).toEqual([]);
  });
});

describe("given the trace views online evaluations filter on", () => {
  const TRACE_VIEWS = ["traces", "trace_metrics"] as const;

  /** @scenario "Evaluations needs evaluations:view on every view that exposes it" */
  it("exposes ToolNames, ConversationEnded and Evaluations on both", () => {
    for (const name of TRACE_VIEWS) {
      const columns = pickLwqlViewByName(name)?.columns.map((column) => column.name);
      expect(columns, name).toEqual(
        expect.arrayContaining(["ToolNames", "ConversationEnded", "Evaluations"]),
      );
    }
  });

  /** @scenario "Evaluations needs evaluations:view on every view that exposes it" */
  it("withholds Evaluations, and only it, from a caller without evaluations:view", () => {
    const withheld = catalogShapes.gatedColumns({
      protections: { catalogue: catalogueWithout("evaluations:view") },
      views: LWQL_VIEW_CATALOG.filter((view) =>
        (TRACE_VIEWS as readonly string[]).includes(view.name),
      ),
    });
    const held = catalogShapes.gatedColumns({
      protections: { catalogue: EVERY_CATALOGUE_PERMISSION, canSeeCosts: true },
      views: LWQL_VIEW_CATALOG,
    });

    expect(withheld).toContain("Evaluations");
    expect(withheld).not.toContain("ToolNames");
    expect(withheld).not.toContain("ConversationEnded");
    expect(held).not.toContain("Evaluations");
  });
});
