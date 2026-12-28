import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";

import { execa, execaSync } from "execa";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EventBus } from "../../src/services/event-bus.ts";
import { ensureSandboxPython } from "../../src/services/sandbox-python.ts";
import type { RuntimeEvent } from "../../src/shared/runtime-contract.ts";

// Stand-in python3 and uv scripts, alone on PATH, that write down each call and create the venv.

const repoRoot = join(__dirname, "..", "..", "..", "..");
const requirementsPath = "services/nlpgo/app/engine/blocks/codeblock/sandbox-requirements.txt";

let scratch: string;
let home: string;
let appRootDir: string;
let calls: string;

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "sandbox-python-"));
  home = join(scratch, "home");
  appRootDir = join(scratch, "app");
  calls = join(scratch, "calls");
  mkdirSync(join(scratch, "bin"));
  writeRequirements(readFileSync(join(repoRoot, requirementsPath), "utf8"));
  vi.stubEnv("PATH", join(scratch, "bin"));
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(scratch, { recursive: true, force: true });
});

function writeRequirements(content: string): void {
  mkdirSync(dirname(join(appRootDir, requirementsPath)), { recursive: true });
  writeFileSync(join(appRootDir, requirementsPath), content);
}

function script({ path, body }: { path: string; body: string }): void {
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
}

const packagesOf = (version: string) => join(scratch, `packages-${version}`);

const describedAs = (python: { version: string; canCreateVenv: boolean; packageDirs: string[] }) =>
  `case "$3" in *packageDirs*) echo '${JSON.stringify(python)}'; exit 0;; esac`;

/** Python of a prepared environment; `isBroken` when it cannot import the libraries. */
function venvPythonBody({
  version,
  pipExit,
  isBroken,
}: {
  version: string;
  pipExit: number;
  isBroken: boolean;
}): string {
  const packageDirs = [join(home, "sandbox-python", "site-packages")];
  return [
    describedAs({ version, canCreateVenv: true, packageDirs }),
    `[ "$2" = "-c" ] && exit ${isBroken ? 1 : 0}`,
    `echo "venv python ${version} $*" >> "${calls}"`,
    `exit ${pipExit}`,
  ].join("\n");
}

/** A Python of the host; `pipExit` is how its venv's `pip install` ends. */
function installPython({
  name = "python3",
  version = "3.12",
  canCreateVenv = true,
  pipExit = 0,
  isBroken = false,
}: {
  name?: string;
  version?: string;
  canCreateVenv?: boolean;
  pipExit?: number;
  isBroken?: boolean;
} = {}): void {
  const venvPython = join(scratch, `venv-${name}`);
  script({ path: venvPython, body: venvPythonBody({ version, pipExit, isBroken }) });
  script({
    path: join(scratch, "bin", name),
    body: [
      describedAs({ version, canCreateVenv, packageDirs: [packagesOf(version)] }),
      `echo "${name} $*" >> "${calls}"`,
      createVenvFrom(venvPython),
    ].join("\n"),
  });
}

function installUv(): void {
  const venvPython = join(scratch, "venv-uv");
  script({
    path: venvPython,
    body: venvPythonBody({ version: "3.14", pipExit: 0, isBroken: false }),
  });
  script({
    path: join(scratch, "bin", "uv"),
    body: [
      `echo "uv $*" >> "${calls}"`,
      '[ "$1" = "pip" ] && exit 0',
      createVenvFrom(venvPython),
    ].join("\n"),
  });
}

/** The environment is the last argument of both `python -m venv` and `uv venv`. */
const createVenvFrom = (venvPython: string) =>
  [
    'for venv in "$@"; do :; done',
    `/bin/mkdir -p "$venv/bin" "${join(home, "sandbox-python", "site-packages")}"`,
    `/bin/cp "${venvPython}" "$venv/bin/python"`,
  ].join("\n");

const recordedCalls = () =>
  existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : [];

async function ensure({
  env = {},
  shouldRetry,
}: { env?: Record<string, string>; shouldRetry?: boolean } = {}) {
  const notices: string[] = [];
  const steps: string[] = [];
  const bus = new EventBus();
  const emit = bus.emit.bind(bus);
  bus.emit = (event: RuntimeEvent) => {
    if (event.type === "log" && event.isNotice) notices.push(event.line);
    if (event.type === "starting" || event.type === "healthy") {
      steps.push(`${event.service} ${event.type}`);
    }
    emit(event);
  };
  const added = await ensureSandboxPython({
    paths: { root: home, bin: join(home, "bin"), logs: join(home, "logs") },
    bus,
    appRootDir,
    env,
    shouldRetry,
  });
  return { added, notices, steps };
}

const venvPython = (version: string) => join(home, "sandbox-python", version, "bin", "python");

describe("the Python nlpgo runs the format and context checks on", () => {
  describe("when the host has a Python that can create a virtual environment", () => {
    /** @scenario "The CLI prepares the Python the checks run on" */
    it("installs the image's pinned versions once and points nlpgo at that Python", async () => {
      installPython();

      const first = await ensure();

      expect(first).toEqual({
        added: { SANDBOX_PYTHON: venvPython("3.12") },
        notices: [],
        steps: ["prepare:nlpgo starting", "prepare:nlpgo healthy"],
      });
      expect(recordedCalls()).toHaveLength(2);
      // Without -s, pip counts the user's own packages as installed, and nlpgo hides those.
      expect(recordedCalls()[1]).toContain("-s -m pip install");
      const installed = readFileSync(join(home, "sandbox-requirements.txt"), "utf8");
      for (const library of ["sqlglot[rs]", "markdown", "jsonschema", "rapidfuzz"]) {
        expect(installed).toContain(`${library}==`);
      }
      // The image's build copies these two into /tmp; no other machine has them.
      expect(installed).not.toContain("/tmp/");

      expect(await ensure()).toEqual({
        added: { SANDBOX_PYTHON: venvPython("3.12") },
        notices: [],
        steps: [],
      });
      expect(recordedCalls()).toHaveLength(2);

      writeRequirements("sqlglot[rs]==99.0.0\n");
      await ensure();
      expect(recordedCalls()).toHaveLength(4);
    });
  });

  describe("when the host has uv and no usable Python", () => {
    /** @scenario "The CLI prepares the Python the checks run on" */
    it("lets uv bring one that every library installs on", async () => {
      installUv();

      const { added, notices } = await ensure();

      expect(added).toEqual({ SANDBOX_PYTHON: venvPython("default") });
      expect(notices).toEqual([]);
      expect(recordedCalls()[0]).toContain("--python >=3.11,<3.15");
      expect(recordedCalls()[1]).toContain(`uv pip install --python ${venvPython("default")}`);
    });

    /** @scenario "The CLI prepares the Python the checks run on" */
    it("gives uv the host's python3 when only its venv module is missing", async () => {
      installPython({ canCreateVenv: false });
      installUv();

      expect((await ensure()).added).toEqual({ SANDBOX_PYTHON: venvPython("3.12") });
      expect(recordedCalls()[0]).toContain(`--python ${join(scratch, "bin", "python3")}`);
    });
  });

  describe("when the first Python does not work", () => {
    /** @scenario "An install that fails goes on with the next Python" */
    it.each([
      { why: "is too new", python3: { version: "3.15" } },
      { why: "is too old", python3: { version: "3.10" } },
      { why: "cannot install the libraries", python3: { version: "3.13", pipExit: 1 } },
      { why: "cannot import them afterwards", python3: { version: "3.13", isBroken: true } },
    ])("uses the machine's next one when python3 $why", async ({ python3 }) => {
      installPython(python3);
      installPython({ name: "python3.11", version: "3.11" });
      installUv();

      const { added, notices } = await ensure();

      expect(added).toEqual({ SANDBOX_PYTHON: venvPython(python3.version) });
      expect(notices).toEqual([]);
      expect(recordedCalls().at(-1)).toContain("venv python 3.11");
      expect(recordedCalls().join()).not.toContain("uv ");
    });

    /** @scenario "An install that fails goes on with the next Python" */
    it("ends with uv", async () => {
      installPython({ pipExit: 1 });
      installUv();

      expect((await ensure()).notices).toEqual([]);
      expect(recordedCalls().at(-1)).toContain("uv pip install");
    });
  });

  describe("when the python3 on the PATH has packages of its own", () => {
    const hostPackages = () =>
      join(home, "sandbox-python", "site-packages", "langwatch-host-packages.pth");

    /** @scenario "A code block still imports the packages of the Python on the PATH" */
    it("adds them to a prepared Python of the same version only", async () => {
      installPython();
      await ensure();
      expect(readFileSync(hostPackages(), "utf8")).toContain(packagesOf("3.12"));

      installPython({ version: "3.10" });
      installPython({ name: "python3.12", version: "3.12" });
      await ensure();
      expect(existsSync(hostPackages())).toBe(false);
    });
  });

  describe("when none can be prepared", () => {
    /** @scenario "Without a usable Python the CLI says which checks need it" */
    it("says in one line which checks need it, and changes nothing for nlpgo", async () => {
      installPython({ version: "3.15" });

      const { added, notices } = await ensure();

      expect(added).toEqual({});
      expect(notices).toHaveLength(1);
      expect(notices[0]).toContain("SQL, markdown and JSON schema format checks");
      expect(notices[0]).toContain("Install Python 3.11 to 3.14");
    });

    /** @scenario "Without a usable Python the CLI says which checks need it" */
    it.each([{ pipExit: 1 }, { isBroken: true }])("names the log with %o", async (python) => {
      installPython(python);

      const { added, notices, steps } = await ensure();

      expect(added).toEqual({});
      expect(notices).toHaveLength(1);
      expect(notices[0]).toContain(join(home, "logs", "prepare-nlpgo.log"));
      expect(steps).toEqual(["prepare:nlpgo starting"]);
    });

    /** @scenario "A failed install does not hold up the next starts" */
    it("installs again after a day, or when the person asks for it", async () => {
      installPython({ pipExit: 1 });
      const first = await ensure();
      const tried = recordedCalls().length;

      expect((await ensure()).notices).toEqual(first.notices);
      expect(recordedCalls()).toHaveLength(tried);

      await ensure({ shouldRetry: true });
      expect(recordedCalls()).toHaveLength(tried * 2);

      installPython();
      utimesSync(join(home, "sandbox-python", "3.12.failed"), 0, 0);
      expect((await ensure()).added).toEqual({ SANDBOX_PYTHON: venvPython("3.12") });
    });
  });

  describe("when the guide says how to prepare one by hand", () => {
    it("names the versions the image pins", () => {
      const guide = readFileSync(join(repoRoot, "docs/self-hosting/upgrade.mdx"), "utf8");
      const pinned = readFileSync(join(repoRoot, requirementsPath), "utf8").match(/^\S+==\S+$/gm);

      expect(pinned).toHaveLength(4);
      for (const version of pinned ?? []) expect(guide).toContain(version);
    });
  });

  describe("when the person names a Python", () => {
    /** @scenario "A Python the person named is used as it is" */
    it.each(["SANDBOX_PYTHON", "NLPGO_ENGINE_SANDBOX_PYTHON"])(
      "installs none with %s set",
      async (key) => {
        installPython();

        expect(await ensure({ env: { [key]: "/opt/python/bin/python3" } })).toEqual({
          added: {},
          notices: [],
          steps: [],
        });
        expect(recordedCalls()).toEqual([]);
      },
    );
  });
});

// The same step on the machine's real Python, with four small packages in place of the libraries.

const hostPath = process.env.PATH ?? "";
const CAN_PREPARE =
  "import sys, venv, ensurepip; sys.exit(not (3, 11) <= sys.version_info < (3, 15))";
const canPrepare =
  execaSync("python3", ["-c", CAN_PREPARE], { reject: false, stdio: "ignore" }).exitCode === 0;

/** Writes one wheel per library, so pip needs no network. */
const WRITE_WHEELS = `import sys, zipfile
for name in ("sqlglot", "markdown", "jsonschema", "rapidfuzz"):
    info = f"{name}-1.0.dist-info"
    with zipfile.ZipFile(f"{sys.argv[1]}/{name}-1.0-py3-none-any.whl", "w") as wheel:
        wheel.writestr(f"{name}.py", "origin = 'pinned'")
        wheel.writestr(f"{info}/METADATA", f"Metadata-Version: 2.1\\nName: {name}\\nVersion: 1.0\\n")
        wheel.writestr(f"{info}/WHEEL", "Wheel-Version: 1.0\\nRoot-Is-Purelib: true\\nTag: py3-none-any\\n")
        wheel.writestr(f"{info}/RECORD", "")`;

describe.runIf(canPrepare)("a code block on the prepared Python", () => {
  /** @scenario "A code block still imports the packages of the Python on the PATH" */
  it("imports a package of the active environment, and the pinned libraries first", async () => {
    vi.stubEnv("PATH", hostPath);
    const active = join(scratch, "active");
    await execa("python3", ["-m", "venv", "--without-pip", active]);
    const find = "import site; print(site.getsitepackages()[0])";
    const { stdout: packages } = await execa(join(active, "bin", "python3"), ["-c", find]);
    writeFileSync(join(packages, "own_package.py"), "origin = 'active'");
    writeFileSync(join(packages, "sqlglot.py"), "origin = 'active'");
    await execa("python3", ["-c", WRITE_WHEELS, scratch]);
    writeRequirements(
      `--no-index\n--find-links ${scratch}\nsqlglot\nmarkdown\njsonschema\nrapidfuzz\n`,
    );
    vi.stubEnv("PATH", [join(active, "bin"), hostPath].join(delimiter));

    const { added, notices } = await ensure();

    expect(notices).toEqual([]);
    const code = "import own_package, sqlglot; print(own_package.origin, sqlglot.origin)";
    const { stdout } = await execa(added.SANDBOX_PYTHON ?? "", ["-s", "-c", code]);
    expect(stdout).toBe("active pinned");
  }, 60_000);
});
