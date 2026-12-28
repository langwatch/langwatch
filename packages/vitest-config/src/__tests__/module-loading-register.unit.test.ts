import { execFileSync, fork } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

const HOOKS_DIR = fileURLToPath(new URL("../module-loading-cache", import.meta.url));
const created: string[] = [];

afterEach(() => {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A workspace of its own with a copy of the hooks, so the real cache is never touched. */
function workspace() {
  const root = mkdtempSync(join(tmpdir(), "module-loading-register-"));
  created.push(root);
  const pkg = join(root, "node_modules", "left-pad");
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(root, "pnpm-lock.yaml"), "lockfileVersion: 9\n");
  writeFileSync(join(pkg, "one.js"), "module.exports = 1;\n");
  writeFileSync(join(pkg, "two.js"), "module.exports = 2;\n");
  const pointPackageAt = (main: string) =>
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "left-pad", main }));
  pointPackageAt("one.js");
  cpSync(HOOKS_DIR, join(root, "hooks"), { recursive: true });
  const esm = join(root, "node_modules", "esm-pkg");
  const cjs = join(root, "node_modules", "cjs-pkg");
  mkdirSync(esm, { recursive: true });
  mkdirSync(cjs, { recursive: true });
  writeFileSync(
    join(esm, "package.json"),
    '{"name":"esm-pkg","type":"module","exports":"./index.js"}',
  );
  writeFileSync(
    join(esm, "index.js"),
    'import { two } from "./two.js";\nexport const three = 1 + two;\n',
  );
  writeFileSync(join(esm, "two.js"), "export const two = 2;\n");
  writeFileSync(join(cjs, "package.json"), '{"name":"cjs-pkg","main":"index.js"}');
  writeFileSync(join(cjs, "index.js"), 'module.exports = require("esm-pkg").three;\n');
  const cjsRequiringEsm = join(root, "cjs-requiring-esm.mjs");
  writeFileSync(cjsRequiringEsm, 'import three from "cjs-pkg";\nconsole.log(three);\n');
  const entry = join(root, "main.mjs");
  // esm-pkg gives the sources file an entry: Node reads imported CommonJS again itself.
  writeFileSync(entry, 'import "esm-pkg";\nimport pad from "left-pad";\nconsole.log(pad);\n');
  const exitOnSigterm = join(root, "sigterm.mjs");
  writeFileSync(
    exitOnSigterm,
    'import "esm-pkg";\nimport "left-pad";\nprocess.kill(process.pid, "SIGTERM");\nsetTimeout(() => {}, 5000);\n',
  );
  const register = pathToFileURL(join(root, "hooks", "register.ts")).href;
  return {
    root,
    entry,
    cjsRequiringEsm,
    exitOnSigterm,
    register,
    pointPackageAt,
    cacheFiles: () => {
      const dir = join(root, "node_modules", ".cache", "vitest-module-loading");
      return existsSync(dir) ? readdirSync(dir) : [];
    },
    run: (withCache: boolean, script = entry) =>
      execFileSync(process.execPath, [...(withCache ? ["--import", register] : []), script], {
        cwd: root,
        encoding: "utf8",
        // CI sets FORCE_COLOR, which makes console.log colour the printed number.
        env: { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1" },
      }).trim(),
  };
}

describe("register.ts", () => {
  describe("when a worker exits normally", () => {
    /** @scenario "A later worker reads what an earlier worker saved to disk" */
    it("saves what it learned, and a later process resolves from the saved file", () => {
      const { run, pointPackageAt, cacheFiles } = workspace();

      expect(run(true)).toBe("1");
      expect(cacheFiles()).toHaveLength(2);

      // Resolutions are answered from the saved file, not checked again (see ADR-183).
      pointPackageAt("two.js");
      expect(run(true)).toBe("1");
      expect(run(false)).toBe("2");
    });
  });

  describe("when an imported CommonJS package requires an ES module", () => {
    /** @scenario "An imported CommonJS file that requires an ES module loads from a warm cache" */
    it("loads it again in a later process that starts with the saved cache", () => {
      const { run, cjsRequiringEsm, cacheFiles } = workspace();

      expect(run(true, cjsRequiringEsm)).toBe("3");
      expect(cacheFiles()).toHaveLength(2);
      expect(run(true, cjsRequiringEsm)).toBe("3");
    });
  });

  describe("when a forked worker is ended with SIGTERM", () => {
    /** @scenario "A forked worker ended with SIGTERM still saves its cache" */
    it("saves, then still ends by the signal", async () => {
      const { root, exitOnSigterm, register, cacheFiles } = workspace();
      const child = fork(exitOnSigterm, [], {
        cwd: root,
        execArgv: ["--import", register],
        stdio: "ignore",
      });

      const signal = await new Promise((resolve) =>
        child.once("exit", (_code, sig) => resolve(sig)),
      );

      expect(cacheFiles()).toHaveLength(2);
      expect(signal).toBe("SIGTERM");
    });
  });
});
