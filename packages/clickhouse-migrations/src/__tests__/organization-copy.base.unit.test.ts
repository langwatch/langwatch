/**
 * The statements that keep a base and catch a table up from it, on a plain or Replicated target.
 * Spec: specs/private-dataplane/clickhouse-organization-copy.feature
 */
import { describe, expect, it } from "vitest";

import { mergeTreeEngineOf } from "../merge-tree-engine.ts";
import {
  catchUpStatements,
  directCatchUpStatements,
  type CopyTransport,
  quorumSettingsOf,
  replaceStatements,
  runsOnOf,
} from "../organization-copy.base.ts";

const base = "db._org_copy_base_x_trace_analytics_rollup";
const pending = "db._org_copy_pending_x_trace_analytics_rollup";

/** The target reads the source by remote(). */
const pull: CopyTransport = {
  runsOn: "target",
  source: "remote('own:9000', 'own', 'trace_analytics_rollup', 'default', '')",
  into: (role) => ({ live: "db.trace_analytics_rollup", base, pending })[role],
  baseRead: base,
};

/** The source writes to a target that must not dial it. */
const push: CopyTransport = {
  runsOn: "source",
  source: "shared.trace_analytics_rollup",
  into: (role) => `FUNCTION remoteSecure('managed:9440', 'db', '${role}', 'u', 'p')`,
  baseRead: "remoteSecure('managed:9440', 'db', 'base', 'u', 'p')",
};

const tables = {
  into: "db.trace_analytics_rollup",
  base,
  pending,
  applying: "db._org_copy_applying_x_trace_analytics_rollup",
  done: "db._org_copy_done_x_trace_analytics_rollup",
  transport: pull,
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
      keyParts: 1,
      engine,
    });

    const creates = [...replace, ...catchUp].filter(({ query }) => query.startsWith("CREATE"));
    expect(creates).toHaveLength(2);
    for (const { query } of creates) expect(query).toContain("ENGINE = ReplicatedMergeTree()");
    expect(creates.map((statement) => statement.creates)).toEqual(["base", "pending"]);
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
      keyParts: 1,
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
      expect(statement.fills).toBe(/_org_copy_(base|pending)/.exec(target)?.[1]);
    }
    // The live table takes the base's rows, never a second read of the source.
    expect(replace.at(-1)?.query).toBe(
      `INSERT INTO ${tables.into} (\`TenantId\`) SELECT \`TenantId\` FROM ${tables.base} WHERE ${tables.where}`,
    );
  });
});

describe("given a copy whose caller compares both servers after it", () => {
  const columns = ["`TenantId`", "`SpanCount`"];

  /** @scenario "The last copy of a move makes, renames and drops no table" */
  it.each([
    ["pull", pull, tables.into, base],
    ["push", push, push.into("live"), push.baseRead],
  ])("adds only new rows to the live table by a %s", (_how, transport, into, baseRead) => {
    const [insert, ...others] = directCatchUpStatements({
      ...tables,
      transport,
      columns,
      catchUp: { kind: "new-rows" },
      keyParts: 1,
    });

    expect(others).toEqual([]);
    expect(insert?.query.startsWith(`INSERT INTO ${into} (`)).toBe(true);
    expect(insert?.query).toContain(
      `NOT IN (SELECT cityHash64(${columns.join(", ")}) FROM ${baseRead}`,
    );
    expect(insert).toMatchObject({ consistent: true, ...runsOnOf(transport) });
  });

  /** @scenario "The last copy of a move makes, renames and drops no table" */
  it("takes the base's sums out of the live table and adds the source's", () => {
    const statements = directCatchUpStatements({
      ...tables,
      transport: push,
      columns,
      catchUp: { kind: "negate-sums", sums: ["SpanCount"] },
      keyParts: 1,
    });

    expect(statements).toEqual([
      {
        query: `INSERT INTO ${tables.into} (\`TenantId\`, \`SpanCount\`) SELECT \`TenantId\`, -\`SpanCount\` FROM ${base} WHERE ${tables.where}`,
        consistent: true,
      },
      {
        query: `INSERT INTO ${push.into("live")} (\`TenantId\`, \`SpanCount\`) SELECT \`TenantId\`, \`SpanCount\` FROM ${push.source} WHERE ${tables.where}`,
        runsOn: "source",
      },
    ]);
  });
});

describe("given a target database that is not Replicated", () => {
  it("creates the helper tables as plain MergeTree, like the migrations do", () => {
    const [create] = catchUpStatements({
      ...tables,
      columns: ["`TenantId`"],
      catchUp: { kind: "new-rows" },
      keyParts: 1,
      engine: mergeTreeEngineOf({ replicated: false }),
    }).filter(({ query }) => query.startsWith("CREATE"));

    expect(create?.query).toContain("ENGINE = MergeTree() ORDER BY tuple()");
  });
});

describe("given a target that the source writes to", () => {
  describe("when a table is replaced or caught up", () => {
    /** @scenario "Every statement that reads shared's rows runs on shared" */
    it("runs only the statements that read the source on the source", () => {
      const engine = mergeTreeEngineOf({ replicated: true });
      const pushed = { ...tables, transport: push, engine };
      const columns = ["`TenantId`"];
      const statements = [
        ...replaceStatements({ ...pushed, marks: [pending], columns: "`TenantId`" }),
        ...catchUpStatements({ ...pushed, columns, catchUp: { kind: "new-rows" }, keyParts: 1 }),
        ...catchUpStatements({ ...pushed, columns, catchUp: { kind: "negate-sign" }, keyParts: 1 }),
      ];

      const onSource = statements.filter(({ runsOn }) => runsOn === "source");
      expect(onSource.map(({ query }) => query)).toEqual([
        `INSERT INTO ${push.into("base")} (\`TenantId\`) SELECT \`TenantId\` FROM ${push.source} WHERE ${tables.where}`,
        expect.stringMatching(
          /^INSERT INTO FUNCTION remoteSecure\(.*'pending'.* FROM shared\.trace_analytics_rollup WHERE .* GLOBAL NOT IN \(SELECT .* FROM remoteSecure\(.*'base'/,
        ),
        `INSERT INTO ${push.into("pending")} (\`TenantId\`) SELECT \`TenantId\` FROM ${push.source} WHERE ${tables.where}`,
      ]);
      const onTarget = statements.filter(({ runsOn }) => runsOn === undefined);
      for (const { query } of onTarget) expect(query).not.toMatch(/remote|shared\./);
    });
  });
});

describe("given how many replicas the target has", () => {
  describe("when a helper table is written", () => {
    /** @scenario "The quorum of a managed target is counted from its replicas" */
    it("waits for a majority, for none on one replica, and lets an uncounted server count", () => {
      expect(quorumSettingsOf({ targetReplicas: 1 })).toEqual({});
      expect(quorumSettingsOf({ targetReplicas: 2 })).toMatchObject({ insert_quorum: "2" });
      expect(quorumSettingsOf({ targetReplicas: 3 })).toMatchObject({ insert_quorum: "2" });
      expect(quorumSettingsOf({ targetReplicas: undefined })).toEqual({
        insert_quorum: "auto",
        insert_quorum_parallel: 0,
        max_insert_threads: "1",
      });
    });

    /** @scenario "A helper table larger than one block reaches its quorum" */
    it("writes from one thread wherever it waits for a quorum", () => {
      expect(quorumSettingsOf({ targetReplicas: 3 })).toEqual({
        insert_quorum: "2",
        insert_quorum_parallel: 0,
        max_insert_threads: "1",
      });
    });
  });
});
