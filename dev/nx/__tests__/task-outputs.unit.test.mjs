// What nx.json's cached targets hash and write, checked with Nx's own hasher and
// output matcher, bound to specs/tooling/nx-reruns.feature.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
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
const DEPENDANT = { name: "@langwatch/observability", root: "packages/observability" };
const generated = `${SDK}/src/internal/generated`;
const sdkBuild = nx.targetDefaults.build.find(({ filter }) =>
  filter?.projects?.includes("langwatch"),
);

const noop = { executor: "nx:noop", options: {}, configurations: {} };
const ownInputs = (root) => json(`${root}/package.json`).nx?.namedInputs ?? {};

// A task's key over a file map of path to content hash, in a graph of the SDK and one dependant.
const keyOf = async ({ project, root, target, changed }) => {
  const entries = new Map(
    tracked
      .filter((file) =>
        [SDK, DEPENDANT.root, "packages/redaction"].some((dir) => file.startsWith(`${dir}/`)),
      )
      .map((file) => [file, "committed"]),
  );
  for (const file of changed) entries.set(file, "changed");
  const files = [...entries].map(([file, hash]) => ({ file, hash }));
  const within = (dir) => files.filter(({ file }) => file.startsWith(`${dir}/`));
  const testInputs = Object.fromEntries(
    ["test", "test:unit"].map((name) => {
      const { inputs } = [nx.targetDefaults[name]].flat().find(({ filter }) => !filter);
      // The graph holds no npm packages, so only the file inputs are hashed.
      const files = inputs.filter((input) => ["default", "^runtimeReads"].includes(input));
      return [name, { ...noop, inputs: files }];
    }),
  );
  const graph = {
    nodes: {
      langwatch: {
        name: "langwatch",
        type: "lib",
        data: {
          root: SDK,
          namedInputs: ownInputs(SDK),
          targets: { build: { ...noop, ...sdkBuild } },
        },
      },
      [DEPENDANT.name]: {
        name: DEPENDANT.name,
        type: "lib",
        data: {
          root: DEPENDANT.root,
          namedInputs: ownInputs(DEPENDANT.root),
          targets: testInputs,
        },
      },
    },
    externalNodes: {},
    dependencies: {
      langwatch: [],
      [DEPENDANT.name]: [{ source: DEPENDANT.name, target: "langwatch", type: "static" }],
    },
  };
  const task = {
    id: `${project}:${target}`,
    target: { project, target },
    projectRoot: root,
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
    { langwatch: within(SDK), [DEPENDANT.name]: within(DEPENDANT.root) },
    within("packages/redaction"),
  );
  const hasher = new NativeTaskHasherImpl(workspaceRoot, nx, graph, externals, {
    selectivelyHashTsConfig: false,
  });
  const { value } = await hasher.hashTask(task, taskGraph, {}, workspaceRoot);
  return value;
};
const buildKey = (changed) => keyOf({ project: "langwatch", root: SDK, target: "build", changed });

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

void describe("the test cache key of a package that depends on the SDK", () => {
  for (const target of ["test", "test:unit"]) {
    const testKey = (changed) =>
      keyOf({ project: DEPENDANT.name, root: DEPENDANT.root, target, changed });

    /** @scenario "An SDK file its built JavaScript never holds replays the dependants' tests" */
    void it(`stays the same for ${target} when an example, a spec or the REST types change`, async () => {
      const before = await testKey([]);
      const unread = [
        `${SDK}/examples/mastra/package.json`,
        tracked.find((file) => file.startsWith(`${SDK}/specs/`)),
        `${generated}/openapi/api-client.ts`,
      ];
      for (const file of unread) {
        assert.ok(tracked.includes(file), file);
        assert.equal(await testKey([file]), before, file);
      }
    });

    /** @scenario "An SDK file its built JavaScript never holds replays the dependants' tests" */
    void it(`moves for ${target} when the SDK's source or manifest changes`, async () => {
      const before = await testKey([]);
      for (const file of ["src/index.ts", "src/observability-sdk/index.ts", "package.json"]) {
        assert.ok(tracked.includes(`${SDK}/${file}`), file);
        assert.notEqual(await testKey([`${SDK}/${file}`]), before, file);
      }
    });
  }

  /** @scenario "An SDK file its built JavaScript never holds replays the dependants' tests" */
  void it("leaves out REST types that compile to no JavaScript", () => {
    const source = readFileSync(join(workspaceRoot, generated, "openapi/api-client.ts"), "utf8");
    const code = stripTypeScriptTypes(source);
    assert.equal(code.replaceAll(/\/\*[\s\S]*?\*\/|\/\/.*/g, "").trim(), "");
    assert.deepEqual(trackedUnder(`${generated}/openapi/`), [
      `${generated}/openapi/.gitkeep`,
      `${generated}/openapi/api-client.ts`,
    ]);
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
