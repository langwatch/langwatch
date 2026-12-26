import type { Readable } from "node:stream";
import { clearTimeout, setTimeout } from "node:timers";

/**
 * Reads a followed log stream to the end of the line that holds `marker`. The caller makes the
 * server log the marker first, so all it logged before is in the answer. Waiting for a quiet
 * stream instead returns an empty or cut-off log when Docker is slow to send it.
 */
export function readLogUpToMarker({
  stream,
  marker,
  waitMs = 30_000,
}: {
  stream: Readable;
  marker: string;
  waitMs?: number;
}): Promise<string> {
  return new Promise((resolve, reject) => {
    let log = "";
    const stop = () => {
      clearTimeout(timer);
      stream.destroy();
    };
    const fail = (reason: string) => {
      stop();
      reject(
        new Error(`${reason} before the log held "${marker}" (${log.length} characters read)`),
      );
    };
    const timer = setTimeout(() => fail(`${waitMs} ms passed`), waitMs);
    stream.on("data", (chunk: Buffer | string) => {
      log += chunk.toString();
      const at = log.indexOf(marker);
      const lineEnd = at === -1 ? -1 : log.indexOf("\n", at);
      if (lineEnd === -1) return;
      stop();
      resolve(log.slice(0, lineEnd + 1));
    });
    stream.on("end", () => fail("The stream ended"));
    stream.on("error", (error) => fail(`The stream failed (${error.message})`));
  });
}
