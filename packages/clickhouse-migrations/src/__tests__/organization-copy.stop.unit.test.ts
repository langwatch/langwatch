/** @vitest-environment node */

/**
 * Which server is told to end an insert that a stopped copy left.
 * Spec: specs/private-dataplane/clickhouse-organization-copy.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { describe, expect, it } from "vitest";

import { endStoppedInserts } from "../organization-copy.stop.ts";

type Client = Pick<ClickHouseClient, "query" | "command">;

/** A server where one insert runs until it is told to end it. */
function serverWith({ id, isFirst }: { id: string; isFirst: number }) {
  const commands: string[] = [];
  let isRunning = true;
  const client = {
    query: async ({ query }: { query: string }) => ({
      json: async () => {
        if (!isRunning) return query.includes("count") ? [{ count: 0, running: 0 }] : [];
        return query.includes("isFirst") ? [{ id, isFirst }] : [];
      },
    }),
    command: async ({ query }: { query: string }) => {
      commands.push(query);
      isRunning = false;
      return { query_id: "", response_headers: {}, http_status_code: 200 };
    },
  };
  return { commands, client };
}

describe("given an insert that a stopped copy left", () => {
  /** @scenario "The server that was sent an insert is told to end it" */
  it.each([
    { sentTo: "source", isFirst: { source: 1, target: 0 } },
    { sentTo: "target", isFirst: { source: 0, target: 1 } },
  ])("tells the $sentTo alone to end it", async ({ sentTo, isFirst }) => {
    const id = "langwatch-copy-1";
    const source = serverWith({ id, isFirst: isFirst.source });
    const target = serverWith({ id, isFirst: isFirst.target });
    await endStoppedInserts({
      source: { client: source.client as Client, cluster: undefined },
      target: { client: target.client as Client, cluster: undefined },
      database: "own",
      organizationId: "org_acme",
    });

    const told = { source: source.commands.length, target: target.commands.length };
    expect(told).toEqual({ source: 0, target: 0, [sentTo]: 1 });
  });
});
