import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

const vitestBin = join(
  dirname(createRequire(import.meta.url).resolve("vitest/package.json")),
  "vitest.mjs",
);
const jsdomManifest = createRequire(import.meta.url).resolve("jsdom/package.json");
const plugin = fileURLToPath(new URL("../setup-files-cache-key.ts", import.meta.url));

const SETUP = `import { beforeEach } from "vitest";
beforeEach(() => { globalThis.prepared = expect.getState().testPath; });
`;
const PROBE = `test("has its setup", () => {
  expect(globalThis.prepared).toBe(expect.getState().testPath);
});
`;

describe("a suite that runs some files in vm contexts and lets the rest share modules", () => {
  let root: string;

  beforeAll(() => {
    // real, so it matches the module ids Vite resolves (macOS links /var to /private/var)
    root = realpathSync(mkdtempSync(join(tmpdir(), "setup-files-cache-key-")));
    const project = (name: string, options: string) =>
      `{ extends: true, test: { name: "${name}", include: ["${name}-*.test.ts"], ${options} } }`;
    const files = {
      "pnpm-workspace.yaml": "packages: []\n",
      "package.json": '{ "name": "probe", "private": true, "type": "module" }\n',
      "setup.ts": SETUP,
      "vm-a.test.ts": PROBE,
      "shared-a.test.ts": PROBE,
      "shared-b.test.ts": PROBE,
      "vitest.config.ts": `import { setupFilesCacheKey } from ${JSON.stringify(plugin)};
export default {
  plugins: [setupFilesCacheKey()],
  test: {
    globals: true, environment: "jsdom", fsModuleCache: true, maxWorkers: 1, setupFiles: ["./setup.ts"],
    projects: [${project("shared", 'pool: "forks", isolate: false')}, ${project("vm", 'pool: "vmForks"')}],
  },
};
`,
    };
    for (const [file, body] of Object.entries(files)) writeFileSync(join(root, file), body);
    mkdirSync(join(root, "node_modules"));
    symlinkSync(dirname(jsdomManifest), join(root, "node_modules/jsdom"));
  });

  afterAll(() => rmSync(root, { recursive: true, force: true }));

  const runFiles = (project: string) =>
    promisify(execFile)(process.execPath, [vitestBin, "run", "--project", project], {
      cwd: root,
      env: {
        ...process.env,
        VITEST_FS_MODULE_CACHE_DIR: join(root, "cache"),
        VITEST_FS_MODULE_CACHE_ROOT: "",
        // two files in one worker is the case at hand; this variable would outrank the config
        VITEST_MAX_WORKERS: "1",
        // a child of a run that already holds a machine slot
        LANGWATCH_VITEST_SLOT: "held-by-parent",
        NO_COLOR: "1",
        FORCE_COLOR: "0",
      },
    }).then(
      ({ stdout }) => stdout,
      ({ stdout, stderr }: { stdout: string; stderr: string }) => stdout + stderr,
    );

  /** @scenario "Each file that shares modules gets its setup, whatever filled the module cache" */
  it("runs the setup for every file after a vm context alone filled the cache", async () => {
    expect(await runFiles("vm")).toMatch(/Tests {2}1 passed \(1\)/);

    expect(await runFiles("shared")).toMatch(/Tests {2}2 passed \(2\)/);
  }, 60_000);
});
