/**
 * Spec: specs/ci/integration-test-lanes.feature
 */
import { PassThrough } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";

import { describe, expect, it } from "vitest";

import { readLogUpToMarker } from "./support/read-log-up-to-marker.ts";

const SCAN = "LOG:  statement: COPY (SELECT id FROM approved_view) TO STDOUT\n";

describe("readLogUpToMarker", () => {
  describe("given a stream that stays silent for a while before the log arrives", () => {
    /** @scenario "The PostgreSQL log is read up to a statement the test logged itself" */
    it("returns every line up to the marker's own", async () => {
      const stream = new PassThrough();
      const read = readLogUpToMarker({ stream, marker: "marker-1" });

      await sleep(600);
      stream.write(SCAN);
      await sleep(600);
      stream.write("LOG:  statement: SELECT 'mark");
      stream.write("er-1'\nLOG:  statement: SELECT 'later'\n");

      await expect(read).resolves.toBe(`${SCAN}LOG:  statement: SELECT 'marker-1'\n`);
      expect(stream.destroyed).toBe(true);
    });
  });

  describe("given a stream that never holds the marker", () => {
    it("fails when the stream ends", async () => {
      const stream = new PassThrough();
      const read = readLogUpToMarker({ stream, marker: "marker-1" });
      stream.end(SCAN);
      await expect(read).rejects.toThrow("The stream ended");
    });

    it("fails when the wait runs out", async () => {
      const stream = new PassThrough();
      stream.write(SCAN);
      await expect(readLogUpToMarker({ stream, marker: "marker-1", waitMs: 20 })).rejects.toThrow(
        "20 ms passed",
      );
    });
  });
});
