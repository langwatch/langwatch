import { once } from "node:events";
import { createServer } from "node:net";

import { describe, expect, it } from "vitest";

import { holdTestClickHouseServer, portOf } from "../clickhouse-server-lock.ts";

/** Linux's default `net.ipv4.ip_local_port_range` starts here. */
const FIRST_EPHEMERAL_PORT = 32_768;

describe("the hold on a test ClickHouse server", () => {
  /** @scenario "The hold on a ClickHouse server uses a port no other process is handed" */
  it("takes its port from below the range Linux hands out", () => {
    const ports = Array.from({ length: 5_000 }, (_, index) =>
      portOf({ key: `localhost:${32_768 + index}` }),
    );

    expect(Math.min(...ports)).toBeGreaterThan(1_023);
    expect(Math.max(...ports)).toBeLessThan(FIRST_EPHEMERAL_PORT);
  });

  describe("when another program listens on the port", () => {
    /** @scenario "A port held by another program fails the suite with its number" */
    it("names the port and the server in the error", async () => {
      const key = "foreign-holder.test:8123";
      const port = portOf({ key });
      const foreign = createServer((socket) => socket.end("something else\n"));
      foreign.listen({ host: "127.0.0.1", port });
      await once(foreign, "listening");

      try {
        await expect(holdTestClickHouseServer({ url: `http://${key}` })).rejects.toThrow(
          `Port ${port} holds no ClickHouse test hold for ${key}; free it to run the suite`,
        );
      } finally {
        foreign.close();
      }
    });
  });
});
