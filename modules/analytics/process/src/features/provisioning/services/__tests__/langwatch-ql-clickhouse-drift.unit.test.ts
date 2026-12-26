/**
 * @vitest-environment node
 * A floored twin is drift when it lacks a column of the view it is cut from.
 * @see specs/lwql/dedup-floor.feature
 * @see modules/analytics/adrs/005-evaluation-metrics-dedup-floor.md
 */
import { describe, expect, it } from "vitest";

import { flooredViewName } from "../../../../rules/lwql-dedup-floor.rules.ts";
import { unjoinedViewName } from "../../../../rules/lwql-unused-join.rules.ts";
import {
  LWQL_VIEW_CATALOG,
  pickLwqlViewByName,
} from "../../../../rules/lwql-view-catalog.rules.ts";
import { LangWatchQLClickHouseDriftService } from "../langwatch-ql-clickhouse-drift.service.ts";

const drift = LangWatchQLClickHouseDriftService.create();
const VIEW = "evaluation_metrics";
const TWIN = flooredViewName(VIEW);
const COLUMNS = (pickLwqlViewByName(VIEW)?.columns ?? []).map((column) => column.name);
const OLDER_COLUMNS = COLUMNS.slice(0, -1);

const rebuilt = (columns: Record<string, readonly string[]>) =>
  drift.relationsToRebuild({
    relations: [VIEW, TWIN],
    found: { relations: [VIEW, TWIN], comments: {}, columns },
    engineTables: [],
    currentComment: "current",
  });

describe("given a floored twin beside its view", () => {
  /** @scenario "A floored twin missing a column of its view is rebuilt" */
  it("rebuilds the twin when ClickHouse reports it lacking one of the view's columns", () => {
    expect(rebuilt({ [VIEW]: COLUMNS, [TWIN]: OLDER_COLUMNS })).toEqual([TWIN]);
  });

  /** @scenario "A floored twin missing a column of its view is rebuilt" */
  it("judges a twin with no column data by its view's, as ClickHouse lists none for it", () => {
    expect(rebuilt({ [VIEW]: OLDER_COLUMNS })).toEqual([VIEW, TWIN]);
  });

  /** @scenario "A floored twin missing a column of its view is rebuilt" */
  it("leaves a twin alone when its view holds every catalog column", () => {
    expect(COLUMNS.length).toBeGreaterThan(1);
    expect(rebuilt({ [VIEW]: COLUMNS })).toEqual([]);
  });
});

describe("given an unjoined twin beside its view", () => {
  const JOINED = "coding_session_events";
  const UNJOINED = unjoinedViewName(JOINED);
  const viewColumns = (pickLwqlViewByName(JOINED)?.columns ?? []).map((column) => column.name);
  const unjoinedColumns = viewColumns.filter((name) => name !== "Attributes");
  const drifted = ({
    present = [JOINED, UNJOINED],
    twin = unjoinedColumns,
  }: {
    present?: readonly string[];
    twin?: readonly string[];
  }) =>
    drift.relationsToRebuild({
      relations: [JOINED, UNJOINED],
      found: {
        relations: present,
        comments: {},
        columns: { [JOINED]: viewColumns, [UNJOINED]: twin },
      },
      engineTables: [],
      currentComment: "current",
    });

  /** @scenario "An unjoined twin is judged by its own columns" */
  it("leaves the twin alone without the joined columns", () => {
    expect(viewColumns).toContain("Attributes");
    expect(drifted({})).toEqual([]);
  });

  /** @scenario "An unjoined twin is judged by its own columns" */
  it("names the twin when it is missing or lacks another column, and rebuilds its view with it", () => {
    expect(drifted({ present: [JOINED] })).toEqual([UNJOINED]);
    expect(drifted({ twin: unjoinedColumns.slice(1) })).toEqual([UNJOINED]);
    expect(drift.driftedViews({ only: [UNJOINED] }).views.map(({ name }) => name)).toEqual([
      JOINED,
    ]);
  });
});

describe("given a pushed server, which holds no view over a PostgreSQL engine table", () => {
  const resident = LWQL_VIEW_CATALOG.find((view) => view.postgres !== undefined);
  const catalog = LWQL_VIEW_CATALOG.filter((view) => view.postgres === undefined);

  it("rebuilds neither that view nor its engine table when the view is named as drifted", () => {
    expect(resident).toBeDefined();
    const named = [resident?.name ?? "", resident?.sourceTable ?? ""];

    const { engineTables, views } = drift.driftedViews({ only: named, catalog });

    expect(engineTables).toEqual([]);
    expect(views.map((view) => view.name)).not.toContain(resident?.name);
  });
});
