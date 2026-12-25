/**
 * Starts a reused test container from one test process at a time. Testcontainers only takes turns
 * inside a process: two can find one container created but not running, and both start it. The
 * later start is refused (HTTP 304), and the earlier one may run before its config files are in.
 */
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";

const PORT_BASE = 28_000;
const PORT_SPAN = 2_000;
const POLL_MS = 100;
const DEFAULT_WAIT_MS = 180_000;

/** The turn is a loopback port, so the kernel gives it back when a process dies holding it. */
function takeTurn({ port }: { port: number }): Promise<Server | undefined> {
  return new Promise((resolve, reject) => {
    const server = createServer((socket) => socket.destroy());
    server.once("error", (error: NodeJS.ErrnoException) =>
      error.code === "EADDRINUSE" ? resolve(undefined) : reject(error),
    );
    server.listen({ host: "127.0.0.1", port, exclusive: true }, () => resolve(server));
  });
}

/**
 * Runs `start` when no other test process is starting a container under `key`. Two keys that
 * share a port only wait for each other.
 */
export async function startOneAtATime<T>({
  key,
  start,
  waitMs = DEFAULT_WAIT_MS,
}: {
  key: string;
  start: () => Promise<T>;
  waitMs?: number;
}): Promise<T> {
  const port = PORT_BASE + (createHash("sha256").update(key).digest().readUInt32BE(0) % PORT_SPAN);
  const deadline = performance.now() + waitMs;
  let turn = await takeTurn({ port });
  while (!turn) {
    if (performance.now() > deadline) {
      throw new Error(
        `Port ${port} was still taken after ${waitMs} ms, so the test container ${key} never got its turn to start`,
      );
    }
    await sleep(POLL_MS);
    turn = await takeTurn({ port });
  }
  const held = turn;
  try {
    return await start();
  } finally {
    await new Promise((resolve) => held.close(resolve));
  }
}
