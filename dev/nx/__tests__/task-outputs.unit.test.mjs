// What nx.json's cached targets hash and write, checked with Nx's own hasher and
// output matcher, bound to specs/tooling/nx-reruns.feature.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { NativeTaskHasherImpl } from "nx/src/hasher/native-task-hasher-impl.js";
import native from "nx/src/native/index.js";

import { createNodes as goNodes } from "../go-plugin.mjs";
import { createNodes as chartNodes } from "../helm-plugin.mjs";
import { typecheckTarget } from "../typecheck-plugin.mjs";
import { memberRoots } from "../workspace-members.mjs";
import { createNodes as workspaceNodes } from "../workspace-plugin.mjs";

const { matchOutputPaths, testOnlyTransferFileMap } = native;
const workspaceRoot = fileURLToPath(new URL("../../..", import.meta.url));
const json = (path) => JSON.parse(readFileSync(join(workspaceRoot, path), "utf8"));
const nx = json("nx.json");
const tracked = execFileSync("git", ["ls-files", "-z"], {
  cwd: workspaceRoot,
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024,
})
  .split("\0")
  .filter(Boolean)
  .toSorted();

const SDK = "sdks/typescript";
const generated = `${SDK}/src/internal/generated`;
const sdkBuild = nx.targetDefaults.build.find(({ filter }) =>
  filter?.projects?.includes("langwatch"),
);

// The SDK build's key over a file map of path to content hash.
const buildKey = async (changed) => {
  const entries = new Map(
    tracked
      .filter((file) => file.startsWith(`${SDK}/`) || file.startsWith("packages/redaction/"))
      .map((file) => [file, "committed"]),
  );
  for (const file of changed) entries.set(file, "changed");
  const files = [...entries].map(([file, hash]) => ({ file, hash }));
  const inSdk = ({ file }) => file.startsWith(`${SDK}/`);
  const target = { executor: "nx:noop", options: {}, configurations: {}, ...sdkBuild };
  const graph = {
    nodes: {
      langwatch: {
        name: "langwatch",
        type: "lib",
        data: {
          root: SDK,
          namedInputs: json(`${SDK}/package.json`).nx.namedInputs,
          targets: { build: target },
        },
      },
    },
    externalNodes: {},
    dependencies: { langwatch: [] },
  };
  const task = {
    id: "langwatch:build",
    target: { project: "langwatch", target: "build" },
    projectRoot: SDK,
    overrides: {},
    outputs: [],
    parallelism: true,
    cache: true,
  };
  const taskGraph = {
    roots: [task.id],
    tasks: { [task.id]: task },
    dependencies: { [task.id]: [] },
    continuousDependencies: { [task.id]: [] },
  };
  const externals = testOnlyTransferFileMap(
    { langwatch: files.filter(inSdk) },
    files.filter((entry) => !inSdk(entry)),
  );
  const hasher = new NativeTaskHasherImpl(workspaceRoot, nx, graph, externals, {
    selectivelyHashTsConfig: false,
  });
  const { value } = await hasher.hashTask(task, taskGraph, {}, workspaceRoot);
  return value;
};

// A generator whose committed output is computed only from its inputs: a replay
// writes what a run would, so the drift checks see the same file either way.
const GENERATED_AND_COMMITTED = [
  "modules/evaluator/contract/src/evaluators.generated.ts",
  "modules/langy/browser/src/model/shared/langy/feature-map.generated.json",
  "modules/langy/browser/src/model/shared/langy/langySkills.generated.json",
  "modules/langy/process/src/rules/setup-skill-bodies.rules.ts",
  "packages/handled-error/src/codes.generated.ts",
  "packages/prisma-client/src/table-catalogue.ts",
];

// Every cached target that declares outputs, as { name, root, outputs }.
const projectTargets = memberRoots(workspaceRoot).flatMap((root) => {
  const { name, scripts = {}, nx: own = {} } = json(`${root}/package.json`);
  const defaults = Object.entries(nx.targetDefaults)
    .filter(([target]) => scripts[target] !== undefined)
    .flatMap(([target, value]) => {
      const entries = [value].flat();
      const applies = (entry) => entry.filter?.projects?.includes(name) ?? !entry.filter;
      // The entry that names the project wins over the unfiltered one.
      const { outputs } = entries.findLast((entry) => applies(entry) && entry.outputs) ?? {};
      return outputs ? [{ name: `${name}:${target}`, root, outputs }] : [];
    });
  const declared = Object.entries(own.targets ?? {}).map(([target, { outputs = [] }]) => ({
    name: `${name}:${target}`,
    root,
    outputs,
  }));
  const typecheck = existsSync(join(workspaceRoot, root, "tsconfig.json"))
    ? [
        {
          name: `${name}:typecheck`,
          root,
          outputs: typecheckTarget(workspaceRoot, root).outputs,
        },
      ]
    : [];
  return [...defaults, ...declared, ...typecheck];
});
const charts = chartNodes[1](
  tracked.filter((file) => /^charts\/[^/]+\/Chart\.yaml$/.test(file)),
).flatMap(([, { projects }]) => Object.entries(projects));
const [[, { projects: workspace }]] = workspaceNodes[1](["nx.json"], {}, { workspaceRoot });
const pluginTargets = [...charts, ...Object.entries(workspace)].flatMap(
  ([root, { name, targets }]) =>
    Object.entries(targets).map(([target, { outputs = [] }]) => ({
      name: `${name}:${target}`,
      root,
      outputs,
    })),
);
const [[, { projects: goModules }]] = goNodes[1](["go.work"], {}, { workspaceRoot });
const goTargets = Object.entries(goModules).flatMap(([root, { name, targets }]) =>
  Object.keys(targets).map((target) => ({
    name: `${name}:${target}`,
    root,
    outputs: nx.targetDefaults[target].outputs ?? [],
  })),
);

// The tracked files are sorted, so those under a prefix are one run of them.
const trackedUnder = (prefix) => {
  let [low, high] = [0, tracked.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (tracked[middle] < prefix) low = middle + 1;
    else high = middle;
  }
  let end = low;
  while (tracked[end]?.startsWith(prefix)) end += 1;
  return tracked.slice(low, end);
};

const trackedOutputs = ({ root, outputs }) => {
  const entries = outputs.map((output) =>
    output.replace("{projectRoot}", root).replace("{workspaceRoot}/", ""),
  );
  const prefixes = entries.filter((e) => !e.startsWith("!")).map((e) => e.split(/[*?[{]/, 1)[0]);
  const paths = [...new Set(prefixes.flatMap((prefix) => trackedUnder(prefix)))];
  const matched = paths.length > 0 ? matchOutputPaths(entries, paths) : [];
  return paths.filter((_, index) => matched[index]);
};

void describe("SDK build cache key", () => {
  /** @scenario "A change to a committed file the SDK build reads rebuilds the SDK" */
  void it("moves when the committed REST client types or the redaction source change", async () => {
    const before = await buildKey([]);
    assert.notEqual(await buildKey([`${generated}/openapi/api-client.ts`]), before);
    assert.notEqual(await buildKey(["packages/redaction/src/secrets.ts"]), before);
  });

  /** @scenario "A change to a committed file the SDK build reads rebuilds the SDK" */
  void it("stays the same when only files the build writes change", async () => {
    const written = [
      "types/tracer.ts",
      "types/evaluators.generated.ts",
      "cli/skills.generated.ts",
      "cli/feature-map.generated.ts",
      "redaction/markers.ts",
      "redaction/secrets.ts",
      "redaction/sessionReport.ts",
    ].map((file) => `${generated}/${file}`);
    assert.equal(await buildKey(written), await buildKey([]));
  });
});

void describe("cached target outputs", () => {
  /** @scenario "A cache replay never writes over a committed file" */
  void it("match no tracked file but the ones a generator computes from its inputs", () => {
    const targets = [...projectTargets, ...pluginTargets, ...goTargets];
    const found = targets.flatMap((target) =>
      trackedOutputs(target).map((file) => ({ name: target.name, file })),
    );
    assert.deepEqual(
      found.filter(({ file }) => !GENERATED_AND_COMMITTED.includes(file)),
      [],
    );
    assert.deepEqual(new Set(found.map(({ file }) => file)), new Set(GENERATED_AND_COMMITTED));
  });

  /** @scenario "A cache replay never writes over a committed file" */
  void it("cover the files the SDK's generate step writes and git ignores", () => {
    const entries = sdkBuild.outputs.map((output) => output.replace("{projectRoot}", SDK));
    const paths = ["types/tracer.ts", "cli/skills.generated.ts", "openapi/api-client.ts"];
    assert.deepEqual(
      matchOutputPaths(
        entries,
        paths.map((path) => `${generated}/${path}`),
      ),
      [true, true, false],
    );
  });

  void it("leaves make herrgen a target to run", () => {
    const makefile = readFileSync(join(workspaceRoot, "Makefile"), "utf8");
    const [, herrgen] = makefile.match(/run (\S+:herrgen)/);
    assert.ok(
      goTargets.some(({ name }) => name === herrgen),
      herrgen,
    );
  });
});
