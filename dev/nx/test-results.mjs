// Reuses a package's Vitest result while nothing the run reads has changed (ADR-150,
// specs/tooling/test-results.feature). The vitest launcher calls `planReuse` before it
// waits for a slot; test-results-record.mjs calls `recordPass` when the run ends.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, matchesGlob, relative, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";

import { TEST_DATASTORES } from "./test-datastores.mjs";
import { reads } from "./test-reads-plugin.mjs";
import { memberRoots } from "./workspace-members.mjs";

/** A pass older than this is run again: a test may read the clock. */
export const MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const RUN_VARIABLE = "LANGWATCH_TEST_RESULT";

const FORMAT = 1;
const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
];
const INSTALLED = ["node_modules/.pnpm/lock.yaml", "node_modules/.modules.yaml"];
const TOOLING = ["patches/", "dev/nx/"];
// What only names the shell or the session: hashed as set or unset, never by value.
const SESSION_VARIABLE =
  /^(?:_|PWD|OLDPWD|SHLVL|INIT_CWD|COLUMNS|LINES|WINDOWID|TRACEPARENT|TRACESTATE|XDG_SESSION_ID|(?:SSH|TMUX|RUSH|KANBAN)_\w+|TMUX|\w+_SESSION_ID)$/;
// Every flag that leaves the result a function of the key. Any other one (coverage, a
// snapshot update, another config, a debugger) runs the tests and keeps nothing.
const SWITCHES = new Set([
  "--allowOnly",
  "--fsModuleCache",
  "--no-color",
  "--no-file-parallelism",
  "--no-watch",
  "--passWithNoTests",
  "--reporter=default",
  "--reporter=verbose",
  "--run",
  "--watch=false",
]);
const VALUE_FLAGS = new Set([
  "--bail",
  "--exclude",
  "--hookTimeout",
  "--maxWorkers",
  "--retry",
  "--testNamePattern",
  "--testTimeout",
  "-t",
]);
const SUMMARY = /^\s*(?:Test Files|Tests)\s+\S/;
const INTEGRATION_FILE = /\.integration\.test\.[cm]?[jt]s$/;
const EXCLUDE_LIST = /\bexclude\s*:\s*\[([^\]]*)\]/g;
const INTEGRATION_GLOB = /["']([^"']*\*\.integration\.test\.ts)["']/g;
// What tsc writes from sources the key already holds, and what no test run imports.
const DERIVED = /(?:^|\/)(?:node_modules|\.nx|dist\/typecheck|coverage)(?:\/|$)|\.tsbuildinfo$/;

const digest = (text) => createHash("sha256").update(text).digest("hex");
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const byName = (a, b) => (a < b ? -1 : Number(a > b));

/** The nearest directory above `cwd` that holds pnpm-workspace.yaml. */
export function workspaceRootOf(cwd) {
  for (let dir = cwd; ; dir = dirname(dir)) {
    if (existsSync(join(dir, "pnpm-workspace.yaml"))) return dir;
    if (dirname(dir) === dir) return void 0;
  }
}

function readMembers(root) {
  const members = new Map();
  for (const dir of memberRoots(root)) {
    const manifest = readJson(join(root, dir, "package.json"));
    members.set(manifest.name, { dir, manifest });
  }

  return members;
}

/** The directories of a package and of every workspace package it reaches. */
export function closureOf({ members, name }) {
  const seen = new Set();
  const queue = [name];
  while (queue.length > 0) {
    const next = queue.pop();
    if (seen.has(next) || !members.has(next)) continue;
    seen.add(next);
    const { manifest } = members.get(next);
    for (const field of DEPENDENCY_FIELDS) queue.push(...Object.keys(manifest[field] ?? {}));
    queue.push(...(manifest.nx?.implicitDependencies ?? []));
  }

  return [...seen].map((member) => members.get(member).dir).toSorted(byName);
}

/** The `test` projects nx.json refuses to cache, and the files every project's key holds. */
function nxRules(root) {
  const nx = readJson(join(root, "nx.json"));
  const uncached = [nx.targetDefaults?.test ?? []]
    .flat()
    .filter((entry) => entry.cache === false)
    .flatMap((entry) => entry.filter?.projects ?? []);
  const globals = (nx.namedInputs?.sharedGlobals ?? [])
    .filter((input) => typeof input === "string")
    .map((input) => input.replace("{workspaceRoot}/", ""));

  return { uncached, globals };
}

const badFlag = (arg) =>
  arg.startsWith("-") && !SWITCHES.has(arg) && !VALUE_FLAGS.has(arg.split("=")[0]);

/** The file filters of a command line: what is neither a flag nor a flag's value. */
const filtersOf = (args) =>
  args.slice(1).filter((arg, at) => !arg.startsWith("-") && !VALUE_FLAGS.has(args[at]));

/** True when a file filter of the command line (none means every file) can choose `path`. */
function chosen({ args, cwd, path }) {
  const filters = filtersOf(args);
  if (filters.length === 0) return true;

  return filters.some((filter) => {
    const wanted = filter.replace(/:\d+$/, "").replace(/^(?:\.\/)+/, "");

    return path.includes(wanted) || path.startsWith(resolve(cwd, wanted));
  });
}

/** An integration file this run can collect: nothing excludes it. */
function collectedIntegrationFile({ root, cwd, args, files }) {
  const dir = relative(root, cwd);
  const config = readdirSync(cwd).find((name) => /^vitest\.config\.[cm]?[jt]s$/.test(name));
  const text = config === undefined ? "" : readFileSync(join(cwd, config), "utf8");
  // A coverage block has an exclude list of its own, which excludes no test.
  const lists = /\bcoverage\s*:/.test(text)
    ? []
    : text.replace(/^\s*\/\/.*$/gm, "").matchAll(EXCLUDE_LIST);
  const excluded = [...lists].flatMap(([, list]) =>
    [...list.matchAll(INTEGRATION_GLOB)].map((match) => match[1]),
  );
  excluded.push(...args.filter((_, at) => args[at - 1] === "--exclude"));

  return files.find((file) => {
    if (!file.startsWith(`${dir}/`) || !INTEGRATION_FILE.test(file)) return false;
    const local = file.slice(dir.length + 1);
    if (excluded.some((glob) => matchesGlob(local, glob))) return false;

    return chosen({ args, cwd, path: join(root, file) });
  });
}

function git({ root, args }) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 });
  if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr}`);

  return result.stdout.split("\0").filter(Boolean);
}

/** Every file git tracks or could track, with the mode and blob of what is on disk now. */
function treeFiles(root) {
  const files = new Map();
  for (const entry of git({ root, args: ["ls-files", "-s", "-v", "-z"] })) {
    const [tag, mode, blob, stage] = entry.split(/[ \t]/, 4);
    if (tag !== "H" || stage !== "0") {
      const message = "the index hides or conflicts on a file";
      throw Object.assign(new Error(message), { code: "UNREADABLE_CHECKOUT" });
    }
    files.set(entry.slice(entry.indexOf("\t") + 1), `${mode} ${blob}`);
  }
  const changed = git({ root, args: ["diff-files", "--name-only", "-z"] });
  const added = git({ root, args: ["ls-files", "-o", "--exclude-standard", "-z"] });
  for (const path of [...changed, ...added]) files.set(path, void 0);

  return files;
}

/** A path as `git ls-files -s` would show it once committed, so a commit keeps the key. */
function contentOf(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat === undefined) return void 0;
  if (stat.isDirectory()) return "directory";
  const link = stat.isSymbolicLink();
  const content = link ? Buffer.from(readlinkSync(path)) : readFileSync(path);
  const blob = createHash("sha1").update(`blob ${content.length}\0`).update(content);
  const mode = stat.mode & 0o100 ? "100755" : "100644";

  return `${link ? "120000" : mode} ${blob.digest("hex")}`;
}

/**
 * The files git ignores (built output, generated sources) under `dirs` and where the
 * globs lead, by content. An .env file counts by size and time: it is never read.
 */
function ignoredFiles({ root, dirs, globs, holds }) {
  const named = globs.map((glob) => glob.split(/[*?[{]/, 1)[0].replace(/[^/]*$/, ""));
  const pathspecs = [":(glob).env*", ...dirs, ...new Set(named.filter(Boolean))];
  const listed = git({
    root,
    args: ["ls-files", "-o", "-i", "--exclude-standard", "--directory", "-z", "--", ...pathspecs],
  });
  const found = [];
  const visit = (path) => {
    if (DERIVED.test(path)) return;
    const stat = lstatSync(join(root, path), { throwIfNoEntry: false });
    if (stat?.isDirectory()) {
      for (const name of readdirSync(join(root, path))) visit(join(path, name));
    } else if (stat !== undefined && holds(path)) {
      const secret = /(?:^|\/)\.env[^/]*$/.test(path);
      const times = `${stat.size} ${stat.mtimeMs} ${stat.ctimeMs}`;
      found.push([path, secret ? times : contentOf(join(root, path))]);
    }
  };
  for (const path of listed) visit(path.replace(/\/$/, ""));

  return found;
}

/** Node's globs skip names that start with a dot, and Nx's do not: a stand-in for that dot. */
const undotted = (text) => text.replace(/(^|[/{,])\./g, "$1\uE000");

/** Chooses the paths a key holds: root configuration, whole directories, and the globs. */
function chooser({ dirs, globs }) {
  const prefixes = [...dirs.map((dir) => `${dir}/`), ...TOOLING];
  const patterns = globs.map((glob) => ({
    glob: undotted(glob),
    fixed: glob.split(/[*?[{]/, 1)[0],
  }));

  return (path) =>
    (!path.includes("/") && !path.endsWith(".md")) ||
    prefixes.some((prefix) => path.startsWith(prefix)) ||
    patterns.some(({ glob, fixed }) => path.startsWith(fixed) && matchesGlob(undotted(path), glob));
}

/** Every file the run can read with its state, as one digest and a list. */
export function filesOf({ root, name }) {
  const dirs = closureOf({ members: readMembers(root), name });
  const globs = [...(reads[name] ?? []), ...nxRules(root).globals];
  const holds = chooser({ dirs, globs });
  const states = [...treeFiles(root)]
    .filter(([path]) => holds(path))
    .map(([path, state]) => [path, state ?? contentOf(join(root, path))])
    .filter(([, state]) => state !== undefined);
  states.push(...ignoredFiles({ root, dirs, globs, holds }));
  for (const path of INSTALLED) states.push([path, contentOf(join(root, path)) ?? "absent"]);
  states.sort(([a], [b]) => byName(a, b));

  return { digest: digest(JSON.stringify(states)), paths: states.map(([path]) => path) };
}

/** What a run depends on besides files. */
export function settingsOf({ cwd, args, env, node = process }) {
  const variables = Object.keys(env)
    .filter((name) => name !== RUN_VARIABLE)
    .toSorted(byName)
    .map((name) => [name, SESSION_VARIABLE.test(name) ? "set" : env[name]]);

  return digest(
    JSON.stringify([
      FORMAT,
      [node.version, node.execPath, node.execArgv, node.platform, node.arch],
      cwd,
      args,
      variables,
    ]),
  );
}

/** Why this command always runs, or undefined when its result may be reused. */
export function refusal({ args, env }) {
  if (env.LANGWATCH_TEST_REUSE === "0") return "switched off";
  if (env.CI) return "CI";
  if (env.NX_TASK_HASH) return "Nx keeps this result itself";
  if (args[0] !== "run") return "not a plain run";
  const flag = args.find(badFlag);
  if (flag !== undefined) return `${flag.split("=")[0]} is not a reusable option`;
  const store = TEST_DATASTORES.find((name) => env[name]);

  return store === undefined ? void 0 : `${store} points at a live database`;
}

const storeOf = (root) => join(root, "node_modules/.cache/test-results");

/**
 * Looks a run up before it waits for a slot. Gives `passed` (an earlier pass of the
 * same key), `run` (what test-results-record.mjs needs to keep a pass), or neither.
 */
export function planReuse({ args, env, cwd = process.cwd(), now = Date.now() }) {
  const root = workspaceRootOf(cwd);
  if (root === undefined || !existsSync(join(cwd, "package.json"))) return {};
  const refused = refusal({ args, env });
  if (refused !== undefined) return { refused };
  const { name } = readJson(join(cwd, "package.json"));
  if (nxRules(root).uncached.includes(name)) return { refused: "nx.json does not cache it" };
  if (existsSync(join(cwd, ".env"))) return { refused: "its .env can name a live service" };
  const files = filesOf({ root, name });
  const live = collectedIntegrationFile({ root, cwd, args, files: files.paths });
  if (live !== undefined) return { refused: `it can collect ${live}` };
  const run = {
    root,
    name,
    startedAt: now,
    settings: settingsOf({ cwd, args, env }),
    files: files.digest,
  };
  const passed = readPass({ root, key: keyOf(run), now });

  return passed === undefined ? { run } : { passed };
}

const keyOf = ({ settings, files }) => digest(`${settings} ${files}`);

function readPass({ root, key, now }) {
  const path = join(storeOf(root), `${key}.json`);
  if (!existsSync(path)) return void 0;
  const pass = readJson(path);
  const age = now - pass.passedAt;

  return age >= 0 && age < MAX_AGE_MS ? pass : void 0;
}

/** The lines of Vitest's own summary, or undefined unless every file passed. */
export function passingSummary(output) {
  const lines = stripVTControlCharacters(output).split("\n");
  const summary = lines.filter((line) => SUMMARY.test(line)).slice(-2);
  const passed = summary.length === 2 && /Test Files\s+\d+ passed/.test(summary[0]);

  return passed && !summary.some((line) => line.includes("failed")) ? summary : void 0;
}

/** Keeps a pass, unless a file the run reads was written while it waited or ran. */
export function recordPass({ run, code, output, now = Date.now() }) {
  const summary = code === 0 ? passingSummary(output) : void 0;
  if (summary === undefined) return { kept: false };
  const files = filesOf(run);
  if (files.digest !== run.files || wasWritten({ ...run, paths: files.paths }))
    return { kept: false, because: "a file it reads changed while it ran" };
  const store = storeOf(run.root);
  mkdirSync(store, { recursive: true });
  prune({ store, now });
  const path = join(store, `${keyOf(run)}.json`);
  writeFileSync(`${path}.${process.pid}`, JSON.stringify({ passedAt: now, summary }));
  renameSync(`${path}.${process.pid}`, path);

  return { kept: true };
}

/**
 * An edit put back before the run ended leaves the digest alone, but not the change time;
 * a file that came and went changes its directory's.
 */
function wasWritten({ root, paths, startedAt }) {
  const directories = new Set(paths.map((path) => dirname(path)));
  directories.delete(".");

  return [...paths, ...directories].some((path) => {
    const stat = lstatSync(join(root, path), { throwIfNoEntry: false });

    return stat !== undefined && stat.ctimeMs >= startedAt;
  });
}

function prune({ store, now }) {
  for (const name of readdirSync(store)) {
    const path = join(store, name);
    const stat = statSync(path, { throwIfNoEntry: false });
    if (stat !== undefined && now - stat.mtimeMs > MAX_AGE_MS) rmSync(path, { force: true });
  }
}

/** What a reused run prints in place of its tests. */
export function reusedMessage({ passed, now = Date.now() }) {
  const minutes = Math.round((now - passed.passedAt) / 60_000);

  return [
    `vitest: these tests passed ${minutes} minute(s) ago and nothing they read has changed since, so they were not run again.`,
    ...passed.summary,
    "vitest: LANGWATCH_TEST_REUSE=0 runs them anyway.",
    "",
  ].join("\n");
}
