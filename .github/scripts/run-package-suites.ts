// Runs every workspace package's own test suite, discovered from pnpm's
// workspace membership rather than from a hand-written list that reached
// seventeen of a hundred and sixty before this replaced it.
// Spec: specs/ci/package-suite-integration-lane.feature, specs/ci/browser-test-lane.feature

import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export interface RegisterEntry {
  name: string;
  reason: string;
}

export interface PackageManifestScripts {
  [script: string]: string;
}

export interface DiscoveredPackage {
  name: string;
  dir: string;
  /** Every script this package declares that the gate runs, in order. */
  scripts: string[];
}

export interface SuiteOutcome {
  name: string;
  outcome: "passed" | "failed" | "skipped";
  /** The first script that failed, for the message. */
  failedScript?: string;
  /** Why it was skipped, from the register. */
  reason?: string;
}

/**
 * `test:unit` wins over `test` — the same suite under two names. The other two
 * are additional lanes, not alternatives: preferring one and stopping is how
 * four of `@langwatch/trace-process`'s suites ran in no job at all, reading green.
 */
export const scriptsFor = (scripts: PackageManifestScripts): string[] => {
  const chosen: string[] = [];
  if (scripts["test:unit"]) chosen.push("test:unit");
  else if (scripts.test) chosen.push("test");
  if (scripts["test:integration"]) chosen.push("test:integration");
  if (scripts["test:browser"]) chosen.push("test:browser");
  return chosen;
};

/**
 * Parses one register. A line is `<package>  # <reason>`; the reason is
 * MANDATORY, because an unexplained entry is how a register stops being
 * reviewable.
 */
export const parseRegister = (
  source: string,
  file: string,
): { entries: RegisterEntry[]; errors: string[] } => {
  const entries: RegisterEntry[] = [];
  const errors: string[] = [];
  source.split("\n").forEach((raw, index) => {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) return;
    const hash = line.indexOf("#");
    const name = (hash === -1 ? line : line.slice(0, hash)).trim();
    const reason = hash === -1 ? "" : line.slice(hash + 1).trim();
    if (name === "" || reason === "") {
      errors.push(
        `::error file=${file},line=${index + 1}::'${line}' is not '<package>  # why it is here'.`,
      );
      return;
    }
    entries.push({ name, reason });
  });
  return { entries, errors };
};

/**
 * A register entry naming a package the workspace no longer has is dead weight
 * that reads as coverage. Renames are the usual cause.
 */
export const staleEntries = (entries: RegisterEntry[], discovered: string[]): string[] =>
  entries.filter((entry) => !discovered.includes(entry.name)).map((entry) => entry.name);

export interface PnpmProject {
  name?: string;
  path?: string;
}

export const discover = (projects: PnpmProject[], root: string): DiscoveredPackage[] => {
  const found: DiscoveredPackage[] = [];
  for (const project of projects) {
    if (!project.path || !project.name) continue;
    if (resolve(project.path) === resolve(root)) continue;
    const manifestPath = join(project.path, "package.json");
    if (!existsSync(manifestPath)) continue;
    const scripts = (JSON.parse(readFileSync(manifestPath, "utf8")).scripts ??
      {}) as PackageManifestScripts;
    const chosen = scriptsFor(scripts);
    if (chosen.length === 0) continue;
    found.push({ name: project.name, dir: relative(root, project.path), scripts: chosen });
  }
  return found.toSorted((a, b) => a.name.localeCompare(b.name));
};

/**
 * Parses `PACKAGE_SUITES_SHARD` (`<index>/<total>`, 1-based). Absent means one
 * shard holding everything; a malformed value is an error, never a silent
 * whole run on every leg.
 */
export const parseShard = (value: string | undefined): { index: number; total: number } => {
  if (value === undefined || value === "") return { index: 1, total: 1 };
  const match = /^(\d+)\/(\d+)$/.exec(value.trim());
  const index = match ? Number(match[1]) : Number.NaN;
  const total = match ? Number(match[2]) : Number.NaN;
  if (!(index >= 1 && total >= 1 && index <= total)) {
    throw new Error(
      `PACKAGE_SUITES_SHARD='${value}' is not '<index>/<total>' with 1 <= index <= total.`,
    );
  }
  return { index, total };
};

/**
 * Parses `PACKAGE_SUITES_ONLY`, the JSON list of projects a pull request reaches
 * (from `nx show projects --affected`). Absent means every package; a malformed
 * value is an error, never a silent whole run or an empty one.
 */
export const parseOnly = (value: string | undefined): Set<string> | undefined => {
  if (value === undefined || value.trim() === "") return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    parsed = undefined;
  }
  if (!Array.isArray(parsed) || !parsed.every((name) => typeof name === "string")) {
    throw new Error(`PACKAGE_SUITES_ONLY is not a JSON list of project names: '${value}'.`);
  }
  return new Set(parsed);
};

/**
 * A package at least this slow runs alone on its shard: design-system's story
 * tests time out under any CPU sharing, even beside one light suite.
 */
export const HEAVY_SECONDS = 100;

/** Heaviest first, so a long suite is not the last one left running alone. */
export const heaviestFirst = ({
  packages,
  weightOf,
}: {
  packages: readonly DiscoveredPackage[];
  weightOf: (pkg: DiscoveredPackage) => number;
}): DiscoveredPackage[] =>
  packages.toSorted((a, b) => weightOf(b) - weightOf(a) || a.name.localeCompare(b.name));

/** Whether a package's recorded weight puts it in the shard-wide heavy slot. */
export const isHeavyPackage = ({
  weightOf,
  pkg,
}: {
  weightOf: (pkg: DiscoveredPackage) => number;
  pkg: DiscoveredPackage;
}): boolean => weightOf(pkg) >= HEAVY_SECONDS;

/** What a shard's packages add up to, per way they run. */
export interface ShardLoad {
  /** Heavy packages, which run alone. */
  alone: number;
  /** Every light suite, which shares the shard's concurrency slots. */
  shared: number;
  /** Light integration and browser suites, each lane one suite at a time. */
  integration: number;
  browser: number;
}

const EMPTY_LOAD: ShardLoad = { alone: 0, shared: 0, integration: 0, browser: 0 };

/**
 * A shard's wall time, which the split balances: heavy packages run alone and add
 * all their weight; light suites share `concurrency` slots, but the integration and
 * browser lanes run one suite at a time, so the light part takes the longest of them.
 */
export const wallTimeOf = ({ load, concurrency }: { load: ShardLoad; concurrency: number }) =>
  load.alone + Math.max(load.shared / concurrency, load.integration, load.browser);

/**
 * `load` with one package added. Each script adds its own seconds to its lane, so
 * a light package with one slow integration suite loads the integration lane, not
 * a share of it.
 */
export const withPackage = ({
  load,
  seconds,
}: {
  load: ShardLoad;
  seconds: ReadonlyMap<string, number>;
}): ShardLoad => {
  const weight = [...seconds.values()].reduce((sum, each) => sum + each, 0);
  if (weight >= HEAVY_SECONDS) return { ...load, alone: load.alone + weight };
  const next = { ...load, shared: load.shared + weight };
  for (const [script, each] of seconds) {
    const lane = laneOf(script);
    if (lane !== "shared") next[lane] += each;
  }
  return next;
};

/**
 * Splits packages into `total` groups, heaviest first, each onto the group whose wall
 * time it raises least. Every shard computes this alone, so ties break on name then
 * lowest group, or a package runs twice or not at all.
 */
export const balanceByWallTime = <T extends { name: string; scripts: readonly string[] }>({
  items,
  scriptSeconds,
  concurrency,
  total,
}: {
  items: readonly T[];
  scriptSeconds: (item: T, script: string) => number;
  concurrency: number;
  total: number;
}): { groups: T[][]; walls: number[] } => {
  const loads: ShardLoad[] = Array.from({ length: total }, () => ({ ...EMPTY_LOAD }));
  const groupOf = new Map<string, number>();
  const byWeight = items
    .map((item) => {
      const seconds = new Map(item.scripts.map((script) => [script, scriptSeconds(item, script)]));
      return { item, seconds, weight: [...seconds.values()].reduce((sum, each) => sum + each, 0) };
    })
    .toSorted((a, b) => b.weight - a.weight || a.item.name.localeCompare(b.item.name));
  for (const { item, seconds } of byWeight) {
    const candidates = loads.map((load) => withPackage({ load, seconds }));
    const walls = candidates.map((load) => wallTimeOf({ load, concurrency }));
    const best = walls.indexOf(Math.min(...walls));
    groupOf.set(item.name, best);
    loads[best] = candidates[best]!;
  }
  return {
    groups: loads.map((_, group) => items.filter((item) => groupOf.get(item.name) === group)),
    walls: loads.map((load) => wallTimeOf({ load, concurrency })),
  };
};

/** Seconds a script costs when the weights file does not name it. */
export const DEFAULT_WEIGHT_SECONDS = 5;

/**
 * A script's seconds from the weights file. A script the file does not name, or
 * a package it does not name at all, costs DEFAULT_WEIGHT_SECONDS, so it still
 * lands on a shard. An excluded package runs nothing, so it adds nothing.
 */
export const scriptSecondsFrom =
  ({
    weights,
    excluded,
  }: {
    weights: ReadonlyMap<string, ReadonlyMap<string, number>>;
    excluded: ReadonlyMap<string, string>;
  }) =>
  (pkg: { name: string }, script: string): number =>
    excluded.has(pkg.name) ? 0 : (weights.get(pkg.name)?.get(script) ?? DEFAULT_WEIGHT_SECONDS);

/**
 * Parses the weights file. A line is `<package>  <script>  <seconds>`, optionally
 * followed by `# note`. A bad line is an error: one that silently parsed to nothing
 * would put the split back to guessing.
 */
export const parseWeights = (
  source: string,
  file: string,
): { weights: Map<string, Map<string, number>>; errors: string[] } => {
  const weights = new Map<string, Map<string, number>>();
  const errors: string[] = [];
  source.split("\n").forEach((raw, index) => {
    const line = (raw.includes("#") ? raw.slice(0, raw.indexOf("#")) : raw).trim();
    if (line === "") return;
    const match = /^(\S+)\s+(\S+)\s+(\d+(?:\.\d+)?)$/.exec(line);
    const seconds = match ? Number(match[3]) : Number.NaN;
    const scripts = match ? weights.get(match[1]!) : undefined;
    if (!match || !Number.isFinite(seconds) || seconds <= 0 || scripts?.has(match[2]!)) {
      errors.push(
        `::error file=${file},line=${index + 1}::'${line}' is not '<package>  <script>  <seconds>' with a positive number, once per script.`,
      );
      return;
    }
    weights.set(match[1]!, (scripts ?? new Map()).set(match[2]!, seconds));
  });
  return { weights, errors };
};

/**
 * A weights line naming a script its package does not run is stale (renamed or
 * removed) and would read as measured coverage. Packages the workspace lacks are
 * left to the caller's own warning.
 */
export const undefinedWeightScripts = (
  weights: ReadonlyMap<string, ReadonlyMap<string, number>>,
  discovered: readonly DiscoveredPackage[],
): string[] => {
  const scriptsOf = new Map(discovered.map((pkg) => [pkg.name, pkg.scripts]));
  return [...weights].flatMap(([name, scripts]) => {
    const defined = scriptsOf.get(name);
    return defined
      ? [...scripts.keys()].filter((s) => !defined.includes(s)).map((s) => `${name}  ${s}`)
      : [];
  });
};

/**
 * The nightly flaky-test hunt names each package suite's JSON report after the
 * package and script, so the report alone says what to rerun. `:` is not allowed
 * in an artifact path, so a script's colon is written as `~`.
 */
export const reportFileName = ({ pkg, script }: { pkg: string; script: string }): string =>
  `${encodeURIComponent(pkg)}__${script.replaceAll(":", "~")}.json`;

export const parseReportFileName = (name: string): { pkg: string; script: string } | undefined => {
  const match = /^(.+)__([^_]+(?:_[^_]+)*)\.json$/.exec(name);
  if (!match) return undefined;
  return { pkg: decodeURIComponent(match[1]), script: match[2].replaceAll("~", ":") };
};

/**
 * A script's extra arguments in the flaky-test hunt, or undefined when its last command is not
 * `vitest run`: pnpm appends arguments to a script's end, so only one ending in vitest can
 * take them, and any other is not run in the hunt. dev/docs/nightly-suite.md.
 */
export const vitestArgsFor = ({
  body,
  extra,
  reportFile,
}: {
  body: string;
  extra: string[];
  reportFile?: string;
}): string[] | undefined => {
  const last =
    body
      .split(/&&|;|\|\|/)
      .at(-1)
      ?.trim() ?? "";
  if (!/^(?:[A-Z_][A-Z0-9_]*=\S*\s+)*vitest\s+run\b/.test(last)) return undefined;
  const report = reportFile
    ? ["--reporter=default", "--reporter=json", `--outputFile.json=${reportFile}`]
    : [];
  return [...extra, ...report];
};

/** One script of one package: the unit the pool schedules. */
export interface SuiteJob {
  pkg: DiscoveredPackage;
  script: string;
}

/**
 * The serial lanes. Integration files share one datastore and browser lanes one Playwright
 * browser cache; across lanes they share one `serial` key, because tasks#1178
 * saw a browser run fail while an integration run overlapped it. Others are `shared`.
 */
const LANES: Record<string, "integration" | "browser"> = {
  "test:integration": "integration",
  "test:browser": "browser",
};
export const laneOf = (script: string): "integration" | "browser" | "shared" =>
  LANES[script] ?? "shared";

/**
 * Packages whose suites keep the launcher's two workers even with the shard to
 * themselves: design-system's story tests time out under any CPU sharing, and
 * more workers in one suite is sharing too.
 */
export const KEEPS_LAUNCHER_WORKERS: ReadonlySet<string> = new Set(["@langwatch/design-system"]);

/**
 * What a job adds to its environment. A heavy unit suite runs alone, so it takes
 * every core rather than the launcher's two. Integration and browser lanes keep
 * their own counts: their files share a datastore or a browser.
 */
export const workerEnvFor = ({
  job,
  heavy,
  cores,
}: {
  job: SuiteJob;
  heavy: boolean;
  cores: number;
}): Record<string, string> =>
  heavy && cores > 2 && laneOf(job.script) === "shared" && !KEEPS_LAUNCHER_WORKERS.has(job.pkg.name)
    ? { VITEST_MAX_WORKERS: String(cores) }
    : {};

/** The scripts nx.json caches. They run through Nx, so an unchanged suite replays its pass. */
const CACHED_SCRIPTS = new Set(["test", "test:unit"]);

/** The pnpm arguments that run a job; dependencies are built by an earlier step. */
export const commandFor = (job: SuiteJob): string[] =>
  CACHED_SCRIPTS.has(job.script)
    ? [
        "exec",
        "nx",
        "run-many",
        "--targets",
        job.script,
        "--projects",
        job.pkg.name,
        "--excludeTaskDependencies",
        "--outputStyle=stream-without-prefixes",
      ]
    : ["--filter", job.pkg.name, "run", job.script];

/**
 * Suite 1800s (slowest 706s); leg 2280s from runner start, as setup took up to
 * 276s: 276 + 2280 + 120s slack fits the 45-minute job. A suite dies at the
 * sooner of the two, named in an error line.
 */
export const DEFAULT_SUITE_TIMEOUT_SECONDS = 1800;
export const DEFAULT_LEG_DEADLINE_SECONDS = 2280;

const parsePositiveSeconds = ({
  value,
  name,
  fallback,
}: {
  value: string | undefined;
  name: string;
  fallback: number;
}): number => {
  if (value === undefined || value.trim() === "") return fallback;
  const seconds = Number(value);
  if (!Number.isInteger(seconds) || seconds < 1)
    throw new Error(`${name} must be a positive integer, got "${value}".`);
  return seconds;
};

/** Reads PACKAGE_SUITES_TIMEOUT_SECONDS; unset or empty gives the default. */
export const parseSuiteTimeoutSeconds = (value: string | undefined): number =>
  parsePositiveSeconds({
    value,
    name: "PACKAGE_SUITES_TIMEOUT_SECONDS",
    fallback: DEFAULT_SUITE_TIMEOUT_SECONDS,
  });

/** Reads PACKAGE_SUITES_LEG_DEADLINE_SECONDS; unset or empty gives the default. */
export const parseLegDeadlineSeconds = (value: string | undefined): number =>
  parsePositiveSeconds({
    value,
    name: "PACKAGE_SUITES_LEG_DEADLINE_SECONDS",
    fallback: DEFAULT_LEG_DEADLINE_SECONDS,
  });

/**
 * SIGKILLs the script's process group (it is spawned detached), so vitest and
 * browser workers die too.
 */
export const killProcessTree = (child: ScriptProcess) => {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    // Already gone.
  }
};

/** Holds `child` in `running` until it closes, so a signal handler can kill what is live. */
export const trackWhileRunning = <T extends ScriptProcess>({
  running,
  child,
}: {
  running: Set<ScriptProcess>;
  child: T;
}): T => {
  running.add(child);
  child.on("close", () => running.delete(child));
  return child;
};

/** Kills the process tree of every tracked suite. */
export const killAll = ({
  running,
  kill = killProcessTree,
}: {
  running: Set<ScriptProcess>;
  kill?: (child: ScriptProcess) => void;
}) => {
  for (const child of running) kill(child);
};

/**
 * Parses `PACKAGE_SUITES_CONCURRENCY`. Absent means one suite at a time; a
 * malformed value is an error, never a silent guess.
 */
export const parseConcurrency = (value: string | undefined): number => {
  if (value === undefined || value.trim() === "") return 1;
  const parsed = /^\d+$/.test(value.trim()) ? Number(value.trim()) : Number.NaN;
  if (!(parsed >= 1)) {
    throw new Error(`PACKAGE_SUITES_CONCURRENCY='${value}' is not a positive whole number.`);
  }
  return parsed;
};

/**
 * Which lanes a leg of the job runs. Browser suites get a runner of their own:
 * a container starting beside one changes the network and Chromium aborts its
 * module loads with ERR_NETWORK_CHANGED. `all` is a local run's default.
 */
export type LaneFilter = "all" | "browser" | "no-browser";

/** Parses `PACKAGE_SUITES_LANES`. Absent means every lane; anything else is an error. */
export const parseLanes = (value: string | undefined): LaneFilter => {
  const lanes = value?.trim() ?? "";
  if (lanes === "") return "all";
  if (lanes === "browser" || lanes === "no-browser") return lanes;
  throw new Error(`PACKAGE_SUITES_LANES='${value}' is not 'browser' or 'no-browser'.`);
};

/** The packages with only the scripts `lanes` admits; a package left with none is dropped. */
const withLanes = ({
  packages,
  lanes,
}: {
  packages: readonly DiscoveredPackage[];
  lanes: LaneFilter;
}): DiscoveredPackage[] =>
  lanes === "all"
    ? [...packages]
    : packages.flatMap((pkg) => {
        const scripts = pkg.scripts.filter(
          (script) => (laneOf(script) === "browser") === (lanes === "browser"),
        );
        return scripts.length === 0 ? [] : [{ ...pkg, scripts }];
      });

/**
 * What one shard runs: the lanes this leg admits, split over `shard.total` by wall
 * time, this shard's jobs heaviest first. `weightOf` is the kept scripts' summed
 * seconds; the runner judges heaviness by it too.
 */
export const planShard = ({
  packages,
  lanes,
  shard,
  scriptSeconds,
  concurrency,
  excluded,
}: {
  packages: readonly DiscoveredPackage[];
  lanes: LaneFilter;
  shard: { index: number; total: number };
  scriptSeconds: (pkg: DiscoveredPackage, script: string) => number;
  concurrency: number;
  excluded: Map<string, string>;
}): {
  assigned: DiscoveredPackage[];
  seconds: number;
  jobs: SuiteJob[];
  weightOf: (pkg: DiscoveredPackage) => number;
} => {
  const items = withLanes({ packages, lanes });
  const weightOf = (pkg: DiscoveredPackage): number =>
    pkg.scripts.reduce((sum, script) => sum + scriptSeconds(pkg, script), 0);
  const split = balanceByWallTime({ items, scriptSeconds, concurrency, total: shard.total });
  const assigned = split.groups[shard.index - 1] ?? [];
  return {
    assigned,
    seconds: split.walls[shard.index - 1] ?? 0,
    jobs: jobsFor(heaviestFirst({ packages: assigned, weightOf }), excluded),
    weightOf,
  };
};

/** Every script the gate runs, package by package; an excluded package has none. */
export const jobsFor = (
  packages: readonly DiscoveredPackage[],
  excluded: Map<string, string>,
): SuiteJob[] =>
  packages
    .filter((pkg) => !excluded.has(pkg.name))
    .flatMap((pkg) => pkg.scripts.map((script) => ({ pkg, script })));

/** Starts queued jobs, in order where it can, until the pool is full or none can start. */
const startReady = ({
  queue,
  concurrency,
  running,
  startable,
  start,
}: {
  queue: SuiteJob[];
  concurrency: number;
  running: Set<Promise<void>>;
  startable: (job: SuiteJob) => boolean;
  start: (job: SuiteJob) => void;
}) => {
  let index = queue.findIndex(startable);
  while (running.size < concurrency && index !== -1) {
    start(queue.splice(index, 1)[0]!);
    index = queue.findIndex(startable);
  }
};

/**
 * Runs every job, at most `concurrency` at once, in order where it can. A package runs
 * one script at a time, integration and browser jobs share one slot, and a heavy job
 * runs alone. Every job runs even after one fails.
 */
export const runJobs = async ({
  jobs,
  concurrency,
  run,
  isHeavy = () => false,
}: {
  jobs: readonly SuiteJob[];
  concurrency: number;
  run: (job: SuiteJob) => Promise<number>;
  isHeavy?: (pkg: DiscoveredPackage) => boolean;
}): Promise<Map<SuiteJob, number>> => {
  const statuses = new Map<SuiteJob, number>();
  const queue = [...jobs];
  const busy = new Set<string>();
  const running = new Set<Promise<void>>();
  const start = (job: SuiteJob) => {
    const keys = keysOf(job, isHeavy);
    for (const key of keys) busy.add(key);
    const settled: Promise<void> = run(job)
      .catch(() => 1)
      .then((status) => {
        statuses.set(job, status);
        for (const key of keys) busy.delete(key);
        running.delete(settled);
      });
    running.add(settled);
  };
  const startable = (job: SuiteJob) =>
    canStart({ job, queue, busy, running: running.size, isHeavy });
  while (queue.length > 0 || running.size > 0) {
    startReady({ queue, concurrency, running, startable, start });
    await Promise.race(running);
  }
  return statuses;
};

/**
 * The shard-wide keys a job holds while it runs: package, `serial` for lane jobs, heavy.
 * Integration and browser jobs share one `serial` key, so they never overlap; a browser
 * run failed to load its test file 3/3 while an integration run overlapped it (tasks#1178).
 */
const keysOf = (job: SuiteJob, isHeavy: (pkg: DiscoveredPackage) => boolean): string[] => {
  const lane = laneOf(job.script);
  return [
    `package:${job.pkg.name}`,
    ...(lane === "shared" ? [] : ["serial"]),
    ...(isHeavy(job.pkg) ? ["heavy"] : []),
  ];
};

/** Only a package's earliest queued script may start, so its lanes keep their order. */
const isEarliest = (job: SuiteJob, queue: readonly SuiteJob[]) =>
  queue.find((queued) => queued.pkg.name === job.pkg.name) === job;

/**
 * Whether `job` may start now. A heavy job waits for the shard to drain; while one
 * runs or waits as its package's next script, nothing light starts.
 */
const canStart = ({
  job,
  queue,
  busy,
  running,
  isHeavy,
}: {
  job: SuiteJob;
  queue: readonly SuiteJob[];
  busy: ReadonlySet<string>;
  running: number;
  isHeavy: (pkg: DiscoveredPackage) => boolean;
}): boolean => {
  if (!isEarliest(job, queue)) return false;
  if (isHeavy(job.pkg)) return running === 0;
  const heavyWaiting = queue.some((queued) => isHeavy(queued.pkg) && isEarliest(queued, queue));
  return !heavyWaiting && keysOf(job, isHeavy).every((key) => !busy.has(key)) && !busy.has("heavy");
};

/** A package's single verdict from its scripts' exit codes. */
export const outcomeOf = (
  pkg: DiscoveredPackage,
  excluded: Map<string, string>,
  statusOf: (script: string) => number,
): SuiteOutcome => {
  const reason = excluded.get(pkg.name);
  if (reason !== undefined) return { name: pkg.name, outcome: "skipped", reason };
  // The first failing script in declared order is what the package is blamed on.
  const failedScript = pkg.scripts.find((script) => statusOf(script) !== 0);
  return failedScript === undefined
    ? { name: pkg.name, outcome: "passed" }
    : { name: pkg.name, outcome: "failed", failedScript };
};

/** A started script as the runner sees it: its two output streams, and its end. */
export interface ScriptProcess {
  pid?: number;
  stdout: { on(event: "data", listener: (chunk: Buffer) => void): unknown } | null;
  stderr: { on(event: "data", listener: (chunk: Buffer) => void): unknown } | null;
  on(event: "error", listener: (error?: unknown) => void): unknown;
  on(event: "close", listener: (code: number | null) => void): unknown;
}

/**
 * Starts each job's script and settles with its exit code. Live, the output
 * streams straight through; otherwise it is held and printed as one group when
 * the script ends, so two suites never interleave.
 */
export const createSuiteRunner = ({
  live,
  start,
  log,
  write,
  now = Date.now,
  timeoutMs = Number.POSITIVE_INFINITY,
  legDeadlineMs = Number.POSITIVE_INFINITY,
  schedule = realSchedule,
  kill = () => {},
}: {
  live: boolean;
  start: (job: SuiteJob) => ScriptProcess;
  log: (line: string) => void;
  write: (output: Buffer) => void;
  now?: () => number;
  /** Longest one script may run before it is killed and failed. */
  timeoutMs?: number;
  /** Time from runner creation by which every suite must be done; later suites get the rest. */
  legDeadlineMs?: number;
  /** Arms a timer and returns its cancel; injected so tests need no real waits. */
  schedule?: (fn: () => void, ms: number) => () => void;
  /** Ends a script's whole process tree; a hung suite's workers outlive pnpm. */
  kill?: (child: ScriptProcess) => void;
}) => {
  const unfinished = new Map<SuiteJob, { title: string; chunks: Buffer[] }>();
  const deadlineAt = now() + legDeadlineMs;
  const run = (job: SuiteJob): Promise<number> =>
    new Promise((settle) => {
      const startedAt = now();
      const leftMs = deadlineAt - startedAt;
      if (leftMs <= 0) {
        log(timeoutLine({ job, seconds: 0, byDeadline: true }));
        settle(1);
        return;
      }
      const title = `${job.pkg.name} (${job.pkg.dir}) — pnpm run ${job.script}`;
      log(openLine({ live, title }));
      const chunks: Buffer[] = [];
      if (!live) unfinished.set(job, { title, chunks });
      const finish = once((status: number) => {
        report({
          unfinished,
          live,
          log,
          write,
          job,
          title,
          chunks,
          seconds: (now() - startedAt) / 1000,
        });
        settle(status);
      });
      const say = (line: string) => (live ? log(line) : chunks.push(Buffer.from(`${line}\n`)));
      const child = watchScript({ job, start, chunks, say, finish });
      if (child === undefined) return;
      armTimeout({
        child,
        job,
        limitMs: Math.min(timeoutMs, leftMs),
        byDeadline: leftMs <= timeoutMs,
        schedule,
        elapsedSeconds: () => (now() - startedAt) / 1000,
        log,
        kill,
        finish,
      });
    });
  /** What the scripts still running have printed so far, for a cancelled run. */
  const flushUnfinished = () => {
    for (const [job, { title, chunks }] of unfinished) {
      unfinished.delete(job);
      printGroup({ log, write, header: `${title} (unfinished)`, chunks });
    }
  };
  return { run, flushUnfinished };
};

const report = ({
  unfinished,
  live,
  log,
  write,
  job,
  title,
  chunks,
  seconds,
}: {
  unfinished: Map<SuiteJob, unknown>;
  live: boolean;
  log: (line: string) => void;
  write: (output: Buffer) => void;
  job: SuiteJob;
  title: string;
  chunks: Buffer[];
  seconds: number;
}) => {
  // Absent once flushed on cancellation: its output is printed already.
  const pending = unfinished.delete(job);
  if (live) log("::endgroup::");
  else if (pending)
    printGroup({ log, write, header: `${title} (${Math.round(seconds)}s)`, chunks });
};

const openLine = ({ live, title }: { live: boolean; title: string }) =>
  live ? `::group::${title}` : `started: ${title}`;

const realSchedule = (fn: () => void, ms: number) => {
  const timer = setTimeout(fn, ms);
  timer.unref();
  return () => clearTimeout(timer);
};

const timeoutLine = ({
  job,
  seconds,
  byDeadline,
}: {
  job: SuiteJob;
  seconds: number;
  byDeadline: boolean;
}) =>
  `::error::package suite ${job.pkg.name} (pnpm run ${job.script}) timed out after ${seconds}s${byDeadline ? " (leg deadline)" : ""}`;

/**
 * `close` waits for every holder of the output pipes, so a hung worker would
 * never settle the suite: fail it here instead of waiting for it.
 */
const armTimeout = ({
  child,
  job,
  limitMs,
  byDeadline,
  schedule,
  elapsedSeconds,
  log,
  kill,
  finish,
}: {
  child: ScriptProcess;
  job: SuiteJob;
  limitMs: number;
  byDeadline: boolean;
  schedule: (fn: () => void, ms: number) => () => void;
  elapsedSeconds: () => number;
  log: (line: string) => void;
  kill: (child: ScriptProcess) => void;
  finish: (status: number) => void;
}) => {
  if (!Number.isFinite(limitMs)) return;
  const cancel = schedule(() => {
    log(timeoutLine({ job, seconds: Math.round(elapsedSeconds()), byDeadline }));
    kill(child);
    finish(1);
  }, limitMs);
  for (const event of ["close", "error"] as const) child.on(event, cancel);
};

const printGroup = ({
  log,
  write,
  header,
  chunks,
}: {
  log: (line: string) => void;
  write: (output: Buffer) => void;
  header: string;
  chunks: Buffer[];
}) => {
  log(`::group::${header}`);
  write(Buffer.concat(chunks));
  log("::endgroup::");
};

/** Starts a job's script and settles `finish` with its exit code, saying why if it never ran. */
const watchScript = ({
  job,
  start,
  chunks,
  say,
  finish,
}: {
  job: SuiteJob;
  start: (job: SuiteJob) => ScriptProcess;
  chunks: Buffer[];
  say: (line: string) => unknown;
  finish: (status: number) => void;
}): ScriptProcess | undefined => {
  const failToStart = (error: unknown) => {
    say(`could not start pnpm run ${job.script}: ${String(error)}`);
    finish(1);
  };
  const started = startSafely(() => start(job));
  if ("error" in started) {
    failToStart(started.error);
    return undefined;
  }
  collectOutput(started.child, chunks);
  started.child.on("error", failToStart);
  started.child.on("close", (code: number | null) => finish(code ?? 1));
  return started.child;
};

/** Calls `fn` the first time only: a process can report an error and then close. */
const once = <T>(fn: (value: T) => void) => {
  let called = false;
  return (value: T) => {
    if (called) return;
    called = true;
    fn(value);
  };
};

/** The started process, or what starting it threw. */
const startSafely = (start: () => ScriptProcess): { child: ScriptProcess } | { error: unknown } => {
  try {
    return { child: start() };
  } catch (error) {
    return { error };
  }
};

const collectOutput = (child: ScriptProcess, chunks: Buffer[]) => {
  child.stdout?.on("data", (chunk: Buffer) => chunks.push(chunk));
  child.stderr?.on("data", (chunk: Buffer) => chunks.push(chunk));
};

/** One line per excluded package: an exclusion nobody can see reads as never found. */
export const exclusionNotices = (
  packages: readonly DiscoveredPackage[],
  excluded: Map<string, string>,
): string[] =>
  packages.flatMap((pkg) => {
    const reason = excluded.get(pkg.name);
    return reason === undefined ? [] : [`not run: ${pkg.name} — ${reason}`];
  });

/** One annotation per failed package, naming the script it is blamed on. */
export const failureAnnotations = (outcomes: readonly SuiteOutcome[]): string[] =>
  outcomes
    .filter((outcome) => outcome.outcome === "failed")
    .map(
      (outcome) =>
        `::error::${outcome.name} failed (pnpm run ${outcome.failedScript}). Fix it, or add it to ` +
        `.github/package-suites.excluded with a reason.`,
    );

export const summarise = (outcomes: SuiteOutcome[]): string[] => {
  const count = (kind: SuiteOutcome["outcome"]) =>
    outcomes.filter((o) => o.outcome === kind).length;
  const lines = [
    "### Package suites",
    "",
    "| outcome | count |",
    "| --- | --- |",
    `| passed | ${count("passed")} |`,
    `| failed | ${count("failed")} |`,
    `| excluded (registered, not run) | ${count("skipped")} |`,
  ];
  const failed = outcomes.filter((o) => o.outcome === "failed");
  if (failed.length > 0) {
    lines.push("", `Failed: ${failed.map((o) => o.name).join(" ")}`);
  }
  return lines;
};

const isEntrypoint = (): boolean =>
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isEntrypoint()) {
  const root = process.cwd();
  const registerPath = join(root, ".github/package-suites.excluded");

  if (!existsSync(registerPath)) {
    console.error(`::error::excluded register is missing: ${registerPath}`);
    process.exit(1);
  }
  const { entries, errors } = parseRegister(
    readFileSync(registerPath, "utf8"),
    ".github/package-suites.excluded",
  );
  for (const error of errors) console.error(error);
  if (errors.length > 0) process.exit(1);

  let projects: PnpmProject[];
  try {
    projects = JSON.parse(
      execFileSync("pnpm", ["list", "--recursive", "--depth", "-1", "--json"], {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      }),
    );
  } catch {
    console.error(
      "::error::pnpm list returned nothing. The workspace could not be enumerated, so this job cannot know what it is meant to run.",
    );
    process.exit(1);
  }

  const discovered = discover(projects, root);
  if (discovered.length === 0) {
    console.error(
      "::error::No workspace package declares a suite script. That is not a state this repository has ever been in, so treat it as a broken discovery step rather than as good news.",
    );
    process.exit(1);
  }

  const stale = staleEntries(
    entries,
    discovered.map((p) => p.name),
  );
  for (const name of stale) {
    console.error(
      `::error::'${name}' is registered but no workspace package by that name declares a test script. Delete the line, or fix the name if the package was renamed.`,
    );
  }
  if (stale.length > 0) process.exit(1);

  const excluded = new Map(entries.map((e) => [e.name, e.reason]));
  let shard: { index: number; total: number };
  try {
    shard = parseShard(process.env.PACKAGE_SUITES_SHARD);
  } catch (error) {
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
  let only: Set<string> | undefined;
  try {
    only = parseOnly(process.env.PACKAGE_SUITES_ONLY);
  } catch (error) {
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
  // Narrowed after the stale-register check, which has to see every package.
  const reached = only ? discovered.filter((pkg) => only.has(pkg.name)) : discovered;
  if (only) console.log(`Affected by this change: ${reached.length} of ${discovered.length}.`);
  const weightsPath = join(root, ".github/package-suites.weights");
  const parsedWeights = parseWeights(
    existsSync(weightsPath) ? readFileSync(weightsPath, "utf8") : "",
    ".github/package-suites.weights",
  );
  for (const error of parsedWeights.errors) console.error(error);
  if (parsedWeights.errors.length > 0) process.exit(1);
  const known = new Set(discovered.map((p) => p.name));
  for (const name of parsedWeights.weights.keys()) {
    if (!known.has(name)) {
      console.log(`::warning::'${name}' has a weight but is not a workspace package.`);
    }
  }
  const staleScripts = undefinedWeightScripts(parsedWeights.weights, discovered);
  for (const line of staleScripts) {
    console.error(
      `::error::'${line}' has a weight but the package does not run that script. Delete the line, or fix the script name if it was renamed.`,
    );
  }
  if (staleScripts.length > 0) process.exit(1);
  const scriptSeconds = scriptSecondsFrom({ weights: parsedWeights.weights, excluded });
  let concurrency: number;
  try {
    concurrency = parseConcurrency(process.env.PACKAGE_SUITES_CONCURRENCY);
  } catch (error) {
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
  let lanes: LaneFilter;
  try {
    lanes = parseLanes(process.env.PACKAGE_SUITES_LANES);
  } catch (error) {
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
  // Every shard reads the same concurrency and lanes from the job's env, so they agree.
  const plan = planShard({
    packages: reached,
    lanes,
    shard,
    scriptSeconds,
    concurrency,
    excluded,
  });
  const { assigned } = plan;
  console.log(`Lanes: ${lanes} (PACKAGE_SUITES_LANES).`);
  console.log(
    `Shard ${shard.index}/${shard.total}: ${assigned.length} of ${reached.length} packages, ` +
      `about ${Math.round(plan.seconds)}s of suites.`,
  );
  // The nightly flaky-test hunt (.github/workflows/nightly.yml) reruns the suites
  // with vitest's shuffle and seed and a JSON report each; unset, nothing changes.
  const hunt = process.env.PACKAGE_SUITES_VITEST_ARGS;
  const reportDir = process.env.PACKAGE_SUITES_REPORT_DIR;
  const extraArgsFor = (pkg: DiscoveredPackage, script: string): string[] | undefined => {
    if (hunt === undefined || hunt.trim() === "") return [];
    const body = (JSON.parse(readFileSync(join(root, pkg.dir, "package.json"), "utf8")).scripts ??
      {})[script] as string | undefined;
    return vitestArgsFor({
      body: body ?? "",
      extra: hunt.trim().split(/\s+/),
      reportFile: reportDir
        ? join(resolve(reportDir), reportFileName({ pkg: pkg.name, script }))
        : undefined,
    });
  };
  for (const line of exclusionNotices(assigned, excluded)) console.log(line);
  // A suite keeps its own configured worker count unless workerEnvFor gives a
  // heavy unit suite every core; VITEST_MAX_WORKERS outranks the config, so it
  // is never set for an integration suite, whose serial files would overlap.
  const cores = availableParallelism();
  const live = concurrency === 1;
  console.log(`Running up to ${concurrency} suite(s) at once.`);
  let suiteTimeoutSeconds: number;
  try {
    suiteTimeoutSeconds = parseSuiteTimeoutSeconds(process.env.PACKAGE_SUITES_TIMEOUT_SECONDS);
  } catch (error) {
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
  let legDeadlineSeconds: number;
  try {
    legDeadlineSeconds = parseLegDeadlineSeconds(process.env.PACKAGE_SUITES_LEG_DEADLINE_SECONDS);
  } catch (error) {
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
  const huntCommandFor = (job: SuiteJob): string[] | undefined => {
    const extra = extraArgsFor(job.pkg, job.script) ?? [];
    return extra.length > 0 ? ["--filter", job.pkg.name, "run", job.script, ...extra] : undefined;
  };
  const running = new Set<ScriptProcess>();
  const runner = createSuiteRunner({
    live,
    timeoutMs: suiteTimeoutSeconds * 1000,
    legDeadlineMs: legDeadlineSeconds * 1000,
    kill: killProcessTree,
    start: (job) =>
      trackWhileRunning({
        running,
        child:
          // The hunt skips nx, whose cache would replay a result instead of
          // rerunning under the seed.
          spawn("pnpm", huntCommandFor(job) ?? commandFor(job), {
            detached: true,
            stdio: live ? "inherit" : ["ignore", "pipe", "pipe"],
            env: {
              ...process.env,
              ...workerEnvFor({
                job,
                heavy: isHeavyPackage({ weightOf: plan.weightOf, pkg: job.pkg }),
                cores,
              }),
            },
          }),
      }),
    log: (line) => console.log(line),
    write: (output) => process.stdout.write(output),
  });
  // Suites are detached, so a signal to this process no longer reaches them.
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      killAll({ running });
      if (live) process.exit(1);
      runner.flushUnfinished();
      // Exits once stdout has drained, so the flushed output is not cut short.
      process.stdout.write("", () => process.exit(1));
    });
  }

  const statuses = await runJobs({
    jobs: plan.jobs,
    concurrency,
    run: (job) => {
      if (extraArgsFor(job.pkg, job.script) !== undefined) return runner.run(job);
      console.log(
        `not a vitest script, not run in the flaky-test hunt: ${job.pkg.name} ${job.script}`,
      );
      return Promise.resolve(0);
    },
    isHeavy: (pkg) => isHeavyPackage({ weightOf: plan.weightOf, pkg }),
  });
  const statusOf = (pkg: DiscoveredPackage) => (script: string) =>
    [...statuses].find(([job]) => job.pkg === pkg && job.script === script)?.[1] ?? 1;
  const outcomes = assigned.map((pkg) => outcomeOf(pkg, excluded, statusOf(pkg)));
  for (const line of failureAnnotations(outcomes)) console.log(line);

  const summary = summarise(outcomes);
  for (const line of summary) console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) {
    const refresh = ["", "Refresh the shard weights with `go run ./cmd/suiteweights`."];
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${[...summary, ...refresh].join("\n")}\n`);
  }

  const failed = outcomes.filter((o) => o.outcome === "failed");
  if (failed.length > 0) {
    console.error(`::error::${failed.length} package suite(s) failed and are not registered.`);
    // Not process.exit: on a pipe it drops whatever of a suite's output is still past 64 KiB.
    process.exitCode = 1;
  } else {
    console.log(
      `All ${outcomes.filter((o) => o.outcome === "passed").length} package suites passed.`,
    );
  }
}
