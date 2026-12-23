/** @see modules/analytics/specs/lwql-unseen-attributes.feature */
import { type Instant, nowInstant, Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { AnalyticsAttributeKeysRepository } from "../../repositories/analytics-attribute-keys.repository.ts";
import type {
  AttributeMapKeys,
  AttributeMapName,
} from "../../rules/langwatch-ql-attribute-reads.rules.ts";
import { LangWatchQLUnseenAttributesService } from "../langwatch-ql-unseen-attributes.service.ts";

const SINCE = Temporal.Instant.from("2026-09-24T12:00:00Z");

type Asked = {
  projectId: string;
  maps: readonly AttributeMapKeys[];
  since: Instant;
  until: Instant;
};

/** Holds the keys a project's rows carry; a map left out has no rows. */
class FakeAttributeKeysRepository extends AnalyticsAttributeKeysRepository {
  readonly asked: Asked[] = [];

  constructor(private readonly stored: Partial<Record<AttributeMapName, readonly string[]>>) {
    super();
  }

  async findCarriedKeys(input: Asked): Promise<AttributeMapKeys[]> {
    this.asked.push(input);
    return input.maps.flatMap(({ map, keys }) => {
      const stored = this.stored[map];
      return stored ? [{ map, keys: keys.filter((key) => stored.includes(key)) }] : [];
    });
  }
}

function project(
  stored: Partial<Record<AttributeMapName, readonly string[]>> = {
    trace: ["metadata.channel"],
    span: ["tool.name"],
    resource: ["service.name"],
  },
) {
  const attributeKeys = new FakeAttributeKeysRepository(stored);
  const service = LangWatchQLUnseenAttributesService.create({ attributeKeys });
  return {
    asked: attributeKeys.asked,
    unseenIn: (sql: string) => service.findUnseen({ projectId: "project-1", sql, since: SINCE }),
  };
}

describe("LangWatchQLUnseenAttributesService", () => {
  describe("when every key read is a literal on one view's map", () => {
    /** @scenario "A literal key no recent row carries is unseen" */
    it.each([
      [
        "a plain read",
        "SELECT count() FROM traces WHERE Attributes['metadata.gone'] = 'x' AND Attributes['metadata.channel'] = 'web'",
        ["metadata.gone"],
      ],
      [
        "mapContains",
        "SELECT mapContains(Attributes, 'metadata.gone') FROM traces",
        ["metadata.gone"],
      ],
      [
        "a column alias",
        "SELECT Attributes['metadata.gone'] AS v FROM traces GROUP BY v",
        ["metadata.gone"],
      ],
      ["a table alias", "SELECT t.Attributes['metadata.gone'] FROM traces AS t", ["metadata.gone"]],
      [
        "a qualified view",
        "SELECT traces.Attributes['metadata.gone'] FROM analytics.traces",
        ["metadata.gone"],
      ],
      ["a quoted column", "SELECT \"Attributes\"['metadata.gone'] FROM traces", ["metadata.gone"]],
      [
        "a key shown beside a subquery on the other view, which is not judged",
        "SELECT Attributes['metadata.gone'] FROM traces WHERE TraceId IN (SELECT TraceId FROM spans WHERE SpanAttributes['tool.gone'] = 'x')",
        ["metadata.gone"],
      ],
      [
        "both span maps",
        "SELECT ResourceAttributes['service.gone'] FROM spans WHERE SpanAttributes['tool.name'] != ''",
        ["service.gone"],
      ],
      [
        "a key another map carries, on the wrong view",
        "SELECT Attributes['tool.name'] FROM traces",
        ["tool.name"],
      ],
      [
        "an array index beside it",
        "SELECT Attributes['metadata.gone'] FROM traces WHERE Models[1] = 'large'",
        ["metadata.gone"],
      ],
    ])("answers the keys no row carries for %s", async (_name, sql, expected) => {
      await expect(project().unseenIn(sql)).resolves.toEqual(expected);
    });

    it("answers nothing when every key is carried", async () => {
      await expect(
        project().unseenIn("SELECT Attributes['metadata.channel'] FROM traces"),
      ).resolves.toEqual([]);
    });

    it("counts a key read from two maps as seen when either carries it", async () => {
      await expect(
        project().unseenIn(
          "SELECT Attributes['tool.name'] FROM traces WHERE TraceId IN (SELECT TraceId FROM spans WHERE SpanAttributes['tool.name'] != '')",
        ),
      ).resolves.toEqual([]);
    });

    it("asks once for every key, from the instant to past the clock", async () => {
      const { asked, unseenIn } = project();

      await unseenIn(
        "SELECT Attributes['a'], Attributes['b'], Attributes['a'] FROM traces WHERE TraceId IN (SELECT TraceId FROM spans WHERE SpanAttributes['c'] = '')",
      );

      expect(asked).toHaveLength(1);
      expect(asked[0]).toMatchObject({
        projectId: "project-1",
        since: SINCE,
        maps: [
          { map: "trace", keys: ["a", "b"] },
          { map: "span", keys: ["c"] },
        ],
      });
      expect(asked[0]?.until.epochMilliseconds).toBeGreaterThan(nowInstant().epochMilliseconds);
    });
  });

  describe("when a filter reads a key no row carries", () => {
    /** @scenario "A key a filter requires is unseen when no recent row carries it" */
    it.each([
      ["equality", "Attributes['gone'] = 'x'"],
      ["equality, the literal first", "'x' = Attributes['gone']"],
      ["a list", "Attributes['gone'] IN ('x', 'y')"],
      ["a list of one", "Attributes['gone'] IN ('x')"],
      ["a value that is not blank", "Attributes['gone'] != ''"],
      ["a value that is not blank, the literal first", "'' <> Attributes['gone']"],
      ["notEmpty", "notEmpty(Attributes['gone'])"],
      ["mapContains", "mapContains(Attributes, 'gone')"],
      ["one of several conditions", "ContainsErrorStatus AND Attributes['gone'] = 'x' AND 1 = 1"],
      [
        "a condition in parentheses",
        "ContainsErrorStatus AND (1 = 1 AND (Attributes['gone'] = 'x'))",
      ],
    ])("answers the key when the filter requires it by %s", async (_how, condition) => {
      const { unseenIn } = project();

      for (const clause of ["WHERE", "PREWHERE"]) {
        await expect(
          unseenIn(`SELECT count() FROM traces ${clause} ${condition}`),
        ).resolves.toEqual(["gone"]);
      }
    });

    /** @scenario "A key a filter requires is unseen when no recent row carries it" */
    it("answers only the missing one of two keys", async () => {
      await expect(
        project().unseenIn(
          "SELECT TraceId, TotalCost FROM traces WHERE Attributes['metadata.channel'] = 'web' AND Attributes['gone'] = 'x'",
        ),
      ).resolves.toEqual(["gone"]);
    });

    /** @scenario "A key a filter requires is unseen when no recent row carries it" */
    it.each([
      [
        "the only source",
        "SELECT sum(n) FROM (SELECT count() AS n FROM traces WHERE Attributes['gone'] = 'x')",
      ],
      [
        "the only source of the only source",
        "SELECT max(n) FROM (SELECT n FROM (SELECT TotalCost AS n FROM traces WHERE Attributes['gone'] = 'x') AS a) AS b",
      ],
    ])("answers the key when %s requires it", async (_where, sql) => {
      await expect(project().unseenIn(sql)).resolves.toEqual(["gone"]);
    });

    /** @scenario "A key whose absence empties nothing is not answered" */
    it.each([
      [
        "a value left out",
        "SELECT count() FROM traces WHERE ContainsErrorStatus AND Attributes['gone'] != 'staging'",
      ],
      ["a list left out", "SELECT count() FROM traces WHERE Attributes['gone'] NOT IN ('x', 'y')"],
      ["a blank value", "SELECT count() FROM traces WHERE Attributes['gone'] = ''"],
      ["a list with a blank", "SELECT count() FROM traces WHERE Attributes['gone'] IN ('', 'x')"],
      ["NOT", "SELECT count() FROM traces WHERE NOT mapContains(Attributes, 'gone')"],
      ["NOT over a comparison", "SELECT count() FROM traces WHERE NOT (Attributes['gone'] = 'x')"],
      ["empty", "SELECT count() FROM traces WHERE empty(Attributes['gone'])"],
      [
        "OR",
        "SELECT count() FROM traces WHERE Attributes['gone'] = 'x' OR Attributes['metadata.channel'] = 'web'",
      ],
      [
        "a parameter",
        "SELECT count() FROM traces WHERE Attributes['gone'] = {plan:String} AND ContainsErrorStatus",
      ],
      [
        "a parameter's list",
        "SELECT count() FROM traces WHERE Attributes['gone'] IN {plans:Array(String)}",
      ],
      [
        "HAVING",
        "SELECT count() FROM traces GROUP BY Attributes['gone'] HAVING Attributes['gone'] = 'x'",
      ],
      [
        "a CTE",
        "WITH c AS (SELECT TraceId FROM traces WHERE Attributes['gone'] = 'x') SELECT count() FROM c",
      ],
      [
        "one side of a join",
        "SELECT count() FROM (SELECT TraceId FROM traces WHERE Attributes['gone'] = 'x') AS a LEFT JOIN (SELECT TraceId FROM spans) AS b ON a.TraceId = b.TraceId",
      ],
      [
        "a branch of a UNION",
        "SELECT count() FROM traces WHERE Attributes['gone'] = 'x' UNION ALL SELECT count() FROM spans",
      ],
      [
        "a branch of a UNION it reads from",
        "SELECT count() FROM (SELECT TraceId FROM traces WHERE Attributes['gone'] = 'x' UNION ALL SELECT TraceId FROM spans)",
      ],
      [
        "a list of traces",
        "SELECT count() FROM traces WHERE TraceId IN (SELECT TraceId FROM spans WHERE SpanAttributes['gone'] = 'x')",
      ],
    ])("answers nothing, and reads nothing, for %s", async (_how, sql) => {
      const { asked, unseenIn } = project();

      await expect(unseenIn(sql)).resolves.toEqual([]);
      expect(asked).toEqual([]);
    });
  });

  describe("when a parameter's value decides a condition on a key no row carries", () => {
    /** @scenario "A key whose absence empties nothing is not answered" */
    it.each([
      ["{x:String} = Attributes['gone']"],
      ["Attributes['gone'] != {x:String}"],
      ["Attributes['gone'] LIKE {x:String}"],
      ["Attributes['gone'] IN ('x', {x:String})"],
      ["{x:String} = '' OR Attributes['gone'] = {x:String}"],
      ["{x:String} = '' OR Attributes['gone'] = 'x'"],
      ["ContainsErrorStatus AND ({x:String} = '' OR Attributes['gone'] = 'x')"],
      ["NOT ({x:String} != '' AND Attributes['gone'] = 'x')"],
      ["if({x:String} = '', 1, Attributes['gone'] = 'x')"],
      ["multiIf({x:String} = '', 1, Attributes['gone'] = 'x', 1, 0)"],
    ])("answers nothing, and reads nothing, for %s", async (condition) => {
      const { asked, unseenIn } = project();

      for (const sql of [
        `SELECT count() FROM traces WHERE ${condition}`,
        `SELECT countIf(${condition}) FROM traces`,
      ]) {
        await expect(unseenIn(sql)).resolves.toEqual([]);
      }
      expect(asked).toEqual([]);
    });

    /** @scenario "A key a filter requires is unseen when no recent row carries it" */
    it("still answers a key required beside a condition on a parameter", async () => {
      await expect(
        project().unseenIn(
          "SELECT count() FROM traces WHERE UserId = {user:String} AND Attributes['gone'] = 'x'",
        ),
      ).resolves.toEqual(["gone"]);
    });
  });

  describe("when what is shown is built on a key no row carries", () => {
    /** @scenario "A key behind all a statement shows is unseen when no recent row carries it" */
    it.each([
      "sum(toFloat64OrZero(Attributes['gone']))",
      "SUM(toFloat64OrNull(Attributes['gone']))",
      "avg(toInt64OrZero(Attributes['gone']))",
      "avg(toUInt32OrNull(Attributes['gone']))",
      "min(Attributes['gone'])",
      "max(toFloat32OrZero(Attributes['gone']))",
      "any(Attributes['gone'])",
      "anyLast(toFloat64OrNull(Attributes['gone']))",
      "uniq(toInt64OrNull(Attributes['gone']))",
      "uniqExact(toFloat64OrNull(Attributes['gone']))",
      "uniqCombined(toFloat64OrNull(Attributes['gone']))",
      "countIf(Attributes['gone'] = 'x')",
      "countIf(Attributes['gone'] != '')",
      "countIf(mapContains(Attributes, 'gone'))",
      "toFloat64OrZero(Attributes['gone'])",
    ])("answers the key for %s, alone and over time", async (output) => {
      const { unseenIn } = project();

      for (const sql of [
        `SELECT ${output} AS total FROM traces`,
        `SELECT toStartOfInterval(OccurredAt, INTERVAL 1 HOUR) AS bucket, ${output} AS total FROM traces GROUP BY bucket ORDER BY bucket`,
        `SELECT t.OccurredAt, ${output} AS total FROM traces AS t`,
      ]) {
        await expect(unseenIn(sql)).resolves.toEqual(["gone"]);
      }
    });

    /** @scenario "A key behind all a statement shows is unseen when no recent row carries it" */
    it("answers every key when each output has its own", async () => {
      await expect(
        project().unseenIn(
          "SELECT toStartOfDay(OccurredAt) AS day, countIf(Attributes['a'] = 'x') AS a, max(Attributes['b']) AS b FROM traces GROUP BY day",
        ),
      ).resolves.toEqual(["a", "b"]);
    });

    /** @scenario "A key whose absence empties nothing is not answered" */
    it("answers nothing when one output is built on a key some row carries", async () => {
      await expect(
        project().unseenIn("SELECT Attributes['gone'], Attributes['metadata.channel'] FROM traces"),
      ).resolves.toEqual([]);
    });

    /** @scenario "A key whose absence empties nothing is not answered" */
    it.each([
      ["beside another output", "SELECT Attributes['gone'], TotalCost FROM traces"],
      ["beside a count", "SELECT Attributes['gone'] AS plan, count() FROM traces GROUP BY plan"],
      ["beside an array index", "SELECT Models[1], Attributes['gone'] FROM traces"],
      [
        "as a fallback",
        "SELECT if(Attributes['gone'] != '', Attributes['gone'], Attributes['metadata.channel']) FROM traces",
      ],
      ["as a condition of multiIf", "SELECT multiIf(Attributes['gone'] = 'x', 1, 0) FROM traces"],
      [
        "in coalesce",
        "SELECT coalesce(nullIf(Attributes['gone'], ''), Attributes['metadata.channel']) FROM traces",
      ],
      ["negated", "SELECT countIf(NOT mapContains(Attributes, 'gone')) FROM traces"],
      ["left out of a count", "SELECT countIf(Attributes['gone'] != 'staging') FROM traces"],
      [
        "one way to be counted",
        "SELECT countIf(Attributes['gone'] = 'x' OR ContainsErrorStatus) FROM traces",
      ],
      ["counted as one blank value", "SELECT uniq(Attributes['gone']) FROM traces"],
      ["counted as one zero", "SELECT uniq(toFloat64OrZero(Attributes['gone'])) FROM traces"],
      ["counted", "SELECT count(Attributes['gone']) FROM traces"],
      ["converted with no fallback", "SELECT sum(toFloat64(Attributes['gone'])) FROM traces"],
      ["in a sum", "SELECT sum(toFloat64OrZero(Attributes['gone']) + TotalCost) FROM traces"],
      ["only to group", "SELECT count() FROM traces GROUP BY Attributes['gone']"],
      ["in a subquery", "SELECT v FROM (SELECT Attributes['gone'] AS v, TraceId FROM traces)"],
      ["in a CTE", "WITH c AS (SELECT Attributes['gone'] AS v FROM traces) SELECT v FROM c"],
      [
        "in a join",
        "SELECT a.v FROM (SELECT TraceId, Attributes['gone'] AS v FROM traces) AS a JOIN (SELECT TraceId FROM spans) AS b ON a.TraceId = b.TraceId",
      ],
      [
        "in a UNION",
        "SELECT Attributes['gone'] FROM traces UNION ALL SELECT TraceName FROM traces",
      ],
    ])("answers nothing, and reads nothing, for a key read %s", async (_how, sql) => {
      const { asked, unseenIn } = project();

      await expect(unseenIn(sql)).resolves.toEqual([]);
      expect(asked).toEqual([]);
    });
  });

  describe("when a read cannot be traced for certain", () => {
    /** @scenario "A statement that cannot be traced for certain answers nothing" */
    it.each([
      ["SQL that does not parse", "SELECT FROM WHERE"],
      ["two statements", "SELECT Attributes['gone'] FROM traces; SELECT 1"],
      ["no attribute read", "SELECT count() FROM traces"],
      ["a computed key", "SELECT Attributes['gone'], Attributes[concat('a', 'b')] FROM traces"],
      ["a parameterised key", "SELECT Attributes['gone'], Attributes[{key:String}] FROM traces"],
      [
        "a parameterised mapContains",
        "SELECT Attributes['gone'] FROM traces WHERE mapContains(Attributes, {key:String})",
      ],
      ["the map used whole", "SELECT Attributes['gone'], mapKeys(Attributes) FROM traces"],
      ["the map's keys", "SELECT Attributes['gone'], Attributes.keys FROM traces"],
      ["the map under an alias", "SELECT Attributes AS a, a['gone'] FROM traces"],
      [
        "a join",
        "SELECT t.Attributes['gone'] FROM traces AS t JOIN spans AS s ON t.TraceId = s.TraceId",
      ],
      [
        "a map read through a CTE",
        "WITH c AS (SELECT * FROM traces) SELECT Attributes['gone'] FROM c",
      ],
      ["a map read through a subquery", "SELECT Attributes['gone'] FROM (SELECT * FROM traces)"],
      [
        "a CTE named as a view",
        "WITH traces AS (SELECT * FROM spans) SELECT Attributes['gone'] FROM traces",
      ],
      ["an alias named as a map", "SELECT Attributes['gone'] AS Attributes FROM traces"],
      ["an unknown qualifier", "SELECT x.Attributes['gone'] FROM traces AS t"],
      ["a map of a view with no key check", "SELECT Attributes['gone'] FROM evaluation_metrics"],
      ["a string key on something else", "SELECT Attributes['gone'], other['key'] FROM traces"],
      [
        "captured content, served as its own column",
        "SELECT SpanAttributes['langwatch.input'] FROM spans",
      ],
    ])("answers nothing and reads nothing for %s", async (_name, sql) => {
      const { asked, unseenIn } = project();

      await expect(unseenIn(sql)).resolves.toEqual([]);
      expect(asked).toEqual([]);
    });
  });

  describe("when a map read has no recent row", () => {
    /** @scenario "A project with no recent rows has no unseen key" */
    it("answers nothing", async () => {
      await expect(project({}).unseenIn("SELECT Attributes['gone'] FROM traces")).resolves.toEqual(
        [],
      );
    });
  });
});
