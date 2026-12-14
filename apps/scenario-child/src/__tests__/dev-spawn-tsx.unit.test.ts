import { execFileSync } from "node:child_process";
import path from "node:path";

import { describe, expect, it } from "vitest";

/** The cwd the worker spawns a child with. */
const PACKAGE_ROOT = path.resolve(import.meta.dirname, "..", "..");

/** @see specs/scenarios/pre-compiled-child-process.feature */
describe("scenario child dev spawn", () => {
  describe("when the bundle is stale and the worker spawns node with the tsx loader", () => {
    it("resolves the tsx loader from this package root", () => {
      const output = execFileSync(
        process.execPath,
        ["--import", "tsx", "-e", 'process.stdout.write("ok")'],
        { cwd: PACKAGE_ROOT, encoding: "utf8" },
      );

      expect(output).toBe("ok");
    });
  });
});
