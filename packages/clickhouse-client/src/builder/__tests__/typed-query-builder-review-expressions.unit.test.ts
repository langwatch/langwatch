/**
 * Review fixes in the expression layer: an empty OR matches nothing, a condition used as an
 * operand keeps its brackets, NULL is never a bound value, a date tests membership whatever its
 * precision, a plain number in arithmetic binds by its own value, and a map literal binds as a Map.
 * @see specs/clickhouse/typed-query-builder.feature
 */
import { describe, expect, expectTypeOf, it } from "vitest";

import { column, cond, type ValueOfExpression } from "../expression.ts";
import { fn } from "../functions.ts";
import { QueryBuilderError, type QueryBuilderViolation } from "../query-builder-error.ts";
import { clickhouseRead } from "../read.ts";
import { tenantScope } from "../scope.ts";
import { defineClickHouseTable } from "../table.ts";

const probes = defineClickHouseTable({
  name: "probe_rows",
  tenantColumn: "TenantId",
  sortKey: ["TenantId", "Id"],
  columns: {
    TenantId: column.string(),
    Id: column.string(),
    A: column.uint8(),
    B: column.uint8(),
    Flag: column.bool(),
    Parent: column.nullable(column.string()),
    Cost: column.nullable(column.float64()),
    At: column.dateTime(),
    At64: column.dateTime64({ precision: 3 }),
    At9: column.dateTime64({ precision: 9 }),
  },
});

const single = tenantScope.single({ tenantId: "proj_a" });
const HEAD = "SELECT Id FROM probe_rows WHERE TenantId = {tenantId:String}";

function violationOf(build: () => unknown): QueryBuilderViolation | undefined {
  try {
    build();
  } catch (error) {
    if (error instanceof QueryBuilderError) return error.violation;
    throw error;
  }
  return undefined;
}

const read = () => clickhouseRead({ scope: single }).from(probes).select({ Id: probes.Id });

describe("given the expression layer of the typed builder", () => {
  describe("when an OR holds no terms", () => {
    it("renders false, so an empty list of alternatives matches no row", () => {
      const ids: string[] = [];
      const built = read()
        .where(({ or, eq }) => or(...ids.map((id) => eq(probes.Id, id))))
        .build();
      expect(built.sql).toBe(`${HEAD} AND 0`);
    });

    it("keeps an empty AND true", () => {
      const built = read()
        .where(({ and }) => and())
        .build();
      expect(built.sql).toBe(`${HEAD} AND 1`);
    });
  });

  describe("when a condition is an operand", () => {
    it("brackets a comparison on either side of a comparison", () => {
      const built = read()
        .where(({ eq }) => eq(eq(probes.A, 1), eq(probes.B, 2)))
        .build();
      expect(built.sql).toBe(`${HEAD} AND (A = {v0:UInt8}) = (B = {v1:UInt8})`);
    });

    it("brackets a NULL test compared with a column", () => {
      const built = read()
        .where(({ eq, isNull }) => eq(probes.Flag, isNull(probes.Parent)))
        .build();
      expect(built.sql).toBe(`${HEAD} AND Flag = (Parent IS NULL)`);
    });

    it("brackets a negation compared with a column, and a comparison tested for NULL", () => {
      const built = read()
        .where(({ and, eq, not, isNull }) =>
          and(eq(probes.Flag, not(eq(probes.A, 1))), isNull(eq(probes.A, 2))),
        )
        .build();
      expect(built.sql).toBe(
        `${HEAD} AND (Flag = (NOT (A = {v0:UInt8})) AND (A = {v1:UInt8}) IS NULL)`,
      );
    });

    it("brackets a comparison on the left of IN", () => {
      const built = read()
        .where(({ oneOf, eq }) => oneOf(eq(probes.A, 1), fn.array(cond.always())))
        .build();
      expect(built.sql).toBe(`${HEAD} AND (A = {v0:UInt8}) IN (array(1 = 1))`);
    });
  });

  describe("when a value compared is null", () => {
    it("refuses an equality with null and points to isNull", () => {
      const violation = violationOf(() =>
        // @ts-expect-error null is not a value a comparison binds
        read().where(({ eq }) => eq(probes.Parent, null)),
      );
      expect(violation?.kind).toBe("null-value");
    });

    it("refuses null in a membership list and in a range bound", () => {
      expect(
        violationOf(() =>
          // @ts-expect-error null is not a member a list binds
          read().where(({ oneOf }) => oneOf(probes.Parent, ["a", null])),
        )?.kind,
      ).toBe("null-value");
      expect(
        violationOf(() =>
          // @ts-expect-error null is not a bound a range binds
          read().where(({ range }) => range(probes.Cost, { from: null })),
        )?.kind,
      ).toBe("null-value");
    });
  });

  describe("when a function argument is null", () => {
    it("refuses it as fn.if's otherwise, which would bind as the non-null type", () => {
      expect(
        violationOf(() =>
          // @ts-expect-error null is not a value an argument binds: fn.nullAs types a NULL
          fn.if(cond.always(), probes.Parent, null),
        )?.kind,
      ).toBe("null-value");
    });

    it("refuses it in nullIf and concat, which bind their arguments the same way", () => {
      // @ts-expect-error null is not a value an argument binds
      expect(violationOf(() => fn.nullIf(probes.Parent, null))?.kind).toBe("null-value");
      // @ts-expect-error null is not a value an argument binds
      expect(violationOf(() => fn.concat(probes.Id, null))?.kind).toBe("null-value");
    });

    it("keeps fn.nullAs as the typed NULL an otherwise takes", () => {
      const built = read()
        .select({
          Id: probes.Id,
          held: fn.if(cond.always(), probes.Parent, fn.nullAs(column.nullable(column.string()))),
        })
        .build();
      expect(built.sql).toContain("if(1 = 1, Parent, CAST(NULL AS Nullable(String))) AS held");
    });
  });

  describe("when a read selects a condition", () => {
    it("casts it to Bool, so the row holds the boolean its type promises, not a UInt8", () => {
      const built = clickhouseRead({ scope: single })
        .from(probes)
        .select(({ eq }) => ({
          Id: probes.Id,
          Same: eq(probes.A, 1),
          Starts: fn.startsWith(probes.Id, "a"),
          Flag: probes.Flag,
        }))
        .build();
      expect(built.sql).toBe(
        "SELECT Id, toBool(A = {v0:UInt8}) AS Same, toBool(startsWith(Id, {v1:String})) AS Starts, Flag" +
          " FROM probe_rows WHERE TenantId = {tenantId:String}",
      );
    });
  });

  describe("when a date tests membership in epoch milliseconds", () => {
    it("converts the bound milliseconds and leaves a DateTime column as it is", () => {
      const built = read()
        .where(({ oneOf }) => oneOf(probes.At, [1000]))
        .build();
      expect(built.sql).toBe(
        `${HEAD} AND At IN (SELECT toDateTime64(fromUnixTimestamp64Milli(arrayJoin({v0:Array(Int64)})), 3))`,
      );
    });

    it("builds the set at a finer column's own scale", () => {
      const built = read()
        .where(({ oneOf }) => oneOf(probes.At9, [1000]))
        .build();
      expect(built.sql).toBe(
        `${HEAD} AND At9 IN (SELECT toDateTime64(fromUnixTimestamp64Milli(arrayJoin({v0:Array(Int64)})), 9))`,
      );
    });

    it("builds the set at the scale a toDateTime64 or now64 names", () => {
      const widened = read()
        .where(({ oneOf }) => oneOf(fn.toDateTime64(probes.At64, 9), [1000]))
        .build();
      const now = read()
        .where(({ oneOf }) => oneOf(fn.now64(6), [1000]))
        .build();
      expect(widened.sql).toContain("arrayJoin({v0:Array(Int64)})), 9))");
      expect(now.sql).toContain("arrayJoin({v0:Array(Int64)})), 6))");
    });

    it("does the same for a rounded DateTime64", () => {
      const built = read()
        .where(({ oneOf }) => oneOf(fn.toStartOfDay(probes.At64), [0]))
        .build();
      expect(built.sql).toBe(
        `${HEAD} AND toStartOfDay(At64) IN (SELECT toDateTime64(fromUnixTimestamp64Milli(arrayJoin({v0:Array(Int64)})), 3))`,
      );
    });
  });

  describe("when arithmetic takes a plain number", () => {
    it("binds a fraction as Float64 whatever the left side", () => {
      const built = clickhouseRead({ scope: single })
        .from(probes)
        .select({ half: fn.multiply(fn.count(), 0.5) })
        .build();
      expect(built.sql).toContain("multiply(count(), {v0:Float64})");
    });

    it("binds a whole number as Int64, a negative one included", () => {
      const built = clickhouseRead({ scope: single })
        .from(probes)
        .select({ less: fn.plus(probes.A, -1) })
        .build();
      expect(built.sql).toContain("plus(A, {v0:Int64})");
    });

    it("refuses a plain number added to a date", () => {
      expect(violationOf(() => fn.plus(probes.At64, 1000))?.kind).toBe("unsupported-operand");
    });
  });

  describe("when a numeric function reads a Nullable value", () => {
    it("types the result as possibly null", () => {
      const sum = fn.sum(probes.Cost);
      const plain = fn.sum(probes.A);
      expectTypeOf<ValueOfExpression<typeof sum>>().toEqualTypeOf<number | null>();
      expectTypeOf<ValueOfExpression<typeof plain>>().toEqualTypeOf<number>();
      expect(sum.binding).toEqual({ paramType: "Float64" });
    });
  });

  describe("when a map is written from entries", () => {
    it("binds a compared value as a Map of its value type", () => {
      const built = read()
        .where(({ eq }) => eq(fn.map(["k", probes.Id]), { k: "a" }))
        .build();
      expect(built.sql).toBe(`${HEAD} AND map({v0:String}, Id) = {v1:Map(String, String)}`);
    });
  });
});
