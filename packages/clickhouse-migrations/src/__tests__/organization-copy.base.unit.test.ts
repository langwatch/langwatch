/**
 * The statements that keep a base and catch a table up from it, on a plain or Replicated target.
 * Spec: specs/private-dataplane/clickhouse-organization-copy.feature
 */
import { describe, expect, it } from "vitest";

import { mergeTreeEngineOf } from "../merge-tree-engine.ts";
import { catchUpStatements, replaceStatements } from "../organization-copy.base.ts";

const tables = {
  into: "db.trace_analytics_rollup",
  base: "db._org_copy_base_x_trace_analytics_rollup",
  pending: "db._org_copy_pending_x_trace_analytics_rollup",
  applying: "db._org_copy_applying_x_trace_analytics_rollup",
  done: "db._org_copy_done_x_trace_analytics_rollup",
  remote: "remote('own:9000', 'own', 'trace_analytics_rollup', 'default', '')",
  where: "`TenantId` IN {tenants:Array(String)}",
};

describe("given a target database that is Replicated", () => {
  const engine = mergeTreeEngineOf({ replicated: true });

  /** @scenario "On a Replicated shared database the copy's helper tables replicate" */
  it("creates the base and the pending table with a replicated engine", () => {
    const replace = replaceStatements({
      ...tables,
      marks: [tables.pending],
      columns: "`TenantId`, `SpanCount`",
      engine,
    });
    const catchUp = catchUpStatements({
      ...tables,
      columns: ["`TenantId`", "`SpanCount`"],
      catchUp: { kind: "negate-sums", sums: ["SpanCount"] },
      engine,
    });

    const creates = [...replace, ...catchUp].filter(({ query }) => query.startsWith("CREATE"));
    expect(creates).toHaveLength(2);
    for (const { query } of creates) expect(query).toContain("ENGINE = ReplicatedMergeTree()");
  });

  /** @scenario "On a Replicated shared database the copy's helper tables replicate" */
  it("writes helper tables with a quorum and reads them only with sequential consistency", () => {
    const replace = replaceStatements({
      ...tables,
      marks: [],
      columns: "`TenantId`",
      engine,
    });
    const catchUp = catchUpStatements({
      ...tables,
      columns: ["`TenantId`"],
      catchUp: { kind: "new-rows" },
      engine,
    });

    const helper = /_org_copy_/;
    for (const statement of [...replace, ...catchUp]) {
      const [, target = "", source = ""] =
        /^INSERT INTO (\S+) .*? FROM (\S+)/.exec(statement.query) ?? [];
      if (target === "") continue;
      expect(statement.quorum === true).toBe(helper.test(target));
      expect(statement.consistent === true).toBe(
        helper.test(source) || /NOT IN/.test(statement.query),
      );
    }
    // The live table takes the base's rows, never a second read of the source.
    expect(replace.at(-1)?.query).toBe(
      `INSERT INTO ${tables.into} (\`TenantId\`) SELECT \`TenantId\` FROM ${tables.base} WHERE ${tables.where}`,
    );
  });
});

describe("given a target database that is not Replicated", () => {
  it("creates the helper tables as plain MergeTree, like the migrations do", () => {
    const [create] = catchUpStatements({
      ...tables,
      columns: ["`TenantId`"],
      catchUp: { kind: "new-rows" },
      engine: mergeTreeEngineOf({ replicated: false }),
    }).filter(({ query }) => query.startsWith("CREATE"));

    expect(create?.query).toContain("ENGINE = MergeTree() ORDER BY tuple()");
  });
});
