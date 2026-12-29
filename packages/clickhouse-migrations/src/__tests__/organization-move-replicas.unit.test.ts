/** @vitest-environment node */

/**
 * Closing a server of three replicas and waiting for them. A local HTTP server answers as
 * ClickHouse does when one of them is away or behind.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import { createServer, type Server } from "node:http";
import { text } from "node:stream/consumers";

import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { isMoveNameOf, moveNameOf } from "@langwatch/clickhouse-client";
import { nowInstant } from "@langwatch/time";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { assertFits } from "../organization-copy.fit.ts";
import { ServerMemoryGate } from "../organization-copy.memory.ts";
import { untilEveryReplicaServes } from "../organization-copy.replicas.ts";
import { differencesOf, OrganizationMoveContents } from "../organization-move.contents.ts";
import { fenceLabelOf } from "../organization-move.fence.ts";
import { OrganizationMoveServer } from "../organization-move.server.ts";

const NAME = "langwatch_move_acme_1";
const GONE = { status: 500, code: "81", body: `Database ${NAME} does not exist` };

interface Answer {
  readonly status?: number;
  readonly code?: string;
  readonly body: string;
}

const lines = (rows: readonly object[]): Answer => ({
  body: rows.map((row) => `${JSON.stringify(row)}\n`).join(""),
});

const replicas = (...found: number[]) =>
  lines(found.map((count, index) => ({ replica: `replica-${index + 1}:uuid`, found: count })));

describe("given a shared server of three replicas", () => {
  let http: Server;
  let client: ClickHouseClient;
  let server: OrganizationMoveServer;
  /** What the server answers to a statement that holds the text, the first match first. */
  let answers: [string, Answer | (() => Answer)][];
  let sent: string[];
  const altered = () => sent.filter((statement) => statement.startsWith("ALTER TABLE"));

  beforeEach(async () => {
    sent = [];
    answers = [
      ["AS knowsAlias", lines([{ replicas: 3, copies: 3, knowsAlias: 0 }])],
      ["DROP DATABASE", { body: "" }],
      ["SELECT name FROM system.tables", lines([{ name: "event_log" }])],
      ["INSERT INTO", GONE],
    ];
    http = createServer(async (request, response) => {
      const statement = await text(request);
      sent.push(statement);
      const found = answers.find(([part]) => statement.includes(part))?.[1] ?? { body: "" };
      const answer = typeof found === "function" ? found() : found;
      response.statusCode = answer.status ?? 200;
      if (answer.code !== undefined) {
        response.setHeader("X-ClickHouse-Exception-Code", answer.code);
      }
      response.end(
        answer.code === undefined
          ? answer.body
          : `Code: ${answer.code}. DB::Exception: ${answer.body}. (REFUSED)`,
      );
    });
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    const address = http.address();
    if (address === null || typeof address === "string") throw new Error("No port was bound");
    client = createClient({ url: `http://127.0.0.1:${address.port}/langwatch` });
    server = await OrganizationMoveServer.open({ client, database: "langwatch", cluster: "main" });
  });

  afterEach(async () => {
    await client.close();
    await new Promise((resolve) => http.close(resolve));
  });

  const close = () => server.closeWrites({ name: NAME, timeoutMs: 300 });

  /** @scenario "The comparison of the recent rows finds a row that is not the same" */
  it.each([
    { what: "lacks a recent row", rows: 2, hash: "4" },
    { what: "has another version of one", rows: 3, hash: "8" },
  ])("names the one replica that $what", async ({ rows, hash }) => {
    const table = "event_log";
    const createQuery = "ENGINE = ReplacingMergeTree(Version) ORDER BY (TenantId, Id)";
    const of = (name: string, type: string) => ({ table, name, type, defaultKind: "" });
    const same = { partition: "202651", rows: 3, hash: "9" };
    const contentOf = (last: object) =>
      lines(
        [same, same, last].map((content, index) => ({
          replica: `replica-${index + 1}:uuid`,
          ...content,
        })),
      );
    answers.unshift(
      ["groupArray(c.name) AS keys", lines([{ name: table, keys: ["TenantId", "Id"] }])],
      [
        "AS dependentViews",
        lines([{ name: table, engine: "ReplacingMergeTree", createQuery, dependentViews: [] }]),
      ],
      [
        "AS defaultKind",
        lines([
          of("TenantId", "String"),
          of("Id", "String"),
          of("Version", "UInt64"),
          of("CreatedAt", "DateTime64(3)"),
        ]),
      ],
      [">= 200 AND", contentOf({ ...same, rows, hash })],
      [">= 100 AND", contentOf(same)],
    );
    const contents = await OrganizationMoveContents.open({
      source: server,
      target: server,
      settings: {},
      tablesAtOnce: 1,
    });
    const from = (first: number) =>
      new Map([[table, [{ partition: "202651", from: first, to: 900 }]]]);

    expect(
      await contents.recentDifferences({
        tenantIds: ["project_a"],
        partitions: new Map([[table, ["202651"]]]),
        recent: {
          since: "2026-12-20T00:00:00.000Z",
          inserts: { source: from(100), target: from(200) },
        },
      }),
    ).toEqual([
      { table, partition: "202651", sourceRows: 3, targetRows: rows, replica: "replica-3" },
    ]);
  });

  it("is closed once every replica dropped the database and a write to it was refused", async () => {
    answers.push(["system.databases", replicas(0, 0, 0)]);

    await expect(close()).resolves.toBeUndefined();
  });

  /** @scenario "The server counts as closed only when every replica refuses" */
  it.each<{ when: string; statement: string; answer: Answer; names: string }>([
    {
      when: "one still has the database",
      statement: "system.databases",
      answer: replicas(0, 0, 1),
      names: "replica-3 (1), of 3 replicas",
    },
    {
      when: "one sends no answer",
      statement: "system.databases",
      answer: replicas(0, 0),
      names: "replica-1 (0), replica-2 (0), of 3 replicas",
    },
    {
      when: "one cannot be reached",
      statement: "system.databases",
      answer: { status: 500, code: "279", body: "All connection tries failed for replica-3" },
      names: "replica-3",
    },
    {
      when: "the drop did not end on one in time",
      statement: "DROP DATABASE",
      answer: { status: 500, code: "159", body: "Not finished on replica-3" },
      names: "replica-3",
    },
    {
      when: "a write to the database is still taken",
      statement: "INSERT INTO",
      answer: { body: "" },
      names: "was not refused",
    },
  ])("is not closed when $when", async ({ statement, answer, names }) => {
    answers = [[statement, answer], ...answers, ["system.databases", replicas(0, 0, 0)]];

    await expect(close()).rejects.toMatchObject({
      code: "move_server_not_closed",
      message: expect.stringContaining(names),
    });
  });

  describe("when it repeats a delete of the other server", () => {
    const repeat = (signal?: AbortSignal) => {
      answers.push(["AS names", lines([{ table: "event_log", names: ["TenantId"] }])]);
      const command = "(DELETE WHERE A = 1 OR B = 2)";
      const mutations = [{ table: "event_log", id: "1", command }];
      return server.repeat({ mutations, tenantIds: ["org_acme"], signal });
    };

    /** @scenario "A repeated delete reaches the rows of one organization alone" */
    it("limits it to the organization's rows", async () => {
      await repeat();

      expect(altered()).toEqual([
        expect.stringContaining("DELETE WHERE (A = 1 OR B = 2) AND `TenantId` IN {tenants:"),
      ]);
    });

    /** @scenario "A step the driver gave up on repeats no delete" */
    it("sends nothing once the driver gave the step up", async () => {
      await expect(repeat(AbortSignal.abort(new Error("the hold is over")))).rejects.toThrow(
        "the hold is over",
      );
      expect(altered()).toEqual([]);
    });
  });

  describe("when a move is about to start", () => {
    const answering = lines([{ table: "event_log", written: 7, read: 8, answered: 3 }]);
    const refused = { status: 500, code: "497", body: "Not enough privileges" };

    beforeEach(() => {
      const time = lines([{ at: 1_800_000_000 }]);
      answers.push(["AS answered", answering], ["nowInBlock()", time]);
    });

    /** @scenario "A move that may not read what it needs changes nothing" */
    it("goes on where every read is answered", async () => {
      await expect(server.assertReadable()).resolves.toBeUndefined();
    });

    /** @scenario "A move that may not read what it needs changes nothing" */
    it.each([
      "system.databases",
      "system.parts",
      "system.mutations",
      "system.one",
      "system.merge_tree_settings",
      "system.replicated_merge_tree_settings",
      "system.replicas",
      "system.replication_queue",
    ])("is refused %s and says so", async (table) => {
      answers = [[table, refused], ...answers];

      await expect(server.assertReadable()).rejects.toThrow(
        /^A move reads .*system\..* and cannot: Not enough privileges/,
      );
    });

    /** @scenario "A move that may not read what it needs changes nothing" */
    it("names a table whose replicas say nothing about it", async () => {
      answers = [["AS answered", lines([])], ...answers];

      await expect(server.assertReadable()).rejects.toThrow(
        "not each of 3 replicas answers for event_log",
      );
    });
  });

  /** @scenario "A table on one server only holds no writes up" */
  it("names no table a server fills for itself as moved, changed or deleted from", async () => {
    const tables = ["event_log", "lwql_project_keys", "lwql_api_key_tenant_map", "_helper"];
    const rows = tables.map((table) => ({ name: table, table, partitions: ["all"], id: "0" }));
    answers = [
      ["system.mutations", lines(rows.map((row) => ({ ...row, command: "(DELETE WHERE 1)" })))],
      ["system.parts", lines(rows)],
      ["SELECT name FROM system.tables", lines(rows)],
    ];
    const since = nowInstant();

    expect(await server.movedTables()).toEqual(["event_log"]);
    expect([...(await server.changedSince({ since })).keys()]).toEqual(["event_log"]);
    const { mutations, incomplete } = await server.mutationsSince({ since, tenantIds: ["a"] });
    expect(mutations.map(({ table }) => table)).toEqual(["event_log"]);
    expect(incomplete).toEqual(["event_log"]);
  });

  describe("when the driver waits for the rows of two tables", () => {
    /** Each answer in turn, the last one again and again. */
    const inTurn = (...each: object[][]) => {
      let next = 0;
      return () => lines(each[Math.min(next++, each.length - 1)] ?? []);
    };
    const log = (read: number, answered = 3) => [
      { table: "event_log", written: 7, read: 8, answered: 3 },
      { table: "stored_spans", written: 41, read, answered },
    ];
    const fetch = (id: string) => ({ id, table: "stored_spans" });
    const asked = (part: string) => sent.filter((statement) => statement.includes(part)).length;
    const settle = (withinMs?: number) =>
      server.settle({ tables: ["event_log", "stored_spans"], withinMs });

    /** @scenario "The driver waits until every replica has the rows written before it asked" */
    it("asks for both at once until the slowest replica read the log and fetched", async () => {
      answers.push(
        ["system.replicas", inTurn(log(40), log(41), log(42), log(43))],
        [
          "system.replication_queue",
          inTurn([fetch("a"), fetch("b")], [fetch("b"), fetch("later")], [fetch("later")]),
        ],
      );

      await settle();

      expect(asked("log_pointer")).toBe(3);
      expect(asked("system.replication_queue")).toBe(3);
      expect(sent.filter((statement) => statement.includes("ON CLUSTER"))).toEqual([
        expect.stringContaining("SYSTEM FLUSH ASYNC INSERT QUEUE"),
      ]);
    });

    /** @scenario "The driver waits until every replica has the rows written before it asked" */
    it.each([
      ["does not read the log", log(41), []],
      ["cannot reach the log", log(42, 2), []],
      ["does not fetch a part", log(42), [fetch("a")]],
    ])("stops by the table's name when a replica %s", async (_what, replicas, queue) => {
      answers.push(
        ["system.replicas", inTurn(replicas)],
        ["system.replication_queue", inTurn(queue)],
      );

      await expect(settle(300)).rejects.toThrow(
        "Not every replica of langwatch has the rows of stored_spans",
      );
    });

    /** @scenario "The driver waits until every replica has the rows written before it asked" */
    it("waits for the first rows of a table, whose log says 0 as an empty one does", async () => {
      const first = (read: number) => [{ table: "stored_spans", written: 0, read, answered: 3 }];
      answers.push(
        ["system.replicas", inTurn(first(0), first(0), first(1))],
        ["system.parts", lines([{ table: "stored_spans" }])],
      );

      await server.settle({ tables: ["stored_spans"] });

      expect(asked("log_pointer")).toBe(3);
    });

    /** @scenario "The driver waits until every replica has the rows written before it asked" */
    it("does not wait for a table that nothing was ever written to", async () => {
      const empty = { table: "stored_spans", written: 0, read: 0, answered: 3 };
      answers.push(["system.replicas", inTurn([...log(42).slice(0, 1), empty])]);

      await expect(settle(300)).resolves.toBeUndefined();
    });
  });
});

describe("given the disks of a target of three replicas", () => {
  const fits = (...free: number[]) => {
    const rows = free.map((left, i) => ({ replica: `r${i}`, free: left, total: 100 * 1024 ** 3 }));
    const query = async () => ({ json: async () => rows });
    return assertFits({
      target: { client: { query } as never, database: "shared", cluster: "main" },
      tables: ["event_log"],
      bytes: 5 * 1024 ** 3,
      minFreePercent: 10,
    });
  };

  /** @scenario "The fullest replica decides whether a copy fits" */
  it("starts where the fullest one keeps its part free", async () => {
    await expect(fits(40 * 1024 ** 3, 15 * 1024 ** 3)).resolves.toBeUndefined();
  });

  /** @scenario "The fullest replica decides whether a copy fits" */
  it("names the one that would not", async () => {
    await expect(fits(40 * 1024 ** 3, 14.9 * 1024 ** 3)).rejects.toThrow(
      "it needs 5.0 GiB and must leave 10% free, and r1 has 14.9 of 100.0 GiB free",
    );
  });

  /** @scenario "The fullest replica decides whether a copy fits" */
  it("names each disk that would not, also the one with more bytes free", async () => {
    const GIB = 1024 ** 3;
    const rows = [
      { replica: "r1, policy default", free: 100 * GIB, total: 10_240 * GIB },
      { replica: "r1, policy small", free: 50 * GIB, total: 100 * GIB },
    ];
    const client = { query: async () => ({ json: async () => rows }) } as never;

    await expect(
      assertFits({
        target: { client, database: "shared", cluster: "main" },
        tables: ["event_log"],
        bytes: 5 * GIB,
        minFreePercent: 10,
      }),
    ).rejects.toThrow("r1, policy default has 100.0 of 10240.0 GiB free. --min-free");
  });

  /** @scenario "The fullest replica decides whether a copy fits" */
  it("stops where none says how much it has", async () => {
    await expect(fits()).rejects.toThrow("does not say how much disk space it has");
  });
});

describe("given the memory of a server of three replicas", () => {
  const using = (...each: number[][]) => {
    const asked: string[] = [];
    const query = async ({ query }: { query: string }) => {
      asked.push(query);
      const used = each[Math.min(asked.length, each.length) - 1] ?? [];
      return { json: async () => used.map((n, i) => ({ replica: `r${i}`, used: n, limit: 100 })) };
    };
    const servers = [{ client: { query } as never, cluster: "main" }];
    const gate = (maxPercent: number) =>
      ServerMemoryGate.create({
        servers,
        maxPercent,
        say: () => undefined,
        waitAtMostMs: 100,
        pollMs: 5,
      });
    return { asked, gate };
  };

  /** @scenario "Each replica's memory decides whether a copy goes on" */
  it("waits until the fullest replica is below its part", async () => {
    const { asked, gate } = using([10, 10, 80], [10, 10, 79]);

    await gate(80).untilRoom();

    expect(asked).toHaveLength(2);
    expect(asked[0]).toContain("clusterAllReplicas('main', system.asynchronous_metrics)");
    expect(asked[0]).toContain("clusterAllReplicas('main', system.server_settings)");
  });

  /** @scenario "Each replica's memory decides whether a copy goes on" */
  it.each([
    ["does not say what it uses", [10, 0, 10]],
    ["gives no answer", []],
  ])("stops where a replica %s", async (_what, used) => {
    const { gate } = using(used);

    await expect(gate(80).assertReadable()).rejects.toThrow("does not say how much memory it uses");
    await expect(gate(80).untilRoom()).rejects.toThrow("does not say how much memory it uses");
  });

  /** @scenario "The copy takes little of the shared server unless told otherwise" */
  it("asks no server where the limit is lifted", async () => {
    const { asked, gate } = using([99]);

    await gate(0).assertReadable();
    await gate(0).untilRoom();

    expect(asked).toEqual([]);
  });
});

describe("given a table just made on a server of three replicas", () => {
  const servedBy = (...each: number[]) => {
    const asked: string[] = [];
    const query = async ({ query }: { query: string }) => {
      asked.push(query);
      return { json: async () => [{ serving: each[Math.min(asked.length, each.length) - 1] }] };
    };
    const server = { client: { query } as never, database: "own", cluster: "default", replicas: 3 };
    return {
      asked,
      wait: () => untilEveryReplicaServes({ server, table: "helper", withinMs: 300 }),
    };
  };

  /** @scenario "A new helper table is written only once every replica serves it" */
  it("waits until every replica serves it", async () => {
    const { asked, wait } = servedBy(1, 3);

    await wait();

    expect(asked).toHaveLength(2);
    expect(asked[0]).toContain("NOT is_readonly AND active_replicas >= ");
  });

  /** @scenario "A new helper table is written only once every replica serves it" */
  it("stops and says how many do", async () => {
    await expect(servedBy(2).wait()).rejects.toThrow("2 of 3 replicas serve the new table helper");
  });
});

describe("given the rows of one table on both servers", () => {
  const on = (...hosts: string[]) =>
    hosts.map((host) => ({ replica: `${host}:uuid`, partition: "202651", rows: 3, hash: "9" }));
  const compare = (source: ReturnType<typeof on>, target = on("new-1", "new-2")) =>
    differencesOf({ table: "spans", source, sourceReplicas: 3, target, targetReplicas: 2 });

  it("finds no difference where every replica holds the same rows", () => {
    expect(compare(on("old-1", "old-2", "old-3"))).toEqual([]);
  });

  it("names the replica of the new server that holds none", () => {
    expect(compare(on("old-1", "old-2", "old-3"), on("new-1"))).toMatchObject([
      { sourceRows: 3, targetRows: 0, replica: "a replica with no rows (2)" },
    ]);
  });

  /** @scenario "A replica of the old server that lacks a row stops the switch" */
  it.each([
    ["one replica of the old server lacks a row", 2, "old-2"],
    ["one replica of the old server holds none", 0, "a replica with no rows (3)"],
  ])("names the replica where %s", (_what, rows, replica) => {
    const behind = on("old-2").map((content) => ({ ...content, rows, hash: "5" }));
    const source = [...on("old-1", "old-3"), ...behind.filter((content) => content.rows > 0)];

    expect(compare(source)).toEqual([
      { table: "spans", partition: "202651", sourceRows: 3, targetRows: rows, replica },
    ]);
  });
});

describe("given two organizations whose servers have the same label", () => {
  /** @scenario "Two organizations with one label keep their own ways" */
  it("tells the way of one from the way of the other", () => {
    const [own, other] = ["org_a", "org_b"].map((organizationId) =>
      fenceLabelOf({ label: "acme", organizationId }),
    );
    const name = moveNameOf({ label: String(own), number: 1 });

    expect(isMoveNameOf({ label: String(own), name })).toBe(true);
    expect(isMoveNameOf({ label: String(other), name })).toBe(false);
  });
});
