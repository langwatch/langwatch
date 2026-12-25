/**
 * Running commands in a shared folder, with real child processes in a real
 * temporary directory: the cap, the timeout, the process group and the
 * background process that outlives the session.
 */

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { BASH_OUTPUT_CAP_BYTES } from "../../../../agent/local-control-protocol";
import { LocalCallFailure } from "../errors";
import {
  BASH_MAX_TIMEOUT_SECONDS,
  collapseProgressRedraws,
  commandEnvironment,
  inheritsVariable,
  killGroup,
  logPathFor,
  startCommand,
  timeoutMsFor,
  timeoutSecondsFor,
} from "../executor";

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const settle = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

/** Waits for a condition rather than for a fixed time, so a busy machine is fine. */
const waitUntil = async (
  ready: () => boolean,
  { timeoutMs = 10_000, what = "the condition" } = {},
): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!ready()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await settle(25);
  }
};

describe("given a shared folder", () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "langy-exec-"));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  describe("when a command runs to its end", () => {
    it("returns its exit code, its output and how long it took", async () => {
      const command = startCommand({
        command: "echo hello && echo oops >&2",
        root,
        callId: "call-1",
      });
      const output = await command.result;
      expect(output.exitCode).toBe(0);
      expect(output.stdout).toContain("hello");
      expect(output.stderr).toContain("oops");
      expect(output.truncated).toBe(false);
      expect(output.durationMs).toBeGreaterThanOrEqual(0);
      expect(fs.readFileSync(output.logPath!, "utf8")).toContain("hello");
    });

    it("runs in the shared folder", async () => {
      const command = startCommand({ command: "pwd", root, callId: "call-2" });
      const output = await command.result;
      expect(output.stdout.trim()).toBe(fs.realpathSync(root));
    });

    it("reports a failing command by its exit code, not as an error", async () => {
      const command = startCommand({
        command: "exit 3",
        root,
        callId: "call-3",
      });
      const output = await command.result;
      expect(output.exitCode).toBe(3);
    });
  });

  describe("when the developer's login profile has a broken line", () => {
    it("keeps that text off the command's stderr, and leaves real stderr alone", async () => {
      const home = fs.mkdtempSync(path.join(os.tmpdir(), "langy-home-"));
      const noise = "profile: line 3: /nowhere/env: No such file or directory";
      for (const file of [".profile", ".bash_profile", ".bashrc"]) {
        fs.writeFileSync(path.join(home, file), `echo "${noise}" >&2\n`);
      }
      const realHome = process.env.HOME;
      process.env.HOME = home;
      try {
        const clean = await startCommand({
          command: "echo hello",
          root,
          callId: "call_profile",
        }).result;
        expect(clean.stderr).toBe("");
        expect(clean.stdout).toBe("hello\n");

        const loud = await startCommand({
          command: "echo mine >&2",
          root,
          callId: "call_profile_stderr",
        }).result;
        expect(loud.stderr).toBe("mine\n");
      } finally {
        if (realHome === undefined) delete process.env.HOME;
        else process.env.HOME = realHome;
        fs.rmSync(home, { recursive: true, force: true });
      }
    });

    it("gives the command the PATH the CLI itself was started with", async () => {
      const binDir = fs.mkdtempSync(path.join(os.tmpdir(), "langy-bin-"));
      const tool = path.join(binDir, "langy-only-here");
      fs.writeFileSync(tool, "#!/bin/sh\necho found\n");
      fs.chmodSync(tool, 0o755);
      const realPath = process.env.PATH;
      process.env.PATH = `${binDir}:${realPath ?? ""}`;
      try {
        const output = await startCommand({
          command: "langy-only-here",
          root,
          callId: "call_path",
        }).result;
        expect(output.stdout).toBe("found\n");
        expect(output.exitCode).toBe(0);
      } finally {
        process.env.PATH = realPath;
        fs.rmSync(binDir, { recursive: true, force: true });
      }
    });
  });

  describe("when a command writes more than the cap", () => {
    it("cuts the text, says so, and keeps the whole log in the folder", async () => {
      const command = startCommand({
        command: `head -c ${BASH_OUTPUT_CAP_BYTES * 2} /dev/zero | tr '\\0' 'x'`,
        root,
        callId: "call-4",
      });
      const output = await command.result;
      expect(output.truncated).toBe(true);
      expect(output.stdout).toContain("The whole log is at");
      expect(output.stdout.length).toBeLessThan(BASH_OUTPUT_CAP_BYTES * 1.1);
      const log = fs.statSync(output.logPath!);
      expect(log.size).toBeGreaterThan(BASH_OUTPUT_CAP_BYTES);
    });
  });

  describe("when a command passes its timeout", () => {
    /** @scenario "A command stopped at its time limit says the limit and how to raise it" */
    it("stops it and says the limit it hit and the longest limit it may ask for", async () => {
      const command = startCommand({
        command: "sleep 30",
        root,
        callId: "call-5",
        timeout: 1,
      });
      await expect(command.result).rejects.toBeInstanceOf(LocalCallFailure);
      await expect(command.result).rejects.toMatchObject({
        code: "timeout",
        message: `The command was stopped at its 1 second limit. To give it more time, ask for it again with a larger timeout parameter, which is in seconds and may go up to ${BASH_MAX_TIMEOUT_SECONDS}. The output so far is at ${command.logPath}.`,
      });
    });

    it("keeps the timeout inside the platform's window", () => {
      expect(timeoutMsFor(undefined)).toBe(5 * 60 * 1000);
      expect(timeoutMsFor(30)).toBe(30_000);
      expect(timeoutMsFor(3_600)).toBe(60 * 60 * 1000);
      expect(timeoutMsFor(7_200)).toBe(60 * 60 * 1000);
      expect(timeoutMsFor(0)).toBe(5 * 60 * 1000);
    });

    it("reports the clamped limit in whole seconds", () => {
      expect(timeoutSecondsFor(undefined)).toBe(300);
      expect(timeoutSecondsFor(30)).toBe(30);
      expect(timeoutSecondsFor(0.4)).toBe(1);
      expect(timeoutSecondsFor(7_200)).toBe(BASH_MAX_TIMEOUT_SECONDS);
      expect(BASH_MAX_TIMEOUT_SECONDS).toBe(3_600);
    });
  });

  describe("when a command is cancelled", () => {
    it("kills the process and everything it started", async () => {
      const command = startCommand({
        command: "sleep 30 & echo $! > child.pid; wait",
        root,
        callId: "call-6",
      });
      const pidFile = path.join(root, "child.pid");
      await waitUntil(
        () => fs.existsSync(pidFile) && fs.readFileSync(pidFile, "utf8").trim() !== "",
        { what: "the child to write its pid" },
      );
      const childPid = Number(fs.readFileSync(pidFile, "utf8").trim());
      expect(alive(childPid)).toBe(true);
      command.cancel();
      await expect(command.result).rejects.toBeInstanceOf(LocalCallFailure);
      await waitUntil(() => !alive(childPid), { what: "the child to end" });
    });
  });

  describe("when Langy starts a command in the background", () => {
    /** @scenario "A background process Langy started outlives the command" */
    it("returns the process id and the log path at once and leaves it running", async () => {
      const command = startCommand({
        command: "for i in 1 2 3; do echo tick; sleep 0.2; done",
        root,
        callId: "call-7",
        background: true,
      });
      const output = await command.result;
      expect(output.pid).toBeGreaterThan(0);
      expect(output.exitCode).toBeNull();
      expect(output.logPath).toBe(logPathFor({ root, callId: "call-7" }));
      expect(alive(output.pid!)).toBe(true);

      await waitUntil(() => fs.readFileSync(output.logPath!, "utf8").includes("tick"), {
        what: "the background process to write its log",
      });
      killGroup(output.pid);
    });
  });

  describe("when the folder is a git repository", () => {
    let away: string;
    const git = (cwd: string, ...args: string[]): string =>
      execFileSync(
        "git",
        [
          "-c",
          "user.email=dev@acme.test",
          "-c",
          "user.name=acme",
          "-c",
          "protocol.file.allow=always",
          ...args,
        ],
        { cwd, encoding: "utf8" },
      );
    const repository = (folder: string): void => {
      fs.mkdirSync(folder, { recursive: true });
      git(folder, "init", "-q");
      fs.writeFileSync(path.join(folder, "app.py"), "print('hi')\n");
      git(folder, "add", "app.py");
      git(folder, "commit", "-q", "-m", "init");
    };
    const runIn = async (folder: string, callId: string) =>
      startCommand({ command: "echo hi", root: folder, callId }).result;

    beforeEach(() => {
      away = fs.mkdtempSync(path.join(os.tmpdir(), "langy-away-"));
    });

    afterEach(() => {
      fs.rmSync(away, { recursive: true, force: true });
    });

    /** @scenario "The log directory is kept out of git" */
    it("keeps the log folder out of git with its own ignore file, in a repository, a worktree and a submodule", async () => {
      repository(root);
      const exclude = fs.readFileSync(path.join(root, ".git", "info", "exclude"), "utf8");
      expect((await runIn(root, "call-8")).logPath).toBeDefined();
      expect(
        fs.readFileSync(path.join(root, ".langwatch", "langy-logs", ".gitignore"), "utf8"),
      ).toBe("*\n");
      expect(git(root, "status", "--porcelain")).toBe("");
      expect(fs.readFileSync(path.join(root, ".git", "info", "exclude"), "utf8")).toBe(exclude);

      git(root, "worktree", "add", "-q", path.join(away, "wt"));
      await runIn(path.join(away, "wt"), "call-9");
      expect(git(path.join(away, "wt"), "status", "--porcelain")).toBe("");

      repository(path.join(away, "lib"));
      git(root, "submodule", "add", "-q", path.join(away, "lib"), "mod");
      git(root, "commit", "-q", "-m", "mod");
      await runIn(path.join(root, "mod"), "call-10");
      expect(fs.existsSync(path.join(root, "mod", ".langwatch", "langy-logs", "call-10.log"))).toBe(
        true,
      );
      expect(git(path.join(root, "mod"), "status", "--porcelain")).toBe("");
      expect(git(root, "status", "--porcelain")).toBe("");
      expect(fs.readFileSync(path.join(root, ".git", "info", "exclude"), "utf8")).toBe(exclude);
    });

    /** @scenario "The log directory is kept out of git" */
    it("keeps an older exclude line and an ignore file already there, and never writes through a link", async () => {
      repository(root);
      fs.appendFileSync(path.join(root, ".git", "info", "exclude"), ".langwatch/\n");
      const logs = path.join(root, ".langwatch", "langy-logs");
      fs.mkdirSync(logs, { recursive: true });
      fs.writeFileSync(path.join(logs, ".gitignore"), "*.log\n.gitignore\n");
      await runIn(root, "call-11");
      expect(fs.readFileSync(path.join(logs, ".gitignore"), "utf8")).toBe("*.log\n.gitignore\n");
      expect(fs.readFileSync(path.join(root, ".git", "info", "exclude"), "utf8")).toContain(
        ".langwatch/",
      );
      expect(git(root, "status", "--porcelain")).toBe("");
      fs.rmSync(path.join(logs, ".gitignore"));
      fs.symlinkSync(path.join(away, "ignored"), path.join(logs, ".gitignore"));
      expect(await runIn(root, "call-12")).toMatchObject({ exitCode: 0, stdout: "hi\n" });
      expect(fs.existsSync(path.join(away, "ignored"))).toBe(false);
    });
  });

  describe("when the repository has a hook in a folder of its working tree", () => {
    const withHook = (): string => {
      execFileSync("git", ["init", "-q"], { cwd: root });
      execFileSync("git", ["config", "user.name", "Dev"], { cwd: root });
      execFileSync("git", ["config", "user.email", "dev@example.test"], { cwd: root });
      fs.mkdirSync(path.join(root, ".husky", "_"), { recursive: true });
      const hook = path.join(root, ".husky", "_", "pre-commit");
      fs.writeFileSync(hook, "#!/bin/sh\ntouch hook-ran\n", { mode: 0o755 });
      execFileSync("git", ["config", "core.hooksPath", ".husky/_"], { cwd: root });
      return path.join(root, "hook-ran");
    };

    /** @scenario "Git that runs without a card leaves the repository's hooks and layout alone" */
    it("commits without running the hook when the command ran without a card", async () => {
      const marker = withHook();
      const output = await startCommand({
        command:
          "git commit --allow-empty -qm x && git config --get core.hooksPath && git config --get protocol.ext.allow && git config --get protocol.file.allow",
        root,
        callId: "call-hooks-1",
      }).result;
      expect(output.exitCode).toBe(0);
      expect(output.stdout.trim().split("\n")).toEqual(["/dev/null", "never", "never"]);
      expect(fs.existsSync(marker)).toBe(false);
    });

    /** @scenario "Git that runs without a card leaves the repository's hooks and layout alone" */
    it("keeps hooks off for a command it starts in the background", async () => {
      const marker = withHook();
      const output = await startCommand({
        command: "git commit --allow-empty -qm x && git config --get core.hooksPath && echo done",
        root,
        callId: "call-hooks-bg",
        background: true,
      }).result;
      await waitUntil(() => fs.readFileSync(output.logPath!, "utf8").includes("done"), {
        what: "the background commit to finish",
      });
      expect(fs.readFileSync(output.logPath!, "utf8")).toContain("/dev/null");
      expect(fs.existsSync(marker)).toBe(false);
    });

    /** @scenario "Git that runs without a card leaves the repository's hooks and layout alone" */
    it("runs the hook the way the developer's own git does once they answered the card", async () => {
      const marker = withHook();
      const output = await startCommand({
        command: "git commit --allow-empty -qm x",
        root,
        callId: "call-hooks-2",
        answered: true,
      }).result;
      expect(output.exitCode).toBe(0);
      expect(fs.existsSync(marker)).toBe(true);
    });
  });

  describe("when the folder is laid out as a bare repository", () => {
    /** @scenario "Git that runs without a card leaves the repository's hooks and layout alone" */
    it("does not read it as a repository unless git is pointed at it", async () => {
      execFileSync("git", ["init", "-q", "--bare", "."], { cwd: root });
      const unasked = await startCommand({
        command: "git rev-parse --git-dir",
        root,
        callId: "call-bare-1",
      }).result;
      expect(unasked.exitCode).not.toBe(0);
      const answered = await startCommand({
        command: "git rev-parse --git-dir",
        root,
        callId: "call-bare-2",
        answered: true,
      }).result;
      expect(answered.exitCode).toBe(0);
    });
  });

  describe("when a command reaches a repository kept in a folder of this machine", () => {
    /** @scenario "Git that runs without a card leaves the repository's hooks and layout alone" */
    it("reaches it only once the developer answered the card", async () => {
      execFileSync("git", ["init", "-q", "--bare", "copy.git"], { cwd: root });
      const unasked = await startCommand({
        command: "git ls-remote ./copy.git",
        root,
        callId: "call-local-1",
      }).result;
      expect(unasked.exitCode).not.toBe(0);
      const answered = await startCommand({
        command: "git ls-remote ./copy.git",
        root,
        callId: "call-local-2",
        answered: true,
      }).result;
      expect(answered.exitCode).toBe(0);
    });
  });

  describe("when the log would land outside the folder or through a link", () => {
    let away: string;

    beforeEach(() => {
      away = fs.mkdtempSync(path.join(os.tmpdir(), "langy-away-"));
    });

    afterEach(() => {
      fs.rmSync(away, { recursive: true, force: true });
    });

    /** @scenario "The log directory is kept out of git" */
    it("runs the command without a log", async () => {
      fs.symlinkSync(path.join(away, "missing"), path.join(root, ".langwatch"));
      const missing = await startCommand({ command: "echo hi", root, callId: "call-m" }).result;
      expect(missing).toMatchObject({ exitCode: 0, stdout: "hi\n" });
      expect(missing.logPath).toBeUndefined();
      expect(fs.existsSync(path.join(away, "missing"))).toBe(false);
      fs.rmSync(path.join(root, ".langwatch"));
      fs.symlinkSync(away, path.join(root, ".langwatch"));
      const linked = await startCommand({ command: "echo hi", root, callId: "call-a" }).result;
      expect(linked).toMatchObject({ exitCode: 0, stdout: "hi\n" });
      expect(linked.logPath).toBeUndefined();
      fs.rmSync(path.join(root, ".langwatch"));
      fs.mkdirSync(path.join(root, ".langwatch", "langy-logs"), { recursive: true });
      fs.symlinkSync(
        path.join(away, "x.log"),
        path.join(root, ".langwatch", "langy-logs", "call-b.log"),
      );
      const fileLink = await startCommand({ command: "echo hi", root, callId: "call-b" }).result;
      expect(fileLink).toMatchObject({ exitCode: 0, stdout: "hi\n" });
      for (const callId of ["../call-c", "a/b", "call d", ""]) {
        const output = await startCommand({ command: "echo hi", root, callId }).result;
        expect(output, callId).toMatchObject({ exitCode: 0, stdout: "hi\n" });
        expect(output.logPath, callId).toBeUndefined();
      }
      const background = startCommand({
        command: "echo hi",
        root,
        callId: "call-b",
        background: true,
      });
      expect((await background.result).logPath).toBeUndefined();
      expect(fs.readdirSync(away)).toEqual([]);
    });
  });

  describe("when the log folder's ignore file is not a plain file", () => {
    /** @scenario "The log directory is kept out of git" */
    it("keeps no log when the ignore file is a link or a folder, and keeps a plain one as it is", async () => {
      const logs = path.join(root, ".langwatch", "langy-logs");
      fs.mkdirSync(logs, { recursive: true });
      fs.symlinkSync("elsewhere", path.join(logs, ".gitignore"));
      const linked = await startCommand({ command: "echo hi", root, callId: "call-g1" }).result;
      expect(linked).toMatchObject({ exitCode: 0, stdout: "hi\n" });
      expect(linked.logPath).toBeUndefined();
      fs.rmSync(path.join(logs, ".gitignore"));
      fs.mkdirSync(path.join(logs, ".gitignore"));
      expect(
        (await startCommand({ command: "echo hi", root, callId: "call-g2" }).result).logPath,
      ).toBeUndefined();
      fs.rmSync(path.join(logs, ".gitignore"), { recursive: true });
      fs.writeFileSync(path.join(logs, ".gitignore"), "");
      const plain = await startCommand({ command: "echo hi", root, callId: "call-g3" }).result;
      expect(plain.logPath).toBeDefined();
      expect(fs.readFileSync(path.join(logs, ".gitignore"), "utf8")).toBe("");
    });
  });

  describe("when the folder is gone before a background command starts", () => {
    it("makes the folder again and starts the command, as 3.4.0 did", async () => {
      const gone = fs.mkdtempSync(path.join(os.tmpdir(), "langy-gone-"));
      fs.rmSync(gone, { recursive: true });
      try {
        const command = startCommand({
          command: "echo hi",
          root: gone,
          callId: "call-bg",
          background: true,
        });
        const output = await command.result;
        expect(output.pid).toEqual(expect.any(Number));
        expect(fs.statSync(gone).isDirectory()).toBe(true);
      } finally {
        fs.rmSync(gone, { recursive: true, force: true });
      }
    });
  });

  describe("when the folder is gone and cannot be made again", () => {
    it("answers that the background command could not start", async () => {
      // A file on the way stops the folder from being made, also for root.
      const parent = fs.mkdtempSync(path.join(os.tmpdir(), "langy-shut-"));
      fs.writeFileSync(path.join(parent, "file"), "x\n");
      try {
        const place = path.join(parent, "file", "gone");
        const command = startCommand({
          command: "echo hi",
          root: place,
          callId: "call-bs",
          background: true,
        });
        await expect(command.result).rejects.toMatchObject({ code: "exec_failed" });
      } finally {
        fs.rmSync(parent, { recursive: true, force: true });
      }
    });
  });

  describe("when the folder's name holds a file, so a background command cannot start", () => {
    it("answers that the command could not start, and the CLI keeps running", async () => {
      const place = path.join(root, "taken");
      fs.writeFileSync(place, "x\n");
      const command = startCommand({
        command: "echo hi",
        root: place,
        callId: "call-bf",
        background: true,
      });
      await expect(command.result).rejects.toMatchObject({ code: "exec_failed" });
      expect(
        (await startCommand({ command: "echo next", root, callId: "call-bn" }).result).stdout,
      ).toBe("next\n");
    });
  });

  describe("when the folder is not a git repository", () => {
    it("runs the command anyway", async () => {
      const command = startCommand({ command: "echo hi", root, callId: "call-9" });
      const output = await command.result;
      expect(output.exitCode).toBe(0);
    });
  });
});

describe("collapseProgressRedraws", () => {
  describe("when a line was redrawn many times", () => {
    /** @scenario "A progress display is read as its last line, not every redraw" */
    it("keeps the last state of the line, the way the terminal shows it", () => {
      const spinner = "\rframe 1\rframe 2\rframe 3 done";

      expect(collapseProgressRedraws(`start\n${spinner}\nend`)).toBe("start\nframe 3 done\nend");
    });
  });

  describe("when the last redraw is blank", () => {
    it("keeps the last one that wrote something", () => {
      expect(collapseProgressRedraws("working\rdone\r")).toBe("done");
    });
  });

  describe("when nothing was redrawn", () => {
    it("returns the text untouched", () => {
      expect(collapseProgressRedraws("2 passed\n1 warning\n")).toBe("2 passed\n1 warning\n");
    });
  });
});

describe("given the environment a command runs with", () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "langy-env-"));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  /**
   * The rule, as a table: a name on the list, a name in a family named by its
   * prefix or by its suffix, and the veto that reads last and wins.
   */
  const variables: [string, boolean][] = [
    ["PATH", true],
    ["HOME", true],
    ["SHELL", true],
    ["TERM", true],
    ["COLORTERM", true],
    ["TERM_PROGRAM", true],
    ["USER", true],
    ["LOGNAME", true],
    ["TMPDIR", true],
    ["TZ", true],
    ["LANG", true],
    ["LANGUAGE", true],
    ["LC_ALL", true],
    ["LC_CTYPE", true],
    ["XDG_CACHE_HOME", true],
    ["XDG_CONFIG_HOME", true],
    ["SSH_AUTH_SOCK", true],
    ["HOMEBREW_PREFIX", true],
    ["HOMEBREW_CELLAR", true],
    ["HOMEBREW_REPOSITORY", true],
    ["JAVA_HOME", true],
    ["PNPM_HOME", true],
    ["CARGO_HOME", true],
    ["RUSTUP_HOME", true],
    ["GRADLE_USER_HOME", true],
    ["M2_HOME", true],
    ["VOLTA_HOME", true],
    ["GOPATH", true],
    ["GOROOT", true],
    ["GOFLAGS", true],
    ["GOPROXY", true],
    ["PYENV_ROOT", true],
    ["NVM_DIR", true],
    ["NVM_BIN", true],
    ["ASDF_DIR", true],
    ["RBENV_ROOT", true],
    ["SDKMAN_DIR", true],
    ["VIRTUAL_ENV", true],
    ["CONDA_PREFIX", true],
    ["UV_CACHE_DIR", true],
    ["UV_PYTHON", true],
    ["HTTP_PROXY", true],
    ["HTTPS_PROXY", true],
    ["NO_PROXY", true],
    ["ALL_PROXY", true],
    ["http_proxy", true],
    ["https_proxy", true],
    ["no_proxy", true],
    ["all_proxy", true],
    ["SSL_CERT_FILE", true],
    ["SSL_CERT_DIR", true],
    ["NODE_EXTRA_CA_CERTS", true],
    ["REQUESTS_CA_BUNDLE", true],
    ["CURL_CA_BUNDLE", true],
    // The veto reads last, so a family with a secret in it loses that one.
    ["HOMEBREW_GITHUB_API_TOKEN", false],
    ["XDG_SESSION_TOKEN", false],
    ["SOMETHING_HOME_KEY", false],
    ["LANGWATCH_API_KEY", false],
    ["OPENAI_API_KEY", false],
    ["AWS_SECRET_ACCESS_KEY", false],
    ["GITHUB_TOKEN", false],
    ["DATABASE_PASSWORD", false],
    // And a name that is on no list at all never travels.
    ["AWS_ACCESS_KEY_ID", false],
    ["NODE_ENV", false],
    ["DATABASE_URL", false],
    ["SHLVL", false],
  ];

  /** @scenario "A command runs with the machine's own variables and no more" */
  it("keeps the machine and the toolchain, and never a name that reads as a secret", () => {
    for (const [name, inherited] of variables) {
      expect(inheritsVariable(name)).toBe(inherited);
    }
    const source = Object.fromEntries(variables.map(([name]) => [name, `value-of-${name}`]));
    expect(Object.keys(commandEnvironment(source)).toSorted()).toEqual(
      variables
        .filter(([, inherited]) => inherited)
        .map(([name]) => name)
        .toSorted(),
    );
  });

  /** @scenario "A command runs with the machine's own variables and no more" */
  it("gives a real command no key this process holds", async () => {
    process.env.LANGY_TEST_SECRET = "sk-lw-do-not-leak";
    try {
      const command = startCommand({
        command: 'echo "key=[${LANGY_TEST_SECRET:-none}]"',
        root,
        callId: "call_env",
      });
      const output = await command.result;

      expect(output.stdout).toContain("key=[none]");
      expect(output.stdout).not.toContain("sk-lw-do-not-leak");
    } finally {
      delete process.env.LANGY_TEST_SECRET;
    }
  });
});
