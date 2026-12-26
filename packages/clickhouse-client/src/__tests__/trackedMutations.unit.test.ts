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

type Listed = { isDone: number; replicas: number; ageSeconds: number };

/** A server that lists `answers` in turn, the last one for good; `undefined` lists nothing. */
function serverOf({
  answers,
  cluster,
  replicas = 1,
}: {
  answers: readonly (Listed | undefined)[];
  cluster?: string;
  replicas?: number;
}) {
  const sent: string[] = [];
  const read: string[] = [];
  let asked = 0;
  const query = async <Row>({ sql, table }: QueryRequest) => {
    read.push(sql);
    if (table === "system.replicas") return { rows: [{ replicas, named: 1 }] as Row[] };
    if (table !== "system.mutations") return { rows: [] };
    const listed = answers[Math.min(asked, answers.length - 1)];
    asked += 1;
    const rows = listed === undefined ? [] : [{ command: COMMAND, failReason: "", ...listed }];
    return { rows: rows as Row[] };
  };
  const mutations = TrackedMutations.create({
    server: {
      query,
      sendOnce: async ({ sql }) => void sent.push(sql),
      clusterOf: async () => cluster,
    },
    waitMs: 0,
  });
  return { mutations, sent, read };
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

  it("asks again later the longer a delete has run, within two and a half minutes", () => {
    const retryAfter = (runningForMs: number) =>
      new ClickHouseMutationRunningError({ tables: ["stored_spans"], runningForMs }).retryAfterMs;

    expect(retryAfter(0)).toBeGreaterThanOrEqual(15_000);
    expect(retryAfter(0)).toBeLessThanOrEqual(18_750);
    expect(retryAfter(3_600_000)).toBeGreaterThanOrEqual(120_000);
    expect(retryAfter(3_600_000)).toBeLessThanOrEqual(150_000);
  });
});
