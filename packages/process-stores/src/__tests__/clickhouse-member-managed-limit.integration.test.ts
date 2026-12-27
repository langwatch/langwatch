/**
 * @vitest-environment node
 * A local HTTP server stands in for a managed ClickHouse: it states how many statements it runs
 * at once and refuses the next one, as the service does.
 * Spec: specs/private-dataplane/clickhouse-managed-server.feature
 */
import { createServer, type Server } from "node:http";

import type * as Observability from "@langwatch/observability";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildClickHouse } from "../clickhouse-member.ts";
import type { ClickHouseConfig } from "../config.ts";

const log = vi.hoisted(() => ({
  warn: vi.fn((_fields: Record<string, unknown>, _message: string) => undefined),
}));
vi.mock("@langwatch/observability", async (importOriginal) => {
  const original = await importOriginal<typeof Observability>();
  return {
    ...original,
    createLogger: (name: string) =>
      Object.assign(Object.create(original.createLogger(name)), { warn: log.warn }),
  };
});

const ORGANIZATION = "org_1";
const HOLD_MS = 40;
const SHARED_URL = "http://shared.invalid:8123/langwatch";

describe("given an organisation's own server that runs 20 statements at once", () => {
  let server: Server;
  let url: string;
  let inFlight: number;
  let peak: number;
  let refused: number;
  let limitReads: number;
  let answersLimit: boolean;
  let serverLimit: string;
  const members: ReturnType<typeof buildClickHouse>[] = [];

  beforeEach(async () => {
    inFlight = 0;
    peak = 0;
    refused = 0;
    limitReads = 0;
    answersLimit = true;
    serverLimit = "0";
    server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk: Buffer) => (body += chunk.toString()));
      request.on("end", () => {
        response.setHeader("Content-Type", "application/x-ndjson");
        if (body.includes("max_concurrent_queries_for_all_users")) {
          limitReads += 1;
          response.statusCode = answersLimit ? 200 : 500;
          response.end(answersLimit ? '{"max":"20"}\n{"max":"0"}\n' : "Code: 497. (ACCESS_DENIED)");
          return;
        }
        if (body.includes("system.server_settings")) {
          response.statusCode = serverLimit === "refused" ? 500 : 200;
          response.end(serverLimit === "refused" ? "Code: 497." : `{"max":"${serverLimit}"}\n`);
          return;
        }
        if (inFlight >= 20) {
          refused += 1;
          response.statusCode = 500;
          response.setHeader("X-ClickHouse-Exception-Code", "202");
          response.end("Code: 202. DB::Exception: (TOO_MANY_SIMULTANEOUS_QUERIES)");
          return;
        }
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        setTimeout(() => {
          inFlight -= 1;
          response.end();
        }, HOLD_MS);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("No port was bound.");
    url = `http://127.0.0.1:${address.port}/acme`;
  });

  afterEach(async () => {
    await Promise.all(members.splice(0).map(async (member) => member.close?.()));
    await new Promise((resolve) => server.close(resolve));
  });

  const open = ({
    isManaged,
    poolSizing,
  }: {
    isManaged: boolean;
    poolSizing?: ClickHouseConfig["poolSizing"];
  }) => {
    const member = buildClickHouse({
      config: {
        url: SHARED_URL,
        privateRoutes: [{ organizationId: ORGANIZATION, url, ...(isManaged ? { isManaged } : {}) }],
        ...(poolSizing === undefined ? {} : { poolSizing }),
      },
      directory: { organizationForTenant: () => Promise.resolve(ORGANIZATION) },
    });
    members.push(member);
    return (count: number) =>
      Promise.all(
        Array.from({ length: count }, (_, index) =>
          member.value.query({
            tenantId: "project-1",
            sql: `SELECT ${index}`,
            // A bound probe that reads no tenant table.
            SKIP_TENANT_CHECK: true,
          }),
        ),
      );
  };

  describe("when it is managed and more statements than that are sent at once", () => {
    /** @scenario "A process sends a managed server no more statements than its share of the limit" */
    it("sends its share of the limit at most, and none is refused", async () => {
      const burst = open({ isManaged: true });
      await burst(1);
      await vi.waitFor(() => expect(limitReads).toBe(1));

      expect(await burst(60)).toHaveLength(60);

      // 70% of 20, less the quarter kept for inserts.
      expect(peak).toBe(10);
      expect(refused).toBe(0);
      expect(limitReads).toBe(1);
    });

    /** @scenario "A process sends a managed server no more statements than its share of the limit" */
    it("divides the limit by the processes that share it", async () => {
      const burst = open({ isManaged: true, poolSizing: { replicas: 3 } });
      await burst(1);
      await vi.waitFor(() => expect(limitReads).toBe(1));

      await burst(20);

      expect(peak).toBe(3);
    });

    /** @scenario "A process sends a managed server no more statements than its share of the limit" */
    it.each([
      ["12", 6],
      ["refused", 10],
    ])("counts a server-wide limit of %s", async (limit, expected) => {
      serverLimit = limit;
      const burst = open({ isManaged: true });
      await burst(1);
      await vi.waitFor(() => expect(limitReads).toBe(1));

      await burst(60);

      expect(peak).toBe(expected);
    });
  });

  describe("when it is managed and does not say how many it runs", () => {
    /** @scenario "A managed server whose limit cannot be read is sent few statements at once" */
    it("answers every statement, one read at a time", async () => {
      answersLimit = false;
      log.warn.mockClear();

      expect(await open({ isManaged: true })(12)).toHaveLength(12);

      expect(peak).toBe(1);
      expect(log.warn).toHaveBeenCalledWith(
        expect.objectContaining({ instance: ORGANIZATION }),
        expect.stringContaining("did not answer its statement limit"),
      );
    });

    /** @scenario "A managed server whose limit cannot be read is sent few statements at once" */
    it("raises the bound once a later read is answered", async () => {
      answersLimit = false;
      const timers = vi.spyOn(globalThis, "setTimeout");
      const retryOf = () => timers.mock.calls.find(([, delay]) => delay === 30_000)?.[0];
      const burst = open({ isManaged: true });
      await burst(1);
      await vi.waitFor(() => expect(retryOf()).toBeDefined());
      const retry = retryOf();
      timers.mockRestore();

      answersLimit = true;
      retry?.();
      await vi.waitFor(() => expect(limitReads).toBe(2));
      await burst(60);

      expect(peak).toBe(10);
    });
  });

  describe("when it is self-run", () => {
    /** @scenario "A self-run private server keeps the configured bound" */
    it("reads no limit and sends as many as configured", async () => {
      await open({ isManaged: false, poolSizing: { override: 16 } })(40);

      expect(limitReads).toBe(0);
      expect(peak).toBe(12);
    });
  });
});
