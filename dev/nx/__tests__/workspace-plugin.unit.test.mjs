import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, matchesGlob, normalize } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  isReadThroughDist,
  lintNamedInputs,
  readConfig,
  readsOutside,
  sourceOnlyDependencies,
  typecheckTarget,
  UNREAD_MANIFEST_FIELDS,
} from "../typecheck-plugin.mjs";
import { memberRoots } from "../workspace-members.mjs";
import { createNodes } from "../workspace-plugin.mjs";

const workspaceRoot = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const [, create] = createNodes;
const [[, { projects }]] = create(["nx.json"], {}, { workspaceRoot });
const { targets } = projects["dev/nx"];

const inDist = (path) => typeof path === "string" && normalize(path).startsWith("dist/");

// The exports of a package with a declaration build whose types its build never writes.
const unbuiltExports = (dir) => {
  const buildConfig = join(dir, "tsconfig.build.json");
  if (!existsSync(join(workspaceRoot, buildConfig))) return [];
  const manifest = JSON.parse(readFileSync(join(workspaceRoot, dir, "package.json"), "utf8"));
  const { files = [], include = [], exclude = [] } = readConfig(workspaceRoot, buildConfig);
  const listed = new Set(files.map((path) => normalize(path)));
  const included = (path) => include.some((glob) => matchesGlob(path, glob));
  const excluded = (path) => exclude.some((glob) => matchesGlob(path, glob));
  const builds = (path) => listed.has(path) || (included(path) && !excluded(path));
  const sourceOf = (target) => normalize(String(target.default ?? target.import ?? "dist/"));
  return Object.entries(manifest.exports ?? {})
    .filter(([, target]) => inDist(target?.types))
    .map(([entry, target]) => [entry, sourceOf(target)])
    .filter(([, source]) => !source.includes("*") && !inDist(source) && !builds(source))
    .map(([entry, source]) => `${dir} ${entry} -> ${source}`);
};

void describe("workspace targets", () => {
  /** @scenario "The source typecheck and the plain lint replay from the cache" */
  void it("caches the source typecheck and the plain lint", () => {
    assert.equal(targets["typecheck:src"].cache, true);
    assert.equal(targets["lint:tree"].cache, true);
    assert.equal(targets.typecheck, undefined);
    assert.equal(targets["lint:tree:types"], undefined);
  });

  /** @scenario "The source typecheck and the plain lint replay from the cache" */
  void it("hashes the sources of what tsc reads and of the files its dependencies generate", () => {
    const { inputs, dependsOn } = targets["typecheck:src"];
    assert.ok(inputs.includes("{workspaceRoot}/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs,json}"));
    assert.ok(inputs.includes("{workspaceRoot}/**/*.prisma"));
    assert.ok(inputs.every((input) => input.dependentTasksOutputFiles === undefined));
    assert.ok(dependsOn.includes("@langwatch/prisma-client:prisma:generate"));
  });
});

void describe("per-project typecheck", () => {
  const time = typecheckTarget(workspaceRoot, "packages/time");

  /** @scenario "A project's typecheck replays unless its own files or its dependencies' declarations changed" */
  void it("runs after its dependencies' typecheck and hashes the declarations they emit", () => {
    assert.equal(time.cache, true);
    assert.ok(time.dependsOn.includes("^typecheck"));
    assert.ok(time.inputs.includes("default"));
    assert.ok(!time.inputs.includes("^production"));
    const emitted = time.inputs.find((input) => input.dependentTasksOutputFiles !== undefined);
    assert.equal(emitted.transitive, true);
  });

  /** @scenario "A change that keeps a package's declarations replays its dependants" */
  void it("hashes what its dependencies emit, not their sources", () => {
    assert.ok(time.inputs.every((input) => typeof input !== "string" || !input.startsWith("^")));
    const { dependentTasksOutputFiles: glob } = time.inputs.find(
      (input) => input.dependentTasksOutputFiles !== undefined,
    );
    assert.ok(matchesGlob("packages/time/dist/index.d.ts", glob));
    assert.ok(!matchesGlob("sdks/typescript/dist/index.js", glob));
    assert.ok(!matchesGlob("packages/time/dist/tsconfig.build.tsbuildinfo", glob));
  });

  /** @scenario "A change to the SDK's generated CLI sources replays the SDK's dependants" */
  void it("hashes a declaration-built dependency's dist, and generated sources only of itself and source-read dependencies", () => {
    const dirsByName = new Map([
      ["langwatch", "sdks/typescript"],
      ["@langwatch/e2e-stack", "dev/tests/e2e-stack"],
    ]);
    const globsOf = (target) =>
      target.inputs.flatMap((input) =>
        input.dependentTasksOutputFiles === undefined ? [] : [input.dependentTasksOutputFiles],
      );
    const reads = (globs, path) => globs.some((glob) => matchesGlob(path, glob));
    const sdkGenerated = "sdks/typescript/src/internal/generated/cli/skills.generated.ts";
    const dependant = globsOf(typecheckTarget(workspaceRoot, "packages/observability", dirsByName));
    assert.ok(reads(dependant, "sdks/typescript/dist/index.d.ts"));
    assert.ok(!reads(dependant, sdkGenerated));
    assert.ok(reads(dependant, "packages/observability/src/generated/file.ts"));
    const sdk = globsOf(typecheckTarget(workspaceRoot, "sdks/typescript", dirsByName));
    assert.ok(reads(sdk, sdkGenerated));
    assert.ok(reads(sdk, "dev/tests/e2e-stack/src/generated/file.ts"));
  });

  /** @scenario "A change to a dependency's committed declaration file reruns its dependants' typecheck" */
  void it("hashes every dependency's committed declaration files", () => {
    const dirsByName = new Map([
      ["@langwatch/mcp-server", "mcp/typescript"],
      ["@langwatch/hosted-mcp-contract", "modules/hosted-mcp/contract"],
    ]);
    const { inputs } = typecheckTarget(workspaceRoot, "modules/hosted-mcp/process", dirsByName);
    const globs = inputs.filter((input) => typeof input === "string" && input.includes(".d."));
    const reads = (path) => globs.some((glob) => matchesGlob(`{workspaceRoot}/${path}`, glob));
    assert.ok(reads("mcp/typescript/src/config.d.ts"));
    assert.ok(!reads("mcp/typescript/src/index.ts"));
    assert.ok(!reads("modules/hosted-mcp/process/src/ambient.d.ts"));
  });

  /** @scenario "A typecheck hashes the manifests its imports resolve through" */
  void it("hashes every dependency's package.json, without the fields no resolver reads", () => {
    const dirsByName = new Map([["@langwatch/time", "packages/time"]]);
    const { inputs } = typecheckTarget(workspaceRoot, "packages/handled-error", dirsByName);
    assert.deepEqual(
      inputs.filter((input) => input.json),
      [
        {
          json: "{workspaceRoot}/packages/time/package.json",
          excludeFields: UNREAD_MANIFEST_FIELDS,
        },
      ],
    );
    for (const field of ["name", "type", "main", "module", "types", "typesVersions", "exports"]) {
      assert.ok(!UNREAD_MANIFEST_FIELDS.includes(field), field);
    }
  });

  /** @scenario "Every exported entry of a declaration-built package reaches its dependants through dist" */
  void it("builds the source of every export whose types point into dist", () => {
    const unbuilt = memberRoots(workspaceRoot).flatMap((dir) => unbuiltExports(dir));
    assert.deepEqual(unbuilt, []);
  });

  /** @scenario "A project's typecheck replays unless its own files or its dependencies' declarations changed" */
  void it("declares the declarations it writes as globs, never a dist directory", () => {
    assert.ok(time.outputs.includes("{workspaceRoot}/packages/time/dist/**/*.d.ts"));
    assert.ok(time.outputs.every((output) => !output.endsWith("/dist")));
    assert.ok(time.outputs.includes("{workspaceRoot}/packages/time/dist/**/*.tsbuildinfo"));
  });

  /** @scenario "A typecheck hashes the configs it extends and the sources of dependencies with no declarations" */
  void it("hashes files its configs map in from outside the project, for typecheck and lint:types", () => {
    const reads = readsOutside(workspaceRoot, "apps/ui");
    assert.ok(reads.includes("{workspaceRoot}/packages/browser-types/better-auth-react.d.ts"));
    assert.deepEqual(readsOutside(workspaceRoot, "packages/time"), []);
    assert.ok(time.inputs.includes("tsconfigReads"));
    const nx = JSON.parse(readFileSync(join(workspaceRoot, "nx.json"), "utf8"));
    assert.ok(nx.targetDefaults["lint:types"].inputs.includes("tsconfigReads"));
    assert.deepEqual(nx.namedInputs.tsconfigReads, []);
  });

  /** @scenario "A typecheck hashes the configs it extends and the sources of dependencies with no declarations" */
  void it("hashes the root configs its own configs extend", () => {
    assert.ok(time.inputs.includes("{workspaceRoot}/tsconfig.emit.json"));
    assert.ok(time.inputs.includes("{workspaceRoot}/tsconfig.base.json"));
  });

  /** @scenario "A typecheck hashes the configs it extends and the sources of dependencies with no declarations" */
  void it("hashes the production files of dependencies read from source, not devDependencies' own", () => {
    const dirsByName = new Map([
      ["langwatch", "sdks/typescript"],
      ["@langwatch/e2e-stack", "dev/tests/e2e-stack"],
      ["@langwatch/platform-api", "apps/api"],
    ]);
    const sdk = sourceOnlyDependencies(workspaceRoot, "sdks/typescript", dirsByName);
    assert.deepEqual(sdk, ["@langwatch/e2e-stack"]);
    const target = typecheckTarget(workspaceRoot, "sdks/typescript", dirsByName);
    assert.ok(
      target.inputs.some(
        (input) => input.input === "production" && input.projects.includes("@langwatch/e2e-stack"),
      ),
    );
    // The SDK's devDependency on e2e-stack never reaches the SDK's dependants.
    const dependant = typecheckTarget(workspaceRoot, "modules/analytics/process", dirsByName);
    assert.ok(dependant.inputs.every((input) => input.projects === undefined));
  });

  /** @scenario "Generated sources and built declarations exist before a project's typecheck" */
  void it("runs the project's own generators and, when its published types are built, its build", () => {
    const prisma = typecheckTarget(workspaceRoot, "packages/prisma-client");
    assert.ok(prisma.dependsOn.includes("prisma:generate"));
    assert.ok(typecheckTarget(workspaceRoot, "sdks/typescript").dependsOn.includes("build"));
    assert.ok(!time.dependsOn.includes("build"));
    // ksuid's build and its tsc both write dist/*.d.ts; typecheck runs last and owns them.
    const ksuid = typecheckTarget(workspaceRoot, "packages/ksuid");
    assert.ok(ksuid.dependsOn.includes("build"));
    assert.ok(ksuid.outputs.includes("{workspaceRoot}/packages/ksuid/dist/**/*.d.ts"));
  });

  /** @scenario "Build info written outside dist is a typecheck output" */
  void it("declares build info a config writes outside its dist", () => {
    const { outputs } = typecheckTarget(workspaceRoot, "apps/docs");
    assert.ok(outputs.includes("{workspaceRoot}/apps/docs/.tsbuild/tsconfig.tsbuildinfo"));
  });
});

void describe("nightly uncached checks", () => {
  const nightly = readFileSync(join(workspaceRoot, ".github/workflows/nightly.yml"), "utf8");
  const job = nightly.slice(
    nightly.indexOf("\n  uncached-checks:"),
    nightly.indexOf("\n  dashboard:"),
  );

  /** @scenario "A nightly run checks the cache keys against an uncached run for a month" */
  void it("runs typecheck and type-aware lint uncached, on the default branch, until its end date", () => {
    assert.match(job, /NX_SKIP_NX_CACHE: "true"/);
    assert.doesNotMatch(job, /uses: .*nx-remote-cache/);
    assert.match(job, /pnpm typecheck --skip-nx-cache/);
    assert.match(job, /nx run-many -t lint:types/);
    assert.match(job, /github\.ref_name == github\.event\.repository\.default_branch/);
    assert.match(job, /UNCACHED_CHECKS_END: "2026-12-28"/);
    assert.match(job, /::warning::/);
  });
});

void describe("type-aware lint", () => {
  const nx = JSON.parse(readFileSync(join(workspaceRoot, "nx.json"), "utf8"));

  /** @scenario "Type-aware lint batches the projects Nx did not replay" */
  void it("caches lint:types per project, behind the same few tasks, so its misses form one batch", () => {
    for (const task of nx.targetDefaults["lint:types"].dependsOn) {
      assert.match(task, /^(?:langwatch|@langwatch\/[a-z-]+):(?:build|prisma:generate)$/);
    }
    assert.equal(nx.targetDefaults["lint:types"].cache, true);
    assert.ok(nx.namedInputs.lintGlobals.includes("{workspaceRoot}/dev/nx/lint.mjs"));
    assert.ok(nx.namedInputs.lintGlobals.includes("{workspaceRoot}/dev/nx/executors/**/*"));
    assert.ok(!targets["lint:tree"].dependsOn.some((task) => task.endsWith("typecheck")));
  });

  const manifests = new Map(
    memberRoots(workspaceRoot).map((dir) => [
      dir,
      JSON.parse(readFileSync(join(workspaceRoot, dir, "package.json"), "utf8")),
    ]),
  );
  const dirsByName = new Map([...manifests].map(([dir, { name }]) => [name, dir]));
  const dependedOn = new Set(
    [...manifests.values()].flatMap((manifest) =>
      Object.keys({ ...manifest.dependencies, ...manifest.devDependencies }),
    ),
  );

  /** @scenario "A type-aware lint hashes the SDK's declarations, not its source" */
  void it("hashes the SDK's built declarations and manifest, every other dependency's source", () => {
    const built = [...manifests.keys()].filter((dir) => isReadThroughDist(workspaceRoot, dir));
    assert.deepEqual(built, ["sdks/typescript"]);
    assert.ok(nx.targetDefaults["lint:types"].inputs.includes("^typeReads"));
    assert.ok(nx.targetDefaults["lint:types"].inputs.includes("builtReads"));
    assert.deepEqual(nx.namedInputs.typeReads, ["production"]);
    assert.deepEqual(nx.namedInputs.builtReads, []);

    const sdk = lintNamedInputs(workspaceRoot, "sdks/typescript", dirsByName);
    assert.deepEqual(sdk.typeReads, [
      { json: "{projectRoot}/package.json", excludeFields: UNREAD_MANIFEST_FIELDS },
    ]);
    const handledError = lintNamedInputs(workspaceRoot, "packages/handled-error", dirsByName);
    assert.equal(handledError.typeReads, undefined);

    const globs = (inputs) => inputs.map((input) => input.dependentTasksOutputFiles);
    const reads = (inputs, path) => globs(inputs).some((glob) => matchesGlob(path, glob));
    const { builtReads } = lintNamedInputs(workspaceRoot, "modules/annotation/process", dirsByName);
    assert.ok(reads(builtReads, "sdks/typescript/dist/observability-sdk/index.d.ts"));
    assert.ok(!reads(builtReads, "sdks/typescript/dist/index.js"));
    assert.ok(!reads(builtReads, "sdks/typescript/src/internal/generated/cli/skills.generated.ts"));
    assert.ok(reads(builtReads, "packages/prisma-client/src/generated/client.ts"));
    assert.ok(reads(sdk.builtReads, "sdks/typescript/src/internal/generated/types/tracer.ts"));
    assert.ok(
      !reads(
        lintNamedInputs(workspaceRoot, "packages/time", dirsByName).builtReads,
        "sdks/typescript/dist/index.d.ts",
      ),
    );
  });

  /** @scenario "A type-aware lint runs after the builds it reads" */
  void it("builds every package a dependant resolves to built files, and the Prisma client", () => {
    const entries = (target) =>
      typeof target === "string"
        ? [target]
        : Object.entries(target ?? {}).flatMap(([condition, value]) =>
            condition === "types" ? [] : entries(value),
          );
    const resolvesToDist = ([dir, manifest]) =>
      manifest.scripts?.build !== undefined &&
      dependedOn.has(manifest.name) &&
      (isReadThroughDist(workspaceRoot, dir) || entries(manifest.exports).some(inDist));
    const builds = [...manifests].filter(resolvesToDist).map(([, { name }]) => `${name}:build`);
    assert.deepEqual(
      nx.targetDefaults["lint:types"].dependsOn.toSorted(),
      [...builds, "@langwatch/prisma-client:prisma:generate"].toSorted(),
    );
  });
});
