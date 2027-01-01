import { createServer } from "node:net";

/** Below the ports the system hands to outgoing connections and to a bind on port 0. */
const RANGE = { from: 20_000, count: 12_000 };

/**
 * A port for a process a test starts later. Nothing that asks the system for a port can take it
 * in between, which a port the system gave out and took back does not promise.
 */
export async function freePort(): Promise<number> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const candidate = RANGE.from + Math.floor(Math.random() * RANGE.count);
    if (await isBindable(candidate)) return candidate;
  }
  throw new Error("no free port in the test range");
}

/** Asked on every address, as the servers under test bind. */
function isBindable(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(false));
    probe.listen(port, () => probe.close(() => resolve(true)));
  });
}
