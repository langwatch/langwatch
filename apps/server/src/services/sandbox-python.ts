import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";

import { execa } from "execa";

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

/** The oldest Python every pinned library installs on. */
const OLDEST_MINOR = 11;

/** Starts on a Python that is new enough and can create a virtual environment with pip in it. */
const CAN_CREATE_VENV = `import sys, venv, ensurepip; sys.exit(sys.version_info < (3, ${OLDEST_MINOR}))`;

/** What the checks import: a venv whose Python was upgraded or removed fails here. */
const CHECK_LIBRARIES = "import sqlglot, markdown, jsonschema, rapidfuzz";

const PROBE_TIMEOUT_MS = 10_000;
const INSTALL_TIMEOUT_MS = 5 * 60_000;

const SERVICE = "prepare:nlpgo";

type SandboxPythonInput = {
  paths: Pick<LangwatchPaths, "root" | "bin" | "logs">;
  bus: EventBus;
  appRootDir: string;
  /** The person's shell and .env. */
  env: Record<string, string | undefined>;
};

/**
 * What to add to nlpgo's environment. Empty when the person names an interpreter of their own, or
 * when none could be prepared: one line then says which checks need it, and the rest boots.
 */
export async function ensureSandboxPython(
  input: SandboxPythonInput,
): Promise<Record<string, string>> {
  if (INTERPRETER_KEYS.some((key) => input.env[key]?.trim())) return {};
  const venv = join(input.paths.root, "sandbox-python");
  const python = join(venv, "bin", "python");
  const marker = join(venv, ".installed-requirements");
  try {
    const requirements = publishedRequirements(input.appRootDir);
    const hash = createHash("sha256").update(requirements).digest("hex");
    const isCurrent = existsSync(marker) && readFileSync(marker, "utf8").trim() === hash;
    if (isCurrent && (await runs({ bin: python, code: CHECK_LIBRARIES }))) {
      return { SANDBOX_PYTHON: python };
    }
    const tools = await findTools(input.paths.bin);
    if (!tools) {
      noticeMissing({
        bus: input.bus,
        remedy: `Install Python 3.${OLDEST_MINOR} or newer with its venv module, or uv, and start again`,
      });
      return {};
    }
    await install({ ...input, tools, venv, python, requirements });
    writeFileSync(marker, `${hash}\n`);
    return { SANDBOX_PYTHON: python };
  } catch {
    const log = join(input.paths.logs, logFileName(SERVICE));
    noticeMissing({
      bus: input.bus,
      remedy: `Installing them failed: fix what ${log} says and start again`,
    });
    return {};
  }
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

/** Packages already on the host stay importable, so a code block that used one keeps working. */
async function install({
  paths,
  bus,
  tools,
  venv,
  python,
  requirements,
}: SandboxPythonInput & {
  tools: Tools;
  venv: string;
  python: string;
  requirements: string;
}): Promise<void> {
  const run = ({ bin, args }: { bin: string; args: string[] }) =>
    execAndPipe({
      bus,
      service: SERVICE,
      bin,
      args,
      logsDir: paths.logs,
      options: { timeout: INSTALL_TIMEOUT_MS },
    });
  mkdirSync(paths.root, { recursive: true });
  const list = join(paths.root, "sandbox-requirements.txt");
  writeFileSync(list, `${requirements}\n`);

  if (tools.kind === "python") {
    await run({ bin: tools.bin, args: ["-m", "venv", "--clear", "--system-site-packages", venv] });
    const pip = ["-m", "pip", "install", "--disable-pip-version-check", "--retries", "1"];
    await run({ bin: python, args: [...pip, "-r", list] });
    return;
  }

  const version = `>=3.${OLDEST_MINOR}`;
  await run({
    bin: tools.bin,
    args: ["venv", "--clear", "--system-site-packages", "--python", version, venv],
  });
  await run({ bin: tools.bin, args: ["pip", "install", "--python", python, "-r", list] });
}

type Tools = { kind: "python" | "uv"; bin: string };

/** Debian and Ubuntu split venv out of python3, and macOS ships an older one: uv needs neither. */
async function findTools(binDir: string): Promise<Tools | undefined> {
  const python = await findHostPython();
  if (python) return { kind: "python", bin: python };
  const uv = findUv(binDir);
  return uv ? { kind: "uv", bin: uv } : undefined;
}

async function findHostPython(): Promise<string | undefined> {
  for (const name of ["python3", "python3.14", "python3.13", "python3.12", "python3.11"]) {
    const bin = onPath(name);
    // Without the command line tools, macOS's own python3 opens an install dialog.
    if (!bin || (process.platform === "darwin" && bin === "/usr/bin/python3")) continue;
    if (await runs({ bin, code: CAN_CREATE_VENV })) return bin;
  }
  return undefined;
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

/** Runs as nlpgo starts it, so a library only the user's own site-packages holds does not count. */
async function runs({ bin, code }: { bin: string; code: string }): Promise<boolean> {
  try {
    await execa(bin, ["-s", "-c", code], { stdio: "ignore", timeout: PROBE_TIMEOUT_MS });
    return true;
  } catch {
    return false;
  }
}
