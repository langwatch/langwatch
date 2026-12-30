/** Spec: modules/automation/specs/trigger-query-migration.feature (the runtime guard). */
import { triggerConditionSource, type TriggerQueryMigration } from "@langwatch/automation-contract";
import { describe, expect, it } from "vitest";

import { tracesRowsPlan } from "../../__tests__/testing.ts";
import { triggerMatchPathFor } from "../trigger-match-path.rules.ts";

const adoptedOn = (filterQuery: string): TriggerQueryMigration => ({
  version: 1,
  status: "adopted",
  reason: null,
  field: null,
  checkedAt: 0,
  source: triggerConditionSource({ filterQuery, filters: {} }),
});

const migrated = (filterQuery: string) => ({
  query: "SELECT TraceId FROM traces WHERE TotalCost > 0.5",
  matchPlan: tracesRowsPlan("cost:>0.5"),
  filters: {},
  filterQuery,
  queryMigration: adoptedOn("cost:>0.5"),
});

describe("triggerMatchPathFor", () => {
  describe("given a trace automation adopted on the filter query cost:>0.5", () => {
    it("matches by its plan while its filter query is still the one it was adopted on", () => {
      expect(
        triggerMatchPathFor({ trigger: migrated("cost:>0.5"), queryFlagOn: true }),
      ).toMatchObject({ kind: "plan" });
    });

    /** @scenario "A migrated statement whose filter changed since runs on the old path" */
    it("matches on its old path once an older release changed the filter query alone", () => {
      expect(triggerMatchPathFor({ trigger: migrated("cost:>1"), queryFlagOn: true })).toEqual({
        kind: "legacy",
      });
    });

    it("matches on its old path while the flag is off", () => {
      expect(triggerMatchPathFor({ trigger: migrated("cost:>0.5"), queryFlagOn: false })).toEqual({
        kind: "legacy",
      });
    });
  });
});
