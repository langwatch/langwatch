/**
 * ADR-272, "The typed builder": a CTE or union arm built under another scope, a SETTINGS clause
 * under braids, an id bound outside a joined read's WHERE, the elections of sides a join fills
 * with defaults, and a descriptor not declaring its time column stable per key.
 * @see specs/clickhouse/typed-query-builder.feature
 */
import {
  type CompiledWhere,
  honourSpanBraids,
  sealAuthorization,
  SPAN_BRAID_PERMISSION,
} from "@langwatch/authorization";
import { describe, expect, it } from "vitest";

import { boundRows } from "../bound-rows.ts";
import { column, param } from "../expression.ts";
import { fn } from "../functions.ts";
import { clickhouseRead } from "../read.ts";
import { tenantScope } from "../scope.ts";
import { defineClickHouseTable } from "../table.ts";

const NOW = 1_800_000_000_000;

const summaries = defineClickHouseTable({
  name: "trace_summaries",
  tenantColumn: "TenantId",
  timeColumn: "OccurredAt",
  timeColumnStable: true,
  versionColumn: "UpdatedAt",
  sortKey: ["TenantId", "TraceId"],
  columns: {
    TenantId: column.string(),
    TraceId: column.string(),
    OccurredAt: column.dateTime64({ precision: 3 }),
    UpdatedAt: column.dateTime64({ precision: 3 }),
  },
});

const spans = defineClickHouseTable({
  name: "stored_spans",
  tenantColumn: "TenantId",
  timeColumn: "StartTime",
  versionColumn: "UpdatedAt",
  sortKey: ["TenantId", "TraceId", "SpanId"],
  columns: {
    TenantId: column.string(),
    TraceId: column.string(),
    SpanId: column.string(),
    StartTime: column.dateTime64({ precision: 9 }),
    UpdatedAt: column.dateTime64({ precision: 3 }),
  },
});

/** trace_analytics' OccurredAt is a fold's min over business time: it is not declared stable. */
const analytics = defineClickHouseTable({
  name: "trace_analytics",
  tenantColumn: "TenantId",
  timeColumn: "OccurredAt",
  versionColumn: "UpdatedAt",
  sortKey: ["TenantId", "TraceId"],
  columns: {
    TenantId: column.string(),
    TraceId: column.string(),
    OccurredAt: column.dateTime64({ precision: 3 }),
    UpdatedAt: column.dateTime64({ precision: 3 }),
  },
});

const WEB: CompiledWhere = {
  version: 1,
  tree: { kind: "attributeEquals", on: "span", key: "orchestrator", value: "web" },
};
const braidedProof = () =>
  tenantScope.fromProof({
    authorization: honourSpanBraids({
      authorization: sealAuthorization({
        actor: { type: "user", id: "ana" },
        principal: { type: "user", id: "ana" },
        scope: { organizationId: "org_acme" },
        grants: [
          { projectId: "proj_a", permissions: ["traces:view"], via: [], kind: "own" },
          {
            projectId: "proj_b",
            permissions: [SPAN_BRAID_PERMISSION],
            via: ["grant_owner"],
            kind: "shared",
            condition: {
              type: "span",
              where: "compiled",
              compiledWhere: WEB,
              from: 0,
              until: null,
            },
          },
        ],
        expiresAt: NOW + 30_000,
        purpose: { kind: "route", route: "traces.get" },
      }),
    }),
    reads: "spans",
    now: () => NOW,
  });

const single = tenantScope.single({ tenantId: "proj_a" });
const other = tenantScope.single({ tenantId: "proj_b" });

/** The refusal a build throws, by code and violation kind, never by message. */
function refusalOf(build: () => unknown): { code: unknown; kind: unknown } {
  try {
    build();
  } catch (error: unknown) {
    if (typeof error === "object" && error !== null && "code" in error && "violation" in error) {
      const { violation } = error;
      const kind =
        typeof violation === "object" && violation !== null && "kind" in violation
          ? violation.kind
          : undefined;
      return { code: error.code, kind };
    }
    throw error;
  }
  throw new Error("expected the builder to refuse");
}

const FOREIGN_SCOPE = { code: "store_query_builder", kind: "foreign-scope" };

describe("given a read under one tenant's scope", () => {
  describe("when its common table expression is built under another tenant's scope", () => {
    /** @scenario "A common table expression and a UNION ALL arm inherit the read's scope" */
    it("refuses it as a foreign scope", () => {
      expect(
        refusalOf(() =>
          clickhouseRead({ scope: single })
            .from(spans)
            .with("costly", () =>
              clickhouseRead({ scope: other })
                .from(summaries)
                .select({ TraceId: summaries.TraceId }),
            ),
        ),
      ).toEqual(FOREIGN_SCOPE);
    });
  });

  describe("when its UNION ALL arm is built under another tenant's scope", () => {
    /** @scenario "A common table expression and a UNION ALL arm inherit the read's scope" */
    it("refuses it as a foreign scope", () => {
      expect(
        refusalOf(() =>
          clickhouseRead({ scope: single })
            .from(summaries)
            .select({ TraceId: summaries.TraceId })
            .unionAll(() =>
              clickhouseRead({ scope: other })
                .from(summaries)
                .select({ TraceId: summaries.TraceId }),
            ),
        ),
      ).toEqual(FOREIGN_SCOPE);
    });
  });
});

describe("given a proof carrying braids", () => {
  const SETTINGS_UNDER_BRAIDS = { code: "store_statement_scope", kind: "settings-under-braids" };

  describe("when the braided read sets its own SETTINGS clause", () => {
    /** @scenario "A braided read refuses a SETTINGS clause anywhere in its statement" */
    it("refuses it, as the fence does", () => {
      const scope = braidedProof();
      expect(
        refusalOf(() =>
          clickhouseRead({ scope })
            .from(spans)
            .braided()
            .select({ SpanId: spans.SpanId })
            .settings({ max_execution_time: 600 })
            .build(),
        ),
      ).toEqual(SETTINGS_UNDER_BRAIDS);
    });
  });

  describe("when a derived read inside the braided read sets one", () => {
    /** @scenario "A braided read refuses a SETTINGS clause anywhere in its statement" */
    it("refuses it too", () => {
      const scope = braidedProof();
      const sampled = clickhouseRead({ scope })
        .from(spans)
        .braided()
        .select({ SpanId: spans.SpanId })
        .settings({ max_threads: 2 })
        .as("sampled");
      expect(
        refusalOf(() =>
          clickhouseRead({ scope }).from(sampled).select({ SpanId: sampled.SpanId }).build(),
        ),
      ).toEqual(SETTINGS_UNDER_BRAIDS);
    });
  });

  describe("when the braided read sets none", () => {
    /** @scenario "A braided read refuses a SETTINGS clause anywhere in its statement" */
    it("builds, its expiry on the statement", () => {
      const statement = clickhouseRead({ scope: braidedProof() })
        .from(spans)
        .braided()
        .select({ SpanId: spans.SpanId })
        .build();

      expect(statement.sql).not.toMatch(/SETTINGS/);
      expect(statement.expiresAt).toBe(NOW + 30_000);
    });
  });
});

describe("given a joined read", () => {
  const ID_BOUND_IN_JOIN = { code: "store_query_builder", kind: "id-bound-in-join" };

  describe("when an id bound is written in the ON condition", () => {
    /** @scenario "An id bound anywhere in a joined read is refused" */
    it("refuses it", () => {
      expect(
        refusalOf(() =>
          clickhouseRead({ scope: single })
            .from(summaries)
            .innerJoin(spans, ({ and, eq, idBound }) =>
              and(eq(spans.TraceId, summaries.TraceId), idBound(spans.TraceId, "t1")),
            )
            .select({ SpanId: spans.SpanId })
            .build(),
        ),
      ).toEqual(ID_BOUND_IN_JOIN);
    });
  });

  describe("when an id bound is written in the selection", () => {
    /** @scenario "An id bound anywhere in a joined read is refused" */
    it("refuses it", () => {
      expect(
        refusalOf(() =>
          clickhouseRead({ scope: single })
            .from(summaries)
            .innerJoin(spans, ({ eq }) => eq(spans.TraceId, summaries.TraceId))
            .select(({ idBound }) => ({ held: idBound(spans.TraceId, "t1") }))
            .build(),
        ),
      ).toEqual(ID_BOUND_IN_JOIN);
    });
  });

  describe("when an id bound is written inside a function call in the selection", () => {
    /** @scenario "An id bound anywhere in a joined read is refused" */
    it("refuses it", () => {
      expect(
        refusalOf(() =>
          clickhouseRead({ scope: single })
            .from(summaries)
            .innerJoin(spans, ({ eq }) => eq(spans.TraceId, summaries.TraceId))
            .select(({ idBound }) => ({ held: fn.countIf(idBound(spans.TraceId, "t1")) }))
            .build(),
        ),
      ).toEqual(ID_BOUND_IN_JOIN);
    });
  });

  describe("when an id bound is written in HAVING", () => {
    /** @scenario "An id bound anywhere in a joined read is refused" */
    it("refuses it", () => {
      expect(
        refusalOf(() =>
          clickhouseRead({ scope: single })
            .from(summaries)
            .innerJoin(spans, ({ eq }) => eq(spans.TraceId, summaries.TraceId))
            .select({ TraceId: summaries.TraceId })
            .groupBy(summaries.TraceId)
            .having(({ idBound }) => idBound(spans.TraceId, "t1"))
            .build(),
        ),
      ).toEqual(ID_BOUND_IN_JOIN);
    });
  });
});

describe("given a latest-version side a join may fill with defaults", () => {
  describe("when the right side of a LEFT join is filtered on its keys and time column", () => {
    /** @scenario "An outer filter never narrows the election of a side a join fills with defaults" */
    it("elects over every version of that side, the filter only in the outer WHERE", () => {
      const { sql } = clickhouseRead({ scope: single })
        .from(summaries)
        .leftJoin(spans, ({ eq }) => eq(spans.TraceId, summaries.TraceId), {
          latestVersion: true,
        })
        .select({ TraceId: summaries.TraceId })
        .where(({ and, eq, lt }) =>
          and(eq(spans.SpanId, ""), lt(spans.StartTime, param.epochMs(NOW))),
        )
        .build();

      expect(sql).toContain(
        "IN (SELECT TenantId, TraceId, SpanId, max(UpdatedAt) FROM stored_spans WHERE " +
          "TenantId = {tenantId:String} GROUP BY TenantId, TraceId, SpanId)",
      );
      expect(sql).toMatch(/ WHERE \(stored_spans\.SpanId = .* AND stored_spans\.StartTime < /);
    });
  });

  describe("when the same side is inner-joined", () => {
    /** @scenario "An outer filter never narrows the election of a side a join fills with defaults" */
    it("still repeats the key filter in the election", () => {
      const { sql } = clickhouseRead({ scope: single })
        .from(summaries)
        .innerJoin(spans, ({ eq }) => eq(spans.TraceId, summaries.TraceId), {
          latestVersion: true,
        })
        .select({ TraceId: summaries.TraceId })
        .where(({ eq }) => eq(spans.SpanId, "s1"))
        .build();

      expect(sql).toMatch(/FROM stored_spans WHERE TenantId = \{tenantId:String\} AND SpanId = /);
    });
  });

  describe("when a read holding a FULL join elects its FROM side", () => {
    /** @scenario "An outer filter never narrows the election of a side a join fills with defaults" */
    it("elects over every version of the FROM side", () => {
      const { sql } = clickhouseRead({ scope: single })
        .from(summaries)
        .fullJoin(spans, ({ eq }) => eq(spans.TraceId, summaries.TraceId))
        .latestVersion()
        .select({ TraceId: summaries.TraceId })
        .where(({ eq }) => eq(summaries.TraceId, ""))
        .build();

      expect(sql).toContain(
        "IN (SELECT TenantId, TraceId, max(UpdatedAt) FROM trace_summaries WHERE " +
          "TenantId = {tenantId:String} GROUP BY TenantId, TraceId)",
      );
    });
  });
});

describe("given bound rows joined to two tenant tables", () => {
  describe("when the read is built", () => {
    /** @scenario "Each joined tenant table matches the tenant of an earlier side no join leaves unmatched" */
    it("matches the second tenant table's tenant to the first's", () => {
      const scope = tenantScope.set({ tenantIds: ["proj_a", "proj_b"] });
      const ids = boundRows({ name: "ids", arrays: { TraceId: param.strings(["t0"]) } });
      const wanted = clickhouseRead({ scope })
        .from(ids)
        .select({ TraceId: ids.TraceId })
        .as("wanted");
      const { sql } = clickhouseRead({ scope })
        .from(wanted)
        .innerJoin(summaries, ({ eq }) => eq(summaries.TraceId, wanted.TraceId))
        .innerJoin(spans, ({ eq }) => eq(spans.TraceId, wanted.TraceId))
        .select({ SpanId: spans.SpanId })
        .build();

      expect(sql).toMatch(/AS trace_summaries ON trace_summaries\.TraceId = wanted\.TraceId /);
      expect(sql).toContain(
        "AS stored_spans ON trace_summaries.TenantId = stored_spans.TenantId AND ",
      );
    });
  });
});

describe("given bound rows LEFT joined to summaries and then joined to spans", () => {
  const chained = (scope: ReturnType<typeof tenantScope.set> | typeof single) => {
    const ids = boundRows({ name: "ids", arrays: { TraceId: param.strings(["t0"]) } });
    const wanted = clickhouseRead({ scope })
      .from(ids)
      .select({ TraceId: ids.TraceId })
      .as("wanted");
    return () =>
      clickhouseRead({ scope })
        .from(wanted)
        .leftJoin(summaries, ({ eq }) => eq(summaries.TraceId, wanted.TraceId))
        .innerJoin(spans, ({ eq }) => eq(spans.TraceId, wanted.TraceId))
        .select({ SpanId: spans.SpanId })
        .build();
  };

  describe("when built under two tenants", () => {
    /** @scenario "A join whose only earlier tenant sides may be unmatched is refused under several tenants" */
    it("refuses it, the summary's tenant being empty where no summary matched", () => {
      const scope = tenantScope.set({ tenantIds: ["proj_a", "proj_b"] });

      expect(refusalOf(chained(scope))).toEqual({
        code: "store_query_builder",
        kind: "unanchored-tenant-join",
      });
    });
  });

  describe("when built under one tenant", () => {
    /** @scenario "A join whose only earlier tenant sides may be unmatched is refused under several tenants" */
    it("matches the spans with the scope's tenant, never with the summary's", () => {
      const { sql, params } = chained(single)();

      expect(sql).toMatch(/AS stored_spans ON \{(v\d+):String\} = stored_spans\.TenantId AND /);
      const slot = /AS stored_spans ON \{(v\d+):String\}/.exec(sql)?.[1] ?? "";
      expect(params[slot]).toBe("proj_a");
    });
  });
});

describe("given a FULL join followed by a join on its second side", () => {
  describe("when the read is built", () => {
    /** @scenario "Each joined tenant table matches the tenant of an earlier side no join leaves unmatched" */
    it("matches the first earlier tenant that is not empty", () => {
      const { sql } = clickhouseRead({ scope: single })
        .from(summaries)
        .fullJoin(analytics, ({ eq }) => eq(analytics.TraceId, summaries.TraceId))
        .leftJoin(spans, ({ eq }) => eq(spans.TraceId, analytics.TraceId))
        .select({ SpanId: spans.SpanId })
        .build();

      expect(sql).toContain(
        "AS stored_spans ON multiIf(trace_summaries.TenantId != '', trace_summaries.TenantId, " +
          "trace_analytics.TenantId) = stored_spans.TenantId AND ",
      );
    });
  });

  describe("when a derived read holding it selects its FROM side's tenant", () => {
    /** @scenario "Each joined tenant table matches the tenant of an earlier side no join leaves unmatched" */
    it("does not join it, its tenant being empty on the rows only the second side has", () => {
      const derived = clickhouseRead({ scope: single })
        .from(summaries)
        .fullJoin(analytics, ({ eq }) => eq(analytics.TraceId, summaries.TraceId))
        .select({ TenantId: summaries.TenantId, TraceId: analytics.TraceId })
        .as("pairs");

      expect(
        refusalOf(() =>
          clickhouseRead({ scope: single })
            .from(spans)
            .innerJoin(derived, ({ eq }) => eq(derived.TraceId, spans.TraceId)),
        ).kind,
      ).toBe("unjoinable");
    });
  });
});

describe("given a descriptor that does not declare its time column stable per key", () => {
  describe("when a latest-version read filters on that time column", () => {
    /** @scenario "A time column not declared stable stays out of the election" */
    it("bounds the outer read only, the election over every version of the key", () => {
      const { sql } = clickhouseRead({ scope: single })
        .from(analytics)
        .latestVersion()
        .select({ TraceId: analytics.TraceId })
        .where(({ eq }) => eq(analytics.TraceId, "t1"))
        .where(({ gte }) => gte(analytics.OccurredAt, param.epochMs(NOW)))
        .build();

      expect(sql).toMatch(
        /FROM trace_analytics WHERE TenantId = \{tenantId:String\} AND TraceId = \{v\d+:String\} GROUP BY/,
      );
      expect(sql.match(/OccurredAt >= /g)).toHaveLength(1);
    });
  });

  describe("when a latest-version read holds an id bound on a sort-key column", () => {
    /** @scenario "A time column not declared stable stays out of the election" */
    it("leaves the id bound, a range on the time column, out of the election", () => {
      const { sql } = clickhouseRead({ scope: single })
        .from(analytics)
        .latestVersion()
        .select({ TraceId: analytics.TraceId })
        .where(({ idBound }) => idBound(analytics.TraceId, "t1"))
        .build();

      expect(sql.split("{{idBound:trace_analytics.TraceId:").length - 1).toBe(1);
      expect(sql).toContain(
        "FROM trace_analytics WHERE TenantId = {tenantId:String} GROUP BY TenantId, TraceId)",
      );
    });
  });

  describe("when one AND holds a key filter and an id bound on that key", () => {
    /** @scenario "A time column not declared stable stays out of the election" */
    it("repeats the key filter in the election and leaves the id bound out, as two wheres do", () => {
      const { sql } = clickhouseRead({ scope: single })
        .from(analytics)
        .latestVersion()
        .select({ TraceId: analytics.TraceId })
        .where(({ and, eq, idBound }) =>
          and(eq(analytics.TraceId, "t1"), idBound(analytics.TraceId, "t1")),
        )
        .build();

      expect(sql).toMatch(
        /FROM trace_analytics WHERE TenantId = \{tenantId:String\} AND TraceId = \{v\d+:String\} GROUP BY TenantId, TraceId\)/,
      );
      expect(sql.split("{{idBound:trace_analytics.TraceId:").length - 1).toBe(1);
    });
  });

  describe("when the election is asked to repeat that time column", () => {
    /** @scenario "A time column not declared stable stays out of the election" */
    it("refuses the repeat, which would bring the time filter back into the election", () => {
      expect(
        refusalOf(() =>
          clickhouseRead({ scope: single })
            .from(analytics)
            .latestVersion({ repeat: [analytics.OccurredAt] }),
        ).kind,
      ).toBe("repeat-of-moving-time-column");
    });
  });
});

describe("given a descriptor declaring its time column stable per key", () => {
  describe("when a latest-version read filters on the time column and holds an id bound", () => {
    /** @scenario "A time column not declared stable stays out of the election" */
    it("repeats both in the election", () => {
      const { sql } = clickhouseRead({ scope: single })
        .from(summaries)
        .latestVersion()
        .select({ TraceId: summaries.TraceId })
        .where(({ gte }) => gte(summaries.OccurredAt, param.epochMs(NOW)))
        .where(({ idBound }) => idBound(summaries.TraceId, "t1"))
        .build();

      expect(sql.match(/OccurredAt >= /g)).toHaveLength(2);
      expect(sql.split("{{idBound:trace_summaries.TraceId:").length - 1).toBe(2);
    });
  });
});
