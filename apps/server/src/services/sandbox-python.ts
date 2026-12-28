import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";

import { nowInstant } from "@langwatch/time";
import { execa } from "execa";
import { z } from "zod";

import type { LangwatchPaths } from "../shared/paths.ts";
import { execAndPipe, logFileName } from "./_pipe-to-bus.ts";
import type { EventBus } from "./event-bus.ts";

/**
 * The Python nlpgo runs code blocks and the format and context checks on. The image ships one with
 * the libraries those checks import; here it is a virtual environment in LANGWATCH_HOME, made from
 * the same pinned list (specs/npx-installer/03-services.feature).
 */

/** Where nlpgo reads its interpreter from (resolveSandboxPython in services/nlpgo/cmd/root.go). */
const INTERPRETER_KEYS = ["NLPGO_ENGINE_SANDBOX_PYTHON", "SANDBOX_PYTHON"] as const;

const REQUIREMENTS = "services/nlpgo/app/engine/blocks/codeblock/sandbox-requirements.txt";

/** The versions every pinned library has a ready-made package for. */
const FITTING_VERSIONS = ["3.14", "3.13", "3.12", "3.11"];
const VERSIONS_TEXT = "3.11 to 3.14";
const VERSIONS_FOR_UV = ">=3.11,<3.15";

/** What the checks import: a venv whose Python was upgraded or removed fails here. */
const CHECK_LIBRARIES = "import sqlglot, markdown, jsonschema, rapidfuzz";

const DESCRIBE = `import json, site, sys
from importlib.util import find_spec
print(json.dumps({
  "version": "%d.%d" % sys.version_info[:2],
  "canCreateVenv": all(find_spec(name) is not None for name in ("venv", "ensurepip")),
  "packageDirs": site.getsitepackages(),
}))`;

/** Makes the packages of the python3 on the PATH importable, after the pinned ones. */
const HOST_PACKAGES_FILE = "langwatch-host-packages.pth";

const PROBE_TIMEOUT_MS = 10_000;
/** For the whole step, however many Pythons it tries: nlpgo waits for it. */
const INSTALL_TIMEOUT_MS = 2 * 60_000;
/** How long a start goes on without retrying an install that failed. */
const RETRY_AFTER_MS = 24 * 60 * 60_000;

const SERVICE = "prepare:nlpgo";

type SandboxPythonInput = {
  paths: Pick<LangwatchPaths, "root" | "bin" | "logs">;
  bus: EventBus;
  appRootDir: string;
  /** The person's shell and .env. */
  env: Record<string, string | undefined>;
  /** Install again although it failed in the last day: the person asked for an install. */
  shouldRetry?: boolean;
};

const hostPythonSchema = z.object({
  version: z.string().regex(/^3\.\d+$/),
  canCreateVenv: z.boolean(),
  packageDirs: z.array(z.string()),
});
type HostPython = z.infer<typeof hostPythonSchema> & { bin: string };

/** One way to make the environment: a Python's own venv and pip, or uv with a Python it takes. */
type Way = { kind: "python"; bin: string } | { kind: "uv"; bin: string; python: string };

/**
 * What to add to nlpgo's environment. Empty when the person names an interpreter of their own, or
 * when none could be prepared: one line then says which checks need it, and the rest boots.
 */
export async function ensureSandboxPython(
  input: SandboxPythonInput,
): Promise<Record<string, string>> {
  if (INTERPRETER_KEYS.some((key) => input.env[key]?.trim())) return {};
  try {
    const host = await describe(onPath("python3"));
    // One per version of the python3 on the PATH, so changing environments installs nothing again.
    const home = join(input.paths.root, "sandbox-python");
    const venv = join(home, host?.version ?? "default");
    const python = join(venv, "bin", "python");
    if (!(await isPrepared({ input, home, venv, python }))) return {};
    await shareHostPackages({ host, python });
    return { SANDBOX_PYTHON: python };
  } catch {
    noticeFailed(input);
    return {};
  }
}

/** Whether the environment holds the pinned libraries, installing them when it does not. */
async function isPrepared({
  input,
  home,
  venv,
  python,
}: {
  input: SandboxPythonInput;
  home: string;
  venv: string;
  python: string;
}): Promise<boolean> {
  const marker = join(venv, ".installed-requirements");
  const requirements = publishedRequirements(input.appRootDir);
  const hash = createHash("sha256").update(requirements).digest("hex");
  if (holds({ path: marker, hash }) && (await runs({ bin: python, code: CHECK_LIBRARIES }))) {
    return true;
  }
  const failed = `${venv}.failed`;
  if (!input.shouldRetry && holds({ path: failed, hash }) && ageMs(failed) < RETRY_AFTER_MS) {
    noticeFailed(input);
    return false;
  }

  const ways = await waysToInstall(input.paths.bin);
  if (ways.length === 0) {
    noticeMissing({
      bus: input.bus,
      remedy: `Install Python ${VERSIONS_TEXT} with its venv module, or uv, and start again`,
    });
    return false;
  }
  mkdirSync(home, { recursive: true });
  if (!(await install({ input, ways, venv, python, requirements }))) {
    writeFileSync(failed, `${hash}\n`);
    noticeFailed(input);
    return false;
  }
  writeFileSync(marker, `${hash}\n`);
  rmSync(failed, { force: true });
  return true;
}

const holds = ({ path, hash }: { path: string; hash: string }): boolean =>
  existsSync(path) && readFileSync(path, "utf8").trim() === hash;

const ageMs = (path: string): number => nowInstant().epochMilliseconds - statSync(path).mtimeMs;

function noticeFailed({ bus, paths }: SandboxPythonInput): void {
  const log = join(paths.logs, logFileName(SERVICE));
  noticeMissing({
    bus,
    remedy: `Installing them failed: fix what ${log} says and run \`npx @langwatch/server install\``,
  });
}

function noticeMissing({ bus, remedy }: { bus: EventBus; remedy: string }): void {
  bus.emit({
    type: "log",
    service: "nlpgo",
    stream: "stderr",
    isNotice: true,
    line: `SQL, markdown and JSON schema format checks, and context checks that compare texts, need Python libraries that are missing. ${remedy}. Everything else works without them.`,
  });
}

/** The image's list without the two local packages its build copies to /tmp. */
function publishedRequirements(appRootDir: string): string {
  return readFileSync(join(appRootDir, REQUIREMENTS), "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#") && !line.startsWith("/"))
    .join("\n");
}

/** Tries each way until one leaves a Python the checks run on, within one time limit. */
async function install({
  input: { paths, bus },
  ways,
  venv,
  python,
  requirements,
}: {
  input: SandboxPythonInput;
  ways: Way[];
  venv: string;
  python: string;
  requirements: string;
}): Promise<boolean> {
  bus.emit({ type: "starting", service: SERVICE as never });
  const startedAt = nowInstant().epochMilliseconds;
  const elapsedMs = () => nowInstant().epochMilliseconds - startedAt;
  const list = join(paths.root, "sandbox-requirements.txt");
  writeFileSync(list, `${requirements}\n`);

  for (const way of ways) {
    try {
      for (const { bin, args } of commandsOf({ way, venv, python, list })) {
        const timeout = INSTALL_TIMEOUT_MS - elapsedMs();
        if (timeout <= 0) return false;
        await execAndPipe({
          bus,
          service: SERVICE,
          bin,
          args,
          logsDir: paths.logs,
          options: { timeout },
        });
      }
    } catch {
      // Its output is in the step's log; the next way may still work.
      continue;
    }
    if (!(await runs({ bin: python, code: CHECK_LIBRARIES }))) continue;
    bus.emit({ type: "healthy", service: SERVICE as never, durationMs: elapsedMs() });
    return true;
  }
  return false;
}

function commandsOf({
  way,
  venv,
  python,
  list,
}: {
  way: Way;
  venv: string;
  python: string;
  list: string;
}): { bin: string; args: string[] }[] {
  if (way.kind === "uv") {
    return [
      { bin: way.bin, args: ["venv", "--clear", "--python", way.python, venv] },
      { bin: way.bin, args: ["pip", "install", "--python", python, "-r", list] },
    ];
  }
  // -s: what only the user's own site-packages hold is hidden from nlpgo, so pip must not count it.
  const pip = ["-s", "-m", "pip", "install", "--disable-pip-version-check"];
  return [
    { bin: way.bin, args: ["-s", "-m", "venv", "--clear", venv] },
    { bin: python, args: [...pip, "--retries", "1", "--timeout", "10", "-r", list] },
  ];
}

/**
 * The python3 on the PATH first, so its packages load too, then the machine's other fitting ones,
 * then a Python uv brings. Debian and Ubuntu split venv out of python3: uv needs none.
 */
async function waysToInstall(binDir: string): Promise<Way[]> {
  const uv = findUv(binDir);
  const ways: Way[] = [];
  const tried = new Set<string>();
  for (const name of ["python3", ...FITTING_VERSIONS.map((version) => `python${version}`)]) {
    const found = await describe(onPath(name));
    if (!found || !FITTING_VERSIONS.includes(found.version) || tried.has(found.version)) continue;
    if (found.canCreateVenv) ways.push({ kind: "python", bin: found.bin });
    else if (uv) ways.push({ kind: "uv", bin: uv, python: found.bin });
    else continue;
    tried.add(found.version);
  }
  return uv ? [...ways, { kind: "uv", bin: uv, python: VERSIONS_FOR_UV }] : ways;
}

/** Releases that still ran a Python service left theirs in LANGWATCH_HOME. */
function findUv(binDir: string): string | undefined {
  const installed = join(binDir, "uv");
  return existsSync(installed) ? installed : onPath("uv");
}

function onPath(name: string): string | undefined {
  return (process.env.PATH ?? "")
    .split(delimiter)
    .filter(Boolean)
    .map((dir) => join(dir, name))
    .find((path) => existsSync(path));
}

/**
 * Code blocks ran on the python3 on the PATH before, an active virtual environment included. Its
 * packages load after the pinned ones, and only into the same version: compiled ones fit no other.
 */
async function shareHostPackages({
  host,
  python,
}: {
  host: HostPython | undefined;
  python: string;
}): Promise<void> {
  const prepared = await describe(python);
  const [packageDir] = prepared?.packageDirs ?? [];
  if (!prepared || !packageDir) return;
  const file = join(packageDir, HOST_PACKAGES_FILE);
  // The prepared Python itself can be the one on the PATH.
  const dirs = host?.packageDirs.filter((dir) => dir !== packageDir) ?? [];
  if (host?.version !== prepared.version || dirs.length === 0) {
    rmSync(file, { force: true });
    return;
  }
  // addsitedir reads their .pth files too, where editable installs are listed.
  writeFileSync(file, `import site; [site.addsitedir(d) for d in ${JSON.stringify(dirs)}]\n`);
}

async function describe(bin: string | undefined): Promise<HostPython | undefined> {
  // Without the command line tools, macOS's own python3 opens an install dialog.
  if (!bin || (process.platform === "darwin" && bin === "/usr/bin/python3")) return undefined;
  try {
    const { stdout } = await execa(bin, ["-s", "-c", DESCRIBE], { timeout: PROBE_TIMEOUT_MS });
    return { ...hostPythonSchema.parse(JSON.parse(stdout)), bin };
  } catch {
    return undefined;
  }
}

/** Runs as nlpgo starts it, so a library only the user's own site-packages holds does not count. */
async function runs({ bin, code }: { bin: string; code: string }): Promise<boolean> {
  try {
    await execa(bin, ["-s", "-c", code], { stdio: "ignore", timeout: PROBE_TIMEOUT_MS });
    return true;
  } catch {
    return false;
  }
}
