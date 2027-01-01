/**
 * A placement's PostgreSQL login: the role of the placement admits, through every scoped copy, the
 * rows of the organizations stored with that placement's label and of no other.
 * @see specs/lwql/isolation.feature
 * @vitest-environment node
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { postgresTenantSeedStatements } from "../../../../langwatch-ql/__tests__/lwql-clickhouse-harness.ts";
import { LWQL_PROJECT_KEYS_VIEW } from "../../rules/lwql-scoped-view.rules.ts";
import {
  canon,
  createPlacementLogin,
  ORG_A,
  ORG_B,
  PROJECT_A,
  PROJECT_B,
  provisioning,
  q,
  READER_A,
  type Row,
  type RowsByView,
  SCHEMA,
  SCOPED,
  type ScopeHarness,
  setPlacement,
  SHARED_READER,
  startScopeHarness,
  VIEW_NAMES,
} from "./langwatch-ql-postgres-reader-scope.fixtures.ts";

const PLACEMENT = "placement_scope1";
const OTHER_PLACEMENT = "placement_scope2";
const LOGIN = "reader_placement";
const OTHER_LOGIN = "reader_other_placement";
const PROJECT_OUTSIDE = "tenant-outside";
const INSIDE: readonly string[] = [ORG_A, ORG_B];

describe("given two organizations on a placement and a third elsewhere", () => {
  let harness: ScopeHarness;
  let readerABefore: RowsByView;
  let shared: RowsByView;
  let placed: RowsByView;
  let other: RowsByView;
  let readerA: RowsByView;
  let organizations: Record<string, string>;

  const keysSeenBy = async (user: string): Promise<string[]> => {
    const list = await harness.runAs({
      user,
      sql:
        `SELECT coalesce(string_agg("TenantId", ',' ORDER BY "TenantId"), '') ` +
        `FROM ${q(SCOPED)}.${q(LWQL_PROJECT_KEYS_VIEW)}`,
    });
    return list === "" ? [] : list.split(",");
  };

  beforeAll(async () => {
    harness = await startScopeHarness();
    await harness.applyAll([
      ...postgresTenantSeedStatements({ tenantId: PROJECT_OUTSIDE }),
      ...provisioning.postgresProjectKeysStatements({ schema: SCHEMA }),
    ]);
    readerABefore = await harness.readAllViews({ user: READER_A, schema: SCOPED });
    await setPlacement({ harness, organizationIds: INSIDE, placementId: PLACEMENT });
    await createPlacementLogin({ harness, login: LOGIN, placementId: PLACEMENT });
    await createPlacementLogin({ harness, login: OTHER_LOGIN, placementId: OTHER_PLACEMENT });
    [shared, placed, other, readerA, organizations] = await Promise.all([
      harness.readAllViews({ user: SHARED_READER, schema: SCHEMA }),
      harness.readAllViews({ user: LOGIN, schema: SCOPED }),
      harness.readAllViews({ user: OTHER_LOGIN, schema: SCOPED }),
      harness.readAllViews({ user: READER_A, schema: SCOPED }),
      harness.projectOrganizations(),
    ]);
  }, 600_000);

  afterAll(async () => {
    await harness?.stop();
  });

  describe("when each login reads every scoped copy directly", () => {
    /** @scenario "A placement's PostgreSQL login sees the organisations on it and no other" */
    it.each(VIEW_NAMES)("%s: the placement's login sees both organizations alone", (view) => {
      const rows = shared[view] as Row[];
      const inside = rows.filter((row) => INSIDE.includes(organizations[row.TenantId] ?? ""));
      const tenants = new Set((placed[view] as Row[]).map((row) => row.TenantId));

      expect(
        rows.some((row) => row.TenantId === PROJECT_OUTSIDE),
        "the third organization has a row to leak",
      ).toBe(true);
      expect(canon(placed[view] as Row[])).toEqual(canon(inside));
      expect([...tenants].toSorted()).toEqual([PROJECT_A, PROJECT_B]);
    });

    /** @scenario "A placement's PostgreSQL login sees the organisations on it and no other" */
    it("shows a login of another placement no row", () => {
      expect(VIEW_NAMES.filter((view) => (other[view] as Row[]).length > 0)).toEqual([]);
    });

    /** @scenario "A placement's PostgreSQL login sees the organisations on it and no other" */
    it("shows a login of one organization what it saw before the label", () => {
      const rowsOf = (views: RowsByView) => VIEW_NAMES.map((view) => canon(views[view] as Row[]));

      expect(rowsOf(readerA)).toEqual(rowsOf(readerABefore));
      expect(rowsOf(readerA).flat().length).toBeGreaterThan(0);
    });

    /** @scenario "A placement's PostgreSQL login sees the organisations on it and no other" */
    it("resolves the key hashes of both organizations' projects alone", async () => {
      expect(await keysSeenBy(LOGIN)).toEqual([PROJECT_A, PROJECT_B]);
      expect(await keysSeenBy(OTHER_LOGIN)).toEqual([]);
      expect(await keysSeenBy(READER_A)).toEqual([PROJECT_A]);
    });
  });

  describe("when an organization's label is taken away and put back", () => {
    /** @scenario "Joining or leaving a placement counts on the next query" */
    it("counts on the login's next query, and never for the organization's own login", async () => {
      await setPlacement({ harness, organizationIds: [ORG_A], placementId: null });
      const without = await Promise.all([LOGIN, READER_A].map(keysSeenBy));
      await setPlacement({ harness, organizationIds: [ORG_A], placementId: PLACEMENT });

      expect(without).toEqual([[PROJECT_B], [PROJECT_A]]);
      expect(await keysSeenBy(LOGIN)).toEqual([PROJECT_A, PROJECT_B]);
    });
  });
});
