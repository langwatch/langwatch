import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  buildOnce,
  cachedBinaryIsUsable,
  digestGoSources,
  readStamp,
  writeStamp,
} from "../nlpgo-binary-stamp.ts";

/**
 * Binds specs/ci/nlpgo-test-binary-reuse.feature. Uses a real temp tree,
 * not a mocked fs: the bug guarded against was filesystem-semantics (git
 * doesn't restore mtimes), unobservable through a mocked filesystem.
 */
describe("nlpgo test binary stamp", () => {
  let root: string;
  let watchDirs: string[];
  let watchFiles: string[];

  const write = (relative: string, contents: string) => {
    const full = path.join(root, relative);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, contents);
    return full;
  };

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "nlpgo-stamp-"));
    watchDirs = [
      path.join(root, "services", "nlpgo"),
      path.join(root, "cmd", "service"),
      path.join(root, "pkg"),
      path.join(root, "sdks", "go"),
    ];
    watchFiles = [path.join(root, "go.mod"), path.join(root, "go.sum"), path.join(root, "go.work")];
    write("services/nlpgo/main.go", "package main\n");
    write("services/nlpgo/inner/util.go", "package inner\n");
    write("cmd/service/main.go", "package main\n");
    write("go.mod", "module example.com/x\n");
    write("go.work", "go 1.24\n");
    write("sdks/go/prompts/prompts.go", "package prompts\n");
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  describe("given a cached binary and a digest of the sources it was built from", () => {
    let binaryPath: string;
    let stampPath: string;

    beforeEach(() => {
      binaryPath = write(".vitest-tmp/nlpgo-test", "binary");
      stampPath = `${binaryPath}.stamp`;
      writeStamp(stampPath, digestGoSources({ watchDirs, watchFiles, root }));
    });

    /** @scenario "A checkout does not on its own force a rebuild" */
    it("reuses the binary when checkout has moved every source mtime past it", () => {
      // What actions/checkout does to a tree: every source file is written
      // fresh, so it carries a time far newer than the restored binary.
      const future = new Date(Date.now() + 60_000);
      for (const relative of [
        "services/nlpgo/main.go",
        "services/nlpgo/inner/util.go",
        "cmd/service/main.go",
      ]) {
        utimesSync(path.join(root, relative), future, future);
      }

      expect(
        cachedBinaryIsUsable({
          binaryPath,
          stampPath,
          currentDigest: digestGoSources({ watchDirs, watchFiles, root }),
        }),
      ).toBe(true);
    });

    /** @scenario "A change to anything the service is built from rebuilds it" */
    it("rebuilds when a Go source changed", () => {
      write("services/nlpgo/main.go", "package main\n// edited\n");

      expect(
        cachedBinaryIsUsable({
          binaryPath,
          stampPath,
          currentDigest: digestGoSources({ watchDirs, watchFiles, root }),
        }),
      ).toBe(false);
    });

    /** @scenario "A change to anything the service is built from rebuilds it" */
    it("records the current digest when the stamp is rewritten", () => {
      write("services/nlpgo/main.go", "package main\n// edited\n");
      const rebuilt = digestGoSources({ watchDirs, watchFiles, root });
      writeStamp(stampPath, rebuilt);

      expect(readStamp(stampPath)).toBe(rebuilt);
      expect(cachedBinaryIsUsable({ binaryPath, stampPath, currentDigest: rebuilt })).toBe(true);
    });

    // The stamp is written only AFTER a build succeeds, so a failed compile
    // leaves the previous one in place. What the next run then sees is a stamp
    // that disagrees with the current sources — and it must rebuild rather than
    // run whatever binary happens to be sitting there.
    /** @scenario "A failed compile is not recorded as a success" */
    it("rebuilds when the stamp still describes the sources before the change", () => {
      write("services/nlpgo/main.go", "package main\n// the edit that failed\n");

      expect(
        cachedBinaryIsUsable({
          binaryPath,
          stampPath,
          currentDigest: digestGoSources({ watchDirs, watchFiles, root }),
        }),
      ).toBe(false);
      // And the stale stamp is still exactly what it was — nothing recorded a
      // success that did not happen.
      expect(readStamp(stampPath)).not.toBe(digestGoSources({ watchDirs, watchFiles, root }));
    });

    /** @scenario "A record restored without its binary rebuilds" */
    it("rebuilds when the binary is missing", () => {
      rmSync(binaryPath);

      expect(
        cachedBinaryIsUsable({
          binaryPath,
          stampPath,
          currentDigest: digestGoSources({ watchDirs, watchFiles, root }),
        }),
      ).toBe(false);
    });
  });

  /** @scenario "A binary restored without its provenance rebuilds" */
  it("rebuilds a binary that has no stamp beside it", () => {
    const binaryPath = write(".vitest-tmp/nlpgo-test", "binary");

    expect(
      cachedBinaryIsUsable({
        binaryPath,
        stampPath: `${binaryPath}.stamp`,
        currentDigest: digestGoSources({ watchDirs, watchFiles, root }),
      }),
    ).toBe(false);
  });

  describe("given a digest of the current sources", () => {
    let before: string;

    beforeEach(() => {
      before = digestGoSources({ watchDirs, watchFiles, root });
    });

    /** @scenario "A change to anything the service is built from rebuilds it" */
    it("changes when a Go file is added", () => {
      write("services/nlpgo/added.go", "package main\n");
      expect(digestGoSources({ watchDirs, watchFiles, root })).not.toBe(before);
    });

    /** @scenario "A change to anything the service is built from rebuilds it" */
    it("changes when a Go file is removed", () => {
      rmSync(path.join(root, "services/nlpgo/inner/util.go"));
      expect(digestGoSources({ watchDirs, watchFiles, root })).not.toBe(before);
    });

    /** @scenario "A file that changed in name only still rebuilds" */
    it("changes when a Go file is renamed but keeps its bytes", () => {
      rmSync(path.join(root, "services/nlpgo/inner/util.go"));
      write("services/nlpgo/inner/renamed.go", "package inner\n");

      expect(digestGoSources({ watchDirs, watchFiles, root })).not.toBe(before);
    });

    /** @scenario "A restored binary is reused when nothing changed" */
    it("is unchanged when a file's mtime moves but its bytes do not", () => {
      const future = new Date(Date.now() + 60_000);
      utimesSync(path.join(root, "services/nlpgo/main.go"), future, future);

      expect(digestGoSources({ watchDirs, watchFiles, root })).toBe(before);
    });

    /** @scenario "Documentation alongside the service does not rebuild it" */
    it("is unchanged when a README appears under a watched tree", () => {
      write("services/nlpgo/README.md", "# notes\n");
      expect(digestGoSources({ watchDirs, watchFiles, root })).toBe(before);
    });

    // The module files sit at the repo root, outside every watched tree, and a
    // dependency bump or a `replace` retarget changes what compiles without
    // touching one .go file. Watching only the trees reused a stale binary.
    /** @scenario "A change to anything the service is built from rebuilds it" */
    it("changes when a dependency in the root go.mod changes", () => {
      write("go.mod", "module example.com/x\nrequire example.com/dep v1.2.3\n");
      expect(digestGoSources({ watchDirs, watchFiles, root })).not.toBe(before);
    });

    /** @scenario "A change to anything the service is built from rebuilds it" */
    it("changes when the workspace file changes", () => {
      write("go.work", "go 1.24\nuse ./sdks/go\n");
      expect(digestGoSources({ watchDirs, watchFiles, root })).not.toBe(before);
    });

    // The engine imports the Go SDK, and the root go.mod `replace`s it to
    // ./sdks/go — so it compiles in from the working tree.
    /** @scenario "A change to anything the service is built from rebuilds it" */
    it("changes when the Go SDK changes", () => {
      write("sdks/go/prompts/prompts.go", "package prompts\n// edited\n");
      expect(digestGoSources({ watchDirs, watchFiles, root })).not.toBe(before);
    });

    /** @scenario "A change to anything the service is built from rebuilds it" */
    it("changes when a module file appears that was not there before", () => {
      write("go.sum", "example.com/dep v1.2.3 h1:abc=\n");
      expect(digestGoSources({ watchDirs, watchFiles, root })).not.toBe(before);
    });
  });

  describe("when a watched directory does not exist", () => {
    /** @scenario "A checkout does not on its own force a rebuild" */
    it("digests the trees that do exist rather than throwing", () => {
      const withMissing = [...watchDirs, path.join(root, "does", "not", "exist")];

      expect(digestGoSources({ watchDirs: withMissing, watchFiles, root })).toBe(
        digestGoSources({ watchDirs, watchFiles, root }),
      );
    });
  });
});

describe("building the nlpgo test binary once", () => {
  let dir: string;
  let lockPath: string;
  let builtMarker: string;
  let builds: number;

  const isBuilt = () => existsSync(builtMarker);
  const build = () => {
    builds += 1;
    writeFileSync(builtMarker, "binary");
  };

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "nlpgo-build-once-"));
    lockPath = path.join(dir, "nlpgo-test.lock");
    builtMarker = path.join(dir, "nlpgo-test");
    builds = 0;
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  describe("given another process is compiling the binary", () => {
    /** @scenario "A test waits for a compile already running and reuses its binary" */
    it("waits for that compile and does not compile again", async () => {
      // A real second process holds the lock, as a sibling vitest worker would.
      const holder = spawn(
        process.execPath,
        [
          "-e",
          [
            "const fs = require('node:fs');",
            "const [lock, built] = process.argv.slice(1);",
            "fs.mkdirSync(lock);",
            "fs.writeFileSync(lock + '/pid', String(process.pid));",
            "setTimeout(() => { fs.writeFileSync(built, 'binary'); fs.rmSync(lock, { recursive: true }); }, 1500);",
          ].join(""),
          lockPath,
          builtMarker,
        ],
        { stdio: "ignore" },
      );
      const exited = new Promise((resolve) => holder.once("exit", resolve));
      while (!existsSync(path.join(lockPath, "pid"))) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }

      buildOnce({ lockPath, isBuilt, build, timeoutMs: 30_000, pollMs: 50 });
      await exited;

      expect(builds).toBe(0);
      expect(isBuilt()).toBe(true);
    });
  });

  describe("given a lock left by a process that died mid-compile", () => {
    /** @scenario "A compile left behind by a test that died does not block the next one" */
    it("takes the lock over and compiles", async () => {
      const dead = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
      await new Promise((resolve) => dead.once("exit", resolve));
      mkdirSync(lockPath);
      writeFileSync(path.join(lockPath, "pid"), String(dead.pid));

      buildOnce({ lockPath, isBuilt, build, timeoutMs: 5_000, pollMs: 50 });

      expect(builds).toBe(1);
      expect(existsSync(lockPath)).toBe(false);
    });
  });

  describe("given nothing is compiling and no binary exists", () => {
    /** @scenario "A change to anything the service is built from rebuilds it" */
    it("compiles once and reuses the result on the next ask", () => {
      buildOnce({ lockPath, isBuilt, build, timeoutMs: 5_000 });
      buildOnce({ lockPath, isBuilt, build, timeoutMs: 5_000 });

      expect(builds).toBe(1);
      expect(existsSync(lockPath)).toBe(false);
    });
  });
});

describe("the build lock nlpgo tests share", () => {
  let dir: string;
  let lockPath: string;
  let builtMarker: string;
  let builds: number;

  const isBuilt = () => existsSync(builtMarker);
  const build = () => {
    builds += 1;
    writeFileSync(builtMarker, "binary");
  };
  const holdLock = (owner: string) => {
    mkdirSync(lockPath);
    writeFileSync(path.join(lockPath, "pid"), owner);
  };

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "nlpgo-build-lock-"));
    lockPath = path.join(dir, "nlpgo-test.lock");
    builtMarker = path.join(dir, "nlpgo-test");
    builds = 0;
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  describe.each([
    ["empty", ""],
    ["unparsable", "not-a-pid"],
  ])("given a fresh lock whose owner record is %s", (_label, owner) => {
    /** @scenario "A lock whose owner is not on record yet is left alone while fresh" */
    it("waits instead of taking it over", () => {
      holdLock(owner);

      expect(() =>
        buildOnce({ lockPath, isBuilt, build, timeoutMs: 200, pollMs: 20, graceMs: 60_000 }),
      ).toThrow(expect.objectContaining({ code: "build_lock_timeout" }));
      expect(builds).toBe(0);
      expect(existsSync(lockPath)).toBe(true);
    });

    /** @scenario "A compile left behind by a test that died does not block the next one" */
    it("takes it over once it is older than the grace", () => {
      holdLock(owner);
      const past = new Date(Date.now() - 120_000);
      utimesSync(lockPath, past, past);

      buildOnce({ lockPath, isBuilt, build, timeoutMs: 5_000, pollMs: 20, graceMs: 60_000 });

      expect(builds).toBe(1);
    });
  });

  describe("given an old lock whose owner record exists but cannot be read", () => {
    /** @scenario "A lock whose owner record cannot be read is never taken over" */
    it("waits instead of taking it over", () => {
      mkdirSync(path.join(lockPath, "pid"), { recursive: true });
      const past = new Date(Date.now() - 120_000);
      utimesSync(lockPath, past, past);

      expect(() =>
        buildOnce({ lockPath, isBuilt, build, timeoutMs: 200, pollMs: 20, graceMs: 60_000 }),
      ).toThrow(expect.objectContaining({ code: "build_lock_timeout" }));
      expect(builds).toBe(0);
      expect(existsSync(lockPath)).toBe(true);
    });
  });

  describe("given an abandoned lock another waiter is already reclaiming", () => {
    /** @scenario "Only one test takes over an abandoned lock" */
    it("leaves the reclaim to that waiter and does not remove the lock itself", async () => {
      const dead = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
      await new Promise((resolve) => dead.once("exit", resolve));
      holdLock(String(dead.pid));
      mkdirSync(`${lockPath}.reap`);

      expect(() =>
        buildOnce({ lockPath, isBuilt, build, timeoutMs: 200, pollMs: 20, graceMs: 60_000 }),
      ).toThrow(expect.objectContaining({ code: "build_lock_timeout" }));
      expect(builds).toBe(0);
      expect(existsSync(lockPath)).toBe(true);
    });
  });

  describe("given the lock was taken over while this process compiled", () => {
    /** @scenario "A test releases only the lock it holds" */
    it("leaves the new owner's lock in place", () => {
      buildOnce({
        lockPath,
        isBuilt,
        timeoutMs: 5_000,
        build: () => {
          rmSync(lockPath, { recursive: true, force: true });
          holdLock(`${process.pid}:someone-else`);
          build();
        },
      });

      expect(builds).toBe(1);
      expect(existsSync(path.join(lockPath, "pid"))).toBe(true);
    });
  });
});

describe("the digest of what the binary embeds", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "nlpgo-embed-"));
    mkdirSync(path.join(root, "services", "nlpgo", "codeblock"), { recursive: true });
    writeFileSync(
      path.join(root, "services", "nlpgo", "codeblock", "block.go"),
      "package codeblock\n",
    );
    writeFileSync(path.join(root, "services", "nlpgo", "codeblock", "runner.py"), "print(1)\n");
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  /** @scenario "A change to anything the service is built from rebuilds it" */
  it("changes when an embedded file changes", () => {
    const digest = () =>
      digestGoSources({
        watchDirs: [path.join(root, "services", "nlpgo")],
        embedDirs: [path.join(root, "services", "nlpgo", "codeblock")],
        root,
      });
    const before = digest();
    writeFileSync(path.join(root, "services", "nlpgo", "codeblock", "runner.py"), "print(2)\n");

    expect(digest()).not.toBe(before);
  });
});
