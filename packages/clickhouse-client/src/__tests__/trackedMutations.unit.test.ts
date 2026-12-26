/** @vitest-environment node */

/**
 * What a tracked mutation makes of the server's answers a single local server cannot give.
 * Spec: packages/clickhouse-client/specs/tracked-mutations.feature
 */
import { describe, expect, it } from "vitest";

import type { QueryRequest } from "../query.ts";
import {
  ClickHouseMutationFailedError,
  ClickHouseMutationRunningError,
  type TrackedMutation,
  TrackedMutations,
} from "../trackedMutations.ts";

const DELETE: TrackedMutation = {
  tenantId: "project-1",
  table: "stored_spans",
  change: "DELETE",
  where: "TenantId = {tenantId:String} AND TraceId IN {traceIds:Array(String)}",
  params: { tenantId: "project-1", traceIds: ["trace-1"] },
};
const COMMAND = "(DELETE WHERE TraceId IN _CAST(['trace-1'], 'Array(String)'))";
const DAY_SECONDS = 24 * 3_600;

type Listed = { isDone: number; replicas: number; ageSeconds: number };

/** A server that lists `answers` in turn, the last one for good; `undefined` lists nothing. */
function serverOf({
  answers,
  cluster,
  replicas = 1,
  named = 1,
  isTooSlow = false,
}: {
  answers: readonly (Listed | undefined)[];
  cluster?: string;
  replicas?: number;
  /** How many servers it lists under the cluster's name. */
  named?: number;
  /** Whether it runs out of time looking for rows left. */
  isTooSlow?: boolean;
}) {
  const unknown: { cluster: string; replicas: number }[] = [];
  const sent: string[] = [];
  const read: string[] = [];
  let asked = 0;
  const query = async <Row>({ sql, table, params }: QueryRequest) => {
    read.push(sql);
    if (table === "system.replicas") return { rows: [{ replicas, named }] as Row[] };
    if (table !== "system.mutations") {
      if (isTooSlow) throw Object.assign(new Error("Timeout exceeded"), { code: "159" });
      return { rows: [] };
    }
    const mark = Array.isArray(params?.marks) ? String(params.marks[0]) : "";
    const listed = answers[Math.min(asked, answers.length - 1)];
    asked += 1;
    const rows =
      listed === undefined
        ? []
        : [{ id: String(asked), mark, command: COMMAND, failReason: "", ...listed }];
    return { rows: rows as Row[] };
  };
  const mutations = TrackedMutations.create({
    server: {
      query,
      sendOnce: async ({ sql }) => void sent.push(sql),
      clusterOf: async () => cluster,
      clusterUnknown: (server) => void unknown.push(server),
    },
    waitMs: 0,
  });
  return { mutations, sent, read, unknown };
}

describe("TrackedMutations", () => {
  /** @scenario A delete that runs for more than a day is a failure */
  it("fails a delete the server has run for more than a day, naming how long", async () => {
    const { mutations, sent } = serverOf({
      answers: [{ isDone: 0, replicas: 1, ageSeconds: 26 * 3_600 }],
    });

    const asked = mutations.run({ mutations: [DELETE] });

    await expect(asked).rejects.toBeInstanceOf(ClickHouseMutationFailedError);
    await expect(asked).rejects.toThrow("26 hours");
    expect(sent).toEqual([]);
  });

  describe("given a server of two replicas", () => {
    /** @scenario A delete is done only when every replica finished it */
    it("waits while one replica still deletes, or has not listed the delete yet", async () => {
      for (const behind of [
        { isDone: 0, replicas: 2, ageSeconds: 5 },
        { isDone: 1, replicas: 1, ageSeconds: 5 },
      ]) {
        const { mutations, sent } = serverOf({
          answers: [behind],
          cluster: "main",
          replicas: 2,
        });
        await expect(mutations.run({ mutations: [DELETE] })).rejects.toBeInstanceOf(
          ClickHouseMutationRunningError,
        );
        expect(sent).toEqual([]);
      }

      const { mutations, read } = serverOf({
        answers: [{ isDone: 1, replicas: 2, ageSeconds: 5 }],
        cluster: "main",
        replicas: 2,
      });
      await mutations.run({ mutations: [DELETE] });
      expect(read.some((sql) => sql.includes("clusterAllReplicas"))).toBe(true);
    });

    /** @scenario A server its cluster lists twice is counted once */
    it("counts the servers that answer, not the rows", async () => {
      const { mutations, read } = serverOf({
        answers: [{ isDone: 1, replicas: 2, ageSeconds: 5 }],
        cluster: "main",
        replicas: 2,
      });

      await mutations.run({ mutations: [DELETE] });

      expect(read.join()).toContain("toUInt32(uniqExact(hostName(), tcpPort())) AS replicas");
    });
  });

  /** @scenario A server of one replica is asked alone */
  it("reads only the server's own list when it has one replica", async () => {
    const { mutations, read } = serverOf({
      answers: [undefined, { isDone: 1, replicas: 1, ageSeconds: 0 }],
      cluster: "main",
      replicas: 1,
    });

    await mutations.run({ mutations: [DELETE] });

    expect(read.some((sql) => sql.includes("clusterAllReplicas"))).toBe(false);
  });

  /** @scenario "A server that does not know the cluster's name is asked alone, with a warning" */
  it("warns once and reads one replica's list when the cluster's name is unknown", async () => {
    const { mutations, read, unknown } = serverOf({
      answers: [{ isDone: 1, replicas: 1, ageSeconds: 5 }],
      cluster: "elsewhere",
      replicas: 2,
      named: 0,
    });

    await mutations.run({ mutations: [DELETE] });
    await mutations.run({ mutations: [DELETE] });

    expect(read.some((sql) => sql.includes("clusterAllReplicas"))).toBe(false);
    expect(unknown).toEqual([{ cluster: "elsewhere", replicas: 2 }]);
  });

  describe("given a server too slow to look for rows left", () => {
    /** @scenario A check for rows left that takes too long counts as none for a day */
    it("sends nothing for a delete that finished within the last day", async () => {
      const { mutations, sent } = serverOf({
        answers: [{ isDone: 1, replicas: 1, ageSeconds: DAY_SECONDS - 1 }],
        isTooSlow: true,
      });

      await mutations.run({ mutations: [DELETE] });

      expect(sent).toEqual([]);
    });

    /** @scenario A check for rows left that takes too long after a day sends the delete again */
    it("sends a delete that finished more than a day ago once more", async () => {
      const { mutations, sent } = serverOf({
        answers: [
          { isDone: 1, replicas: 1, ageSeconds: DAY_SECONDS },
          { isDone: 1, replicas: 1, ageSeconds: 0 },
        ],
        isTooSlow: true,
      });

      await mutations.run({ mutations: [DELETE] });

      expect(sent).toHaveLength(1);
    });
  });

  it("asks again later the longer a delete has run, within two and a half minutes", () => {
    const retryAfter = (runningForMs: number) =>
      new ClickHouseMutationRunningError({ tables: ["stored_spans"], runningForMs }).retryAfterMs;

    expect(retryAfter(0)).toBeGreaterThanOrEqual(15_000);
    expect(retryAfter(0)).toBeLessThanOrEqual(18_750);
    expect(retryAfter(3_600_000)).toBeGreaterThanOrEqual(120_000);
    expect(retryAfter(3_600_000)).toBeLessThanOrEqual(150_000);
  });
});
