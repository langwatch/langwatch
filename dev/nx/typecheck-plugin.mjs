import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";

import { parseJson } from "nx/src/devkit-exports.js";

import { memberPatterns } from "./workspace-members.mjs";

// Makes each package's `typecheck` script (`tsc -b` over its container tsconfig.json)
// a cached Nx task that runs after its dependencies' typecheck and hashes their
// declarations, so a change re-checks only the projects whose inputs changed and the
// rest replay from the cache (ADR-150, 2026-11-27 amendments).
const members = memberPatterns(new URL("../..", import.meta.url).pathname);

// tsconfig files are JSONC: comments and trailing commas are allowed.
export const readConfig = (root, file) => parseJson(readFileSync(join(root, file), "utf8"));

const manifestOf = (root, dir) => JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8"));

// Declarations only: a project whose own `build` emits its published `.d.ts`
// (ksuid) keeps those, and typecheck owns just its maps and build info, plus the
// `.d.ts` its declaration config writes to a dist subdirectory (mail: dist/typecheck).
export const declarationOutputs = (root, dir) => {
  const ownBuild =
    existsSync(join(root, dir, "package.json")) && manifestOf(root, dir).scripts?.build;
  const buildConfig = join(dir, "tsconfig.build.json");
  const outDir = existsSync(join(root, buildConfig))
    ? normalize(readConfig(root, buildConfig).compilerOptions?.outDir ?? "dist")
    : "dist";
  const own = outDir.startsWith("dist/") ? [`${outDir}/**/*.d.ts`] : [];
  const globs = ["dist/**/*.d.ts.map", "dist/**/*.tsbuildinfo"];
  return (ownBuild ? [...own, ...globs] : ["dist/**/*.d.ts", ...globs]).map(
    (g) => `{workspaceRoot}/${dir}/${g}`,
  );
};

const configOf = (path) => (path.endsWith(".json") ? path : join(path, "tsconfig.json"));

// Every config a reference reaches; `within` stops the walk at a directory boundary.
export const referenced = (root, reference, seen, within = () => true) => {
  const file = configOf(reference);
  if (seen.has(file) || !within(file)) return seen;
  seen.add(file);
  for (const { path } of readConfig(root, file).references ?? [])
    referenced(root, normalize(join(dirname(file), path)), seen, within);
  return seen;
};

const anyOf = (dirs) => (dirs.length === 1 ? dirs[0] : `{${dirs.join(",")}}`);

const asConfig = (path) => (path.endsWith(".json") ? path : `${path}.json`);

// Configs outside the project that its own configs extend (tsconfig.emit.json, a base).
export const inheritedConfigs = (root, configs, dir) => {
  const seen = new Set();
  const visit = (file) => {
    for (const parent of [readConfig(root, file).extends ?? []].flat()) {
      if (!parent.startsWith(".")) continue;
      const path = asConfig(normalize(join(dirname(file), parent)));
      if (seen.has(path)) continue;
      if (!existsSync(join(root, path))) continue;
      seen.add(path);
      visit(path);
    }
  };
  for (const file of configs) visit(file);
  return [...seen]
    .filter((file) => !file.startsWith(`${dir}/`))
    .toSorted((a, b) => a.localeCompare(b));
};

// Files a project's own or inherited configs reach outside the project through `paths`,
// `include` or `files` (apps/ui maps better-auth/react to packages/browser-types).
export const readsOutside = (root, dir) => {
  const own = referenced(root, dir, new Set(), (file) => file.startsWith(`${dir}/`));
  const found = new Set();
  for (const file of [...own, ...inheritedConfigs(root, own, dir)]) {
    const config = readConfig(root, file);
    const entries = [
      ...Object.values(config.compilerOptions?.paths ?? {}).flat(),
      ...(config.include ?? []),
      ...(config.files ?? []),
    ];
    for (const entry of entries.filter((e) => typeof e === "string" && !e.includes("${"))) {
      const path = normalize(join(dirname(file), entry));
      if (path.startsWith(`${dir}/`) || path.startsWith("..")) continue;
      if (path.split("/").includes("node_modules")) continue;
      found.add(`{workspaceRoot}/${path}`);
    }
  }
  return [...found].toSorted((a, b) => a.localeCompare(b));
};

// Build info a config writes outside its dist (apps/docs keeps it in .tsbuild).
export const buildInfoOutsideDist = (root, configs) =>
  [...configs].flatMap((file) => {
    const info = readConfig(root, file).compilerOptions?.tsBuildInfoFile;
    const path = info && normalize(join(dirname(file), info));
    return path && !path.split("/").includes("dist") ? [`{workspaceRoot}/${path}`] : [];
  });

// The generators whose gitignored output a project's own sources import.
const GENERATORS = [
  "prisma:generate",
  "generate:evaluators",
  "generate:langy-skills",
  "generate:feature-map",
  "generate:setup-skill-bodies",
];

const workspaceDeps = (manifest, { dev }) =>
  Object.keys({
    ...manifest.dependencies,
    ...(dev ? manifest.devDependencies : {}),
    ...manifest.peerDependencies,
    ...manifest.optionalDependencies,
  });

// Every workspace dependency a project's tsc can reach. Past the project itself only
// runtime dependencies count: a dependency's devDependencies never reach its dependants.
// `devOfDeps` follows those too, as Nx's `^` inputs do.
const dependencyNames = (root, dir, dirsByName, { devOfDeps = false } = {}) => {
  const seen = new Map();
  const visit = (at) => {
    for (const name of workspaceDeps(manifestOf(root, at), { dev: devOfDeps || at === dir })) {
      const depDir = dirsByName.get(name);
      if (depDir === undefined || depDir === dir || seen.has(name)) continue;
      seen.set(name, depDir);
      visit(depDir);
    }
  };
  visit(dir);
  return [...seen.keys()].toSorted((a, b) => a.localeCompare(b));
};

// A dependency with no declaration build is read from source, so its dependants hash
// its production files.
export const sourceOnlyDependencies = (root, dir, dirsByName) =>
  dependencyNames(root, dir, dirsByName).filter((name) => {
    const depDir = dirsByName.get(name);
    const manifest = manifestOf(root, depDir);
    const typesFromBuild =
      manifest.scripts?.build !== undefined && typeof manifest.types === "string";
    return !existsSync(join(root, depDir, "tsconfig.build.json")) && !typesFromBuild;
  });

// Committed declaration files of every dependency: tsc never copies an input `.d.ts` to
// dist, so a dependant reads it in place (mcp-server's exported src/config.d.ts, the
// analytics contract's vega-lite validator). Nx hashes tracked files only, so dist is out.
export const committedDeclarations = (root, dir, dirsByName) => {
  const dirs = dependencyNames(root, dir, dirsByName).map((name) => dirsByName.get(name));
  return dirs.length === 0 ? [] : [`{workspaceRoot}/${anyOf(dirs)}/**/*.d.{ts,mts,cts}`];
};

// What no resolver reads of a dependency's package.json: an exclusion list, so a field
// added later (as `exports`, `types` or `main` are) moves every dependant.
export const UNREAD_MANIFEST_FIELDS = [
  "version",
  "description",
  "scripts",
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "peerDependenciesMeta",
  "optionalDependencies",
];

const manifestInput = (path) => ({
  json: `${path}/package.json`,
  excludeFields: UNREAD_MANIFEST_FIELDS,
});

// The manifests a module specifier resolves through: an export dropped or pointed at
// another file changes what a dependant reads while every declaration stays as it was.
export const resolvedManifests = (root, dir, dirsByName) => {
  const dirs = dependencyNames(root, dir, dirsByName).map((name) => dirsByName.get(name));
  return dirs.length === 0 ? [] : [manifestInput(`{workspaceRoot}/${anyOf(dirs)}`)];
};

// A package dependants read only through what its build writes: no declaration project to
// reference, and the types of every export under dist (the SDK).
export const isReadThroughDist = (root, dir) => {
  const { scripts, exports = {} } = manifestOf(root, dir);
  const types = Object.values(exports).map((target) => target?.types);
  return (
    scripts?.build !== undefined &&
    !existsSync(join(root, dir, "tsconfig.build.json")) &&
    types.length > 0 &&
    types.every((path) => typeof path === "string" && normalize(path).startsWith("dist/"))
  );
};

// What tsc or tsgolint reads of the files the tasks before it wrote: the declarations under
// the dist of `distDirs` (every dependency for tsc), and the generated sources of the project
// itself and of the dependencies it reads from source. The SDK's generated CLI bundle of
// skills and feature map reaches no dependant.
export const emittedReads = ({ dir, sourceDirs, distDirs = ["**"] }) => {
  const dirs = [dir, ...sourceDirs].toSorted((a, b) => a.localeCompare(b));
  const globs = [
    ...(distDirs.length > 0 ? [`${anyOf(distDirs)}/dist/**/*.{ts,mts,cts,json}`] : []),
    `${anyOf(dirs)}/**/*.{ts,tsx,mts,cts,json}`,
  ];
  return globs.map((glob) => ({ dependentTasksOutputFiles: glob, transitive: true }));
};

/**
 * nx.json's `lint:types` hashes a dependency's sources (`^typeReads`, its `production`
 * files) unless it reads that package through dist: then the package's own `typeReads` is
 * its manifest, and `builtReads` holds the declarations its build wrote.
 */
export const lintNamedInputs = (root, dir, dirsByName) => {
  const dirs = dependencyNames(root, dir, dirsByName, { devOfDeps: true }).map((name) =>
    dirsByName.get(name),
  );
  const distDirs = dirs.filter((path) => isReadThroughDist(root, path));
  const sourceDirs = dirs.filter((path) => !distDirs.includes(path));
  const builtReads = emittedReads({ dir, sourceDirs, distDirs });
  const typeReads = [manifestInput("{projectRoot}")];
  return isReadThroughDist(root, dir) ? { builtReads, typeReads } : { builtReads };
};

/** One project's typecheck: its own files, and what its dependencies' tasks emitted. */
export function typecheckTarget(root, dir, dirsByName = new Map()) {
  const manifest = manifestOf(root, dir);
  const scripts = manifest.scripts ?? {};
  const own = referenced(root, dir, new Set(), (file) => file.startsWith(`${dir}/`));
  const sourceOnly = sourceOnlyDependencies(root, dir, dirsByName);
  // A package whose published types are its build's output (the SDK, ksuid) builds first,
  // and every `.d.ts` in its dist is a typecheck output too: dependants hash what is on
  // disk after the typecheck, whichever of the two wrote it, so a run and a replay agree.
  const typesFromBuild = scripts.build !== undefined && typeof manifest.types === "string";
  const declarations = ["dist/**/*.d.ts", "dist/**/*.d.ts.map", "dist/**/*.tsbuildinfo"].map(
    (glob) => `{workspaceRoot}/${dir}/${glob}`,
  );
  return {
    cache: true,
    dependsOn: [
      "^typecheck",
      ...GENERATORS.filter((target) => scripts[target] !== undefined),
      ...(typesFromBuild ? ["build"] : []),
    ],
    inputs: [
      "default",
      "!{projectRoot}/**/*.md",
      "npmDeps",
      { externalDependencies: ["typescript"] },
      ...inheritedConfigs(root, own, dir).map((file) => `{workspaceRoot}/${file}`),
      "tsconfigReads",
      ...emittedReads({
        dir,
        sourceDirs: sourceOnly.flatMap((name) => dirsByName.get(name) ?? []),
      }),
      ...(sourceOnly.length > 0 ? [{ input: "production", projects: sourceOnly }] : []),
      ...committedDeclarations(root, dir, dirsByName),
      ...resolvedManifests(root, dir, dirsByName),
    ],
    outputs: [...declarations, ...buildInfoOutsideDist(root, own)],
    syncGenerators: ["@nx/js:typescript-sync"],
  };
}

export const createNodes = [
  `{${members.join(",")}}/tsconfig.json`,
  (files, _options, { workspaceRoot }) => {
    const dirs = files
      .map((file) => dirname(file))
      .filter((dir) => existsSync(join(workspaceRoot, dir, "package.json")));
    const dirsByName = new Map(dirs.map((dir) => [manifestOf(workspaceRoot, dir).name, dir]));
    return dirs.map((dir) => {
      const targets = { typecheck: typecheckTarget(workspaceRoot, dir, dirsByName) };
      // Named inputs, which lint:types (nx.json) takes too.
      const namedInputs = {
        tsconfigReads: readsOutside(workspaceRoot, dir),
        ...lintNamedInputs(workspaceRoot, dir, dirsByName),
      };
      return [join(dir, "package.json"), { projects: { [dir]: { targets, namedInputs } } }];
    });
  },
];
