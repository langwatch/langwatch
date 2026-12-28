import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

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

/** A host python3; `pipExit` is how its venv's `pip install` ends. */
function installPython({ pipExit = 0 }: { pipExit?: number } = {}): void {
  script({
    path: join(scratch, "bin", "python3"),
    body: [
      '[ "$1" = "-s" ] && exit 0',
      `echo "python3 $*" >> "${calls}"`,
      `[ "$2" = "pip" ] && exit ${pipExit}`,
      'for venv in "$@"; do :; done',
      '/bin/mkdir -p "$venv/bin" && /bin/cp "$0" "$venv/bin/python"',
    ].join("\n"),
  });
}

function installUv(): void {
  script({
    path: join(scratch, "bin", "uv"),
    body: [
      `echo "uv $*" >> "${calls}"`,
      '[ "$1" = "pip" ] && exit 0',
      'for venv in "$@"; do :; done',
      '/bin/mkdir -p "$venv/bin" && echo "#!/bin/sh" > "$venv/bin/python"',
      '/bin/chmod +x "$venv/bin/python"',
    ].join("\n"),
  });
}

const recordedCalls = () =>
  existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : [];

async function ensure(env: Record<string, string> = {}) {
  const notices: string[] = [];
  const bus = new EventBus();
  const emit = bus.emit.bind(bus);
  bus.emit = (event: RuntimeEvent) => {
    if (event.type === "log" && event.isNotice) notices.push(event.line);
    emit(event);
  };
  const added = await ensureSandboxPython({
    paths: { root: home, bin: join(home, "bin"), logs: join(home, "logs") },
    bus,
    appRootDir,
    env,
  });
  return { added, notices };
}

describe("the Python nlpgo runs the format and context checks on", () => {
  const venvPython = () => join(home, "sandbox-python", "bin", "python");

  describe("when the host has a Python that can create a virtual environment", () => {
    /** @scenario "The CLI prepares the Python the checks run on" */
    it("installs the image's pinned versions once and points nlpgo at that Python", async () => {
      installPython();

      const first = await ensure();

      expect(first).toEqual({ added: { SANDBOX_PYTHON: venvPython() }, notices: [] });
      expect(recordedCalls()).toHaveLength(2);
      const installed = readFileSync(join(home, "sandbox-requirements.txt"), "utf8");
      for (const library of ["sqlglot[rs]", "markdown", "jsonschema", "rapidfuzz"]) {
        expect(installed).toContain(`${library}==`);
      }
      // The image's build copies these two into /tmp; no other machine has them.
      expect(installed).not.toContain("/tmp/");

      expect((await ensure()).added).toEqual({ SANDBOX_PYTHON: venvPython() });
      expect(recordedCalls()).toHaveLength(2);

      writeRequirements("sqlglot[rs]==99.0.0\n");
      await ensure();
      expect(recordedCalls()).toHaveLength(4);
    });
  });

  describe("when the host has uv and no usable Python", () => {
    /** @scenario "The CLI prepares the Python the checks run on" */
    it("lets uv bring the Python", async () => {
      installUv();

      const { added, notices } = await ensure();

      expect(added).toEqual({ SANDBOX_PYTHON: venvPython() });
      expect(notices).toEqual([]);
      expect(recordedCalls()[0]).toContain("--python >=3.11");
      expect(recordedCalls()[1]).toContain(`uv pip install --python ${venvPython()}`);
    });
  });

  describe("when none can be prepared", () => {
    /** @scenario "Without a usable Python the CLI says which checks need it" */
    it("says in one line which checks need it, and changes nothing for nlpgo", async () => {
      const { added, notices } = await ensure();

      expect(added).toEqual({});
      expect(notices).toHaveLength(1);
      expect(notices[0]).toContain("SQL, markdown and JSON schema format checks");
      expect(notices[0]).toContain("Install Python 3.11 or newer");
    });

    /** @scenario "Without a usable Python the CLI says which checks need it" */
    it("names the log when the install fails, and tries again at the next start", async () => {
      installPython({ pipExit: 1 });

      const { added, notices } = await ensure();

      expect(added).toEqual({});
      expect(notices).toHaveLength(1);
      expect(notices[0]).toContain(join(home, "logs", "prepare-nlpgo.log"));

      installPython();
      expect((await ensure()).added).toEqual({ SANDBOX_PYTHON: venvPython() });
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

        expect(await ensure({ [key]: "/opt/python/bin/python3" })).toEqual({
          added: {},
          notices: [],
        });
        expect(recordedCalls()).toEqual([]);
      },
    );
  });
});
