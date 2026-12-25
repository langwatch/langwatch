// dev/nx/test-results.mjs and its recorder,
// bound to specs/tooling/test-results.feature.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  closureOf,
  filesOf,
  MAX_AGE_MS,
  passingSummary,
  planReuse,
  recordPass,
  refusal,
  reusedMessage,
  RUN_VARIABLE,
  settingsOf,
} from "../test-results.mjs";

const workspaceRoot = fileURLToPath(new URL("../../..", import.meta.url));
const PASSED = " Test Files  2 passed (2)\n      Tests  7 passed | 1 skipped (8)\n";
const RUN = ["run"];
const ENV = { PATH: "/bin", TZ: "UTC" };

const FILES = {
  "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
  "pnpm-lock.yaml": "lockfileVersion: 9\n",
  "tsconfig.base.json": "{}\n",
  "README.md": "read by no test\n",
  ".gitignore": "node_modules\ndist\n.env\nbillable-events.mdx\n",
  "nx.json": {
    namedInputs: { sharedGlobals: ["{workspaceRoot}/infra/pins.yaml"] },
    targetDefaults: {
      test: [{ cache: true }, { filter: { projects: ["@fixture/uncached"] }, cache: false }],
    },
  },
  "infra/pins.yaml": "pin: 1\n",
  "docs/pricing.mdx": "read by the entitlement tests\n",
  "packages/app/package.json": {
    name: "@langwatch/entitlement-process",
    dependencies: { "@fixture/lib": "workspace:*" },
  },
  "packages/app/src/index.ts": "export const app = 1;\n",
  "packages/app/vitest.config.ts":
    'export default { exclude: ["src/**/*.integration.test.ts"] };\n',
  "packages/app/src/store.integration.test.ts": "",
  "packages/lib/package.json": {
    name: "@fixture/lib",
    devDependencies: { "@fixture/tool": "workspace:*" },
  },
  "packages/lib/src/index.ts": "export const lib = 1;\n",
  "packages/tool/package.json": { name: "@fixture/tool" },
  "packages/tool/src/index.ts": "export const tool = 1;\n",
  "packages/other/package.json": { name: "@fixture/other" },
  "packages/other/src/index.ts": "export const other = 1;\n",
  "packages/live/package.json": { name: "@fixture/live" },
  "packages/live/src/store.integration.test.ts": "",
  "packages/live/src/rule.unit.test.ts": "",
  "packages/charted/package.json": { name: "@langwatch/process" },
  "charts/langwatch/.helmignore": "tests\n",
  "packages/uncached/package.json": { name: "@fixture/uncached" },
};

let root;
const put = (path, content) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(
    join(root, path),
    typeof content === "string" ? content : `${JSON.stringify(content)}\n`,
  );
};
const git = (...args) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: root });
const plan = ({ pkg = "app", args = RUN, env = ENV, now } = {}) =>
  planReuse({ args, env, cwd: join(root, "packages", pkg), now });
const pass = ({ passed, run } = plan()) =>
  passed ? { kept: true } : recordPass({ run, code: 0, output: PASSED });

/** Runs `change`, says whether the pass kept before it still counts, and undoes it. */
function survives(path, content) {
  const earlier = readFileSync(join(root, path), "utf8");
  put(path, content);
  const reused = plan().passed !== undefined;
  put(path, earlier);

  return reused;
}

void describe("test results", () => {
  before(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "test-results-")));
    for (const [path, content] of Object.entries(FILES)) put(path, content);
    put("node_modules/.pnpm/lock.yaml", "installed: 1\n");
    put("packages/lib/dist/index.js", "built\n");
    git("init", "-q");
    git("add", ".");
    git("commit", "-qm", "base");
  });
  after(() => rmSync(root, { recursive: true, force: true }));

  /** @scenario "The same command after a pass is not run again" */
  void it("gives an earlier pass of the same run, with its summary", () => {
    assert.equal(plan().passed, void 0);
    assert.deepEqual(pass(), { kept: true });
    const { passed } = plan();
    const message = reusedMessage({ passed, now: passed.passedAt + 5 * 60_000 });
    assert.match(message, /passed 5 minute\(s\) ago/);
    assert.match(message, /Test Files {2}2 passed \(2\)/);
    assert.match(message, /LANGWATCH_TEST_REUSE=0/);
  });

  /** @scenario "A change to anything the tests read runs them" */
  void it("forgets the pass when a file the tests read changes", () => {
    pass();
    for (const path of [
      "packages/app/src/index.ts",
      "packages/lib/src/index.ts",
      "packages/tool/src/index.ts",
      "docs/pricing.mdx",
      "infra/pins.yaml",
      "tsconfig.base.json",
      "pnpm-lock.yaml",
      "node_modules/.pnpm/lock.yaml",
    ])
      assert.equal(survives(path, "changed\n"), false, path);
    assert.equal(survives("packages/other/src/index.ts", "changed\n"), true);
    assert.equal(survives("README.md", "changed\n"), true);
  });

  /** @scenario "A change to anything the tests read runs them" */
  void it("counts a dotfile that only a glob of the test reads table names", () => {
    const earlier = pass(plan({ pkg: "charted" }));
    assert.deepEqual(earlier, { kept: true });
    put("charts/langwatch/.helmignore", "other\n");
    assert.equal(plan({ pkg: "charted" }).passed, void 0);
  });

  /** @scenario "A change to anything the tests read runs them" */
  void it("counts new, built and committed files", () => {
    pass();
    put("packages/lib/src/new.ts", "export {};\n");
    assert.equal(plan().passed, void 0, "an untracked file");
    pass();
    git("add", ".");
    assert.ok(plan().passed, "the same file, staged");
    git("commit", "-qm", "new");
    assert.ok(plan().passed, "the same file, committed");
    const built = join(root, "packages/lib/dist/index.js");
    utimesSync(built, 1_700_000_000, 1_700_000_000);
    assert.ok(plan().passed, "a built file with another time only");
    const { size, mtimeMs } = statSync(built);
    put("packages/lib/dist/index.js", "BUILT\n");
    utimesSync(built, 1_700_000_000, 1_700_000_000);
    assert.deepEqual([statSync(built).size, statSync(built).mtimeMs], [size, mtimeMs]);
    assert.equal(plan().passed, void 0, "a built file of the same size and time");
    pass();
    put("docs/pricing/billable-events.mdx", "generated\n");
    assert.equal(plan().passed, void 0, "an ignored file its tests read elsewhere");
    pass();
    rmSync(join(root, "packages/lib/src/new.ts"));
    assert.equal(plan().passed, void 0, "a deleted file");
  });

  /** @scenario "Another way of running the tests is another run" */
  void it("keys the arguments, the directory, Node.js and the environment", () => {
    const run = { cwd: "/w/a", args: RUN, env: ENV };
    const settings = settingsOf(run);
    const node = { version: "v1", execPath: "/n", execArgv: [], platform: "linux", arch: "x64" };
    assert.notEqual(settingsOf({ ...run, args: ["run", "src/a.test.ts"] }), settings);
    assert.notEqual(settingsOf({ ...run, cwd: "/w/b" }), settings);
    assert.notEqual(settingsOf({ ...run, env: { ...ENV, TZ: "Asia/Tokyo" } }), settings);
    assert.notEqual(settingsOf({ ...run, env: { ...ENV, ANY_NAME: "1" } }), settings);
    assert.notEqual(
      settingsOf({ ...run, node }),
      settingsOf({ ...run, node: { ...node, version: "v2" } }),
    );
    const shell = (SHLVL) => settingsOf({ ...run, env: { ...ENV, SHLVL } });
    assert.equal(shell("1"), shell("2"));
    assert.notEqual(shell("1"), settings);
    assert.equal(settingsOf({ ...run, env: { ...ENV, [RUN_VARIABLE]: "{}" } }), settings);
  });

  /** @scenario "A pass is reused for a day at most" */
  void it("forgets a pass after a day", () => {
    pass();
    assert.ok(plan({ now: Date.now() + MAX_AGE_MS - 60_000 }).passed);
    assert.equal(plan({ now: Date.now() + MAX_AGE_MS + 60_000 }).passed, void 0);
  });

  /** @scenario "A failure is never kept" */
  void it("keeps only a run whose every file passed", () => {
    put("packages/app/src/index.ts", "export const app = 2;\n");
    const { run } = plan();
    const failed = " Test Files  1 failed | 1 passed (2)\n      Tests  1 failed | 6 passed (7)\n";
    assert.deepEqual(recordPass({ run, code: 1, output: PASSED }), { kept: false });
    assert.deepEqual(recordPass({ run, code: 0, output: failed }), { kept: false });
    assert.deepEqual(recordPass({ run, code: 0, output: "No test files found\n" }), {
      kept: false,
    });
    assert.equal(plan().passed, void 0);
    const skipped = " Test Files  2 skipped (2)\n      Tests  7 skipped (7)\n";
    assert.equal(passingSummary(skipped), void 0);
    assert.deepEqual(passingSummary(`\u001b[2m${PASSED}\u001b[22m`)?.length, 2);
  });

  /** @scenario "A file written while the tests ran keeps nothing" */
  void it("keeps nothing when a file was written during the run", () => {
    const edited = plan();
    put("packages/lib/src/index.ts", "export const lib = 2;\n");
    assert.match(pass(edited).because, /changed while it ran/);
    const undone = plan();
    put("packages/lib/src/index.ts", "export const lib = 3;\n");
    put("packages/lib/src/index.ts", "export const lib = 2;\n");
    assert.match(pass(undone).because, /changed while it ran/);
    const visited = plan();
    put("packages/lib/dist/generated.js", "");
    rmSync(join(root, "packages/lib/dist/generated.js"));
    assert.match(pass(visited).because, /changed while it ran/);
    assert.equal(plan().passed, void 0);
  });

  /** @scenario "Tests against a live database always run" */
  void it("refuses runs that can reach a live database", () => {
    const env = { ...ENV, LANGWATCH_TEST_REDIS_URL: "redis://x" };
    assert.match(plan({ env }).refused, /LANGWATCH_TEST_REDIS_URL/);
    assert.match(plan({ pkg: "live" }).refused, /store\.integration\.test\.ts/);
    assert.match(plan({ pkg: "live", args: ["run", "store"] }).refused, /store/);
    assert.match(plan({ pkg: "live", args: ["run", "-t", "rule.unit"] }).refused, /store/);
    assert.ok(plan({ pkg: "live", args: ["run", "src/rule.unit.test.ts"] }).run);
    assert.ok(plan({ pkg: "live", args: ["run", "--exclude", "**/*.integration.test.ts"] }).run);
    put(
      "packages/live/vitest.config.ts",
      'export default { x: ["src/**/*.integration.test.ts"] };\n',
    );
    assert.match(plan({ pkg: "live" }).refused, /store/, "a glob outside exclude");
    put(
      "packages/live/vitest.config.ts",
      'export default { coverage: { exclude: ["src/**/*.integration.test.ts"] } };\n',
    );
    assert.match(plan({ pkg: "live" }).refused, /store/, "an exclude list of coverage");
    put("packages/other/.env", "");
    assert.match(plan({ pkg: "other" }).refused, /\.env/);
  });

  /** @scenario "CI, Nx and special runs always run" */
  void it("refuses CI, Nx, watchers and options that change what a run means", () => {
    assert.equal(refusal({ args: ["run", "--fsModuleCache", "src/a.test.ts"], env: ENV }), void 0);
    for (const extra of [{ CI: "1" }, { NX_TASK_HASH: "1" }, { LANGWATCH_TEST_REUSE: "0" }])
      assert.ok(refusal({ args: RUN, env: { ...ENV, ...extra } }), JSON.stringify(extra));
    for (const args of [
      ["watch"],
      ["related", "src/a.ts"],
      ["run", "-u"],
      ["run", "--coverage"],
      ["run", "--config", "vitest.integration.config.ts"],
      ["run", "--changed"],
      ["run", "--inspect-brk"],
      ["run", "--reporter=json"],
    ])
      assert.ok(refusal({ args, env: ENV }), args.join(" "));
    assert.match(plan({ pkg: "uncached" }).refused, /nx\.json/);
  });

  /** @scenario "A lookup that fails runs the tests" */
  void it("throws for the launcher to catch", () => {
    const outside = mkdtempSync(join(tmpdir(), "no-git-"));
    writeFileSync(join(outside, "pnpm-workspace.yaml"), "packages:\n  - packages/*\n");
    writeFileSync(join(outside, "package.json"), '{"name":"lost"}');
    writeFileSync(join(outside, "nx.json"), "{}");
    assert.throws(() => planReuse({ args: RUN, env: ENV, cwd: outside }), /git/);
    rmSync(outside, { recursive: true });
  });

  void it("records from the exit of the process it is loaded into, not from its children", () => {
    put("packages/lib/src/index.ts", "export const lib = 4;\n");
    // A file's change time has fractions of a millisecond: from the next one on, the edit is older.
    const { run } = plan({ now: Date.now() + 1 });
    const recorder = join(workspaceRoot, "dev/nx/test-results-record.mjs");
    const script = `process.stdout.write(${JSON.stringify(PASSED)}); console.error(process.env.${RUN_VARIABLE} ?? "gone")`;
    const { status, stderr } = spawnSync(process.execPath, ["--import", recorder, "-e", script], {
      env: { ...process.env, [RUN_VARIABLE]: JSON.stringify(run) },
      encoding: "utf8",
    });
    assert.deepEqual([status, stderr], [0, "gone\n"]);
    assert.ok(plan().passed);
  });

  /** @scenario "The key holds every input Nx hashes for the same tests" */
  void it("holds what Nx's test target hashes", async () => {
    const nx = JSON.parse(readFileSync(join(workspaceRoot, "nx.json"), "utf8"));
    // A new input here needs a place in filesOf or settingsOf first.
    assert.deepEqual(nx.targetDefaults.test[0].inputs, [
      "default",
      "^runtimeReads",
      "npmDeps",
      "testReads",
      { externalDependencies: ["vitest"] },
      "testDatastores",
    ]);
    assert.deepEqual(nx.namedInputs.default, ["{projectRoot}/**/*", "sharedGlobals"]);
    const out = join(root, "graph.json");
    execFileSync("node_modules/.bin/nx", ["graph", `--file=${out}`], {
      cwd: workspaceRoot,
      env: { ...process.env, NX_LOAD_DOT_ENV_FILES: "false" },
      stdio: "ignore",
    });
    const { nodes, dependencies } = JSON.parse(readFileSync(out, "utf8")).graph;
    const members = new Map(
      Object.values(nodes).flatMap(({ name, data }) => {
        try {
          const manifest = JSON.parse(
            readFileSync(join(workspaceRoot, data.root, "package.json"), "utf8"),
          );
          return [[manifest.name, { dir: data.root, manifest, project: name }]];
        } catch {
          return [];
        }
      }),
    );
    let checked = 0;
    for (const [name, { manifest, project }] of members) {
      if (!manifest.scripts?.test?.startsWith("vitest run")) continue;
      const held = new Set(closureOf({ members, name }));
      const reached = new Set();
      const visit = (at) => {
        if (reached.has(at)) return;
        reached.add(at);
        for (const { target } of dependencies[at] ?? []) if (nodes[target]) visit(target);
      };
      visit(project);
      const missing = [...reached].map((at) => nodes[at].data.root).filter((dir) => !held.has(dir));
      assert.deepEqual(missing, [], name);
      checked += 1;
    }
    assert.ok(checked > 200, `only ${checked} packages were checked`);
  });

  void it("leaves installed modules out, and refuses a checkout with files hidden from git", () => {
    put("packages/app/node_modules/dep/index.js", "installed\n");
    const name = "@langwatch/entitlement-process";
    const { paths } = filesOf({ root, name });
    assert.ok(paths.includes("packages/app/package.json"));
    assert.deepEqual(
      paths.filter((path) => path.includes("/node_modules/dep")),
      [],
    );
    git("update-index", "--skip-worktree", "packages/other/src/index.ts");
    assert.throws(() => filesOf({ root, name }), { code: "UNREADABLE_CHECKOUT" });
    git("update-index", "--no-skip-worktree", "packages/other/src/index.ts");
  });
});
