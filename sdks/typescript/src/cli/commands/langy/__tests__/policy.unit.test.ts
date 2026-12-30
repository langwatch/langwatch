/**
 * The permission rules of specs/langy/langy-local-permissions.feature. The
 * table drives one decision per line (folder `/work/acme`, home `/home/dev`);
 * `realpath` is a fixture map; one block reads a real temporary folder.
 */

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { LocalToolCall } from "../../../../agent/local-control-protocol";
import {
  ALLOWED_GIT_SUBCOMMANDS,
  decide,
  GIT_SUBCOMMAND_OPTIONS,
  grantPatternFor,
  grantsAllow,
  isPathCandidate,
  READ_ONLY_GIT_SUBCOMMANDS,
  isSecretFileName,
  isTextArgument,
  looksLikeAPath,
  parseCommand,
  type PolicyDecision,
  LINE_LIMITS,
} from "../policy";

const ROOT = "/work/acme";
const HOME = "/home/dev";

/**
 * `/work/acme/outside-link` is a symlink to `/work/other`, and
 * `/work/acme/hooks-link` one to the repository's `.git/hooks`.
 */
const realpath = (target: string): string => {
  if (target.startsWith(`${ROOT}/hooks-link`)) {
    return target.replace(`${ROOT}/hooks-link`, `${ROOT}/.git/hooks`);
  }
  if (target === `${ROOT}/outside-link`) return "/work/other";
  if (target.startsWith(`${ROOT}/outside-link/`)) {
    return target.replace(`${ROOT}/outside-link`, "/work/other");
  }
  return target;
};

/** `/work/acme/bare-dir` is the one directory of the folder the fixture knows. */
const isDirectory = (target: string): boolean => target === `${ROOT}/bare-dir`;

/** `/work/acme/backup.git` is a bare repository kept inside the folder. */
const isGitDirectory = (directory: string): boolean => directory === `${ROOT}/backup.git`;

const at = (
  call: LocalToolCall,
  options: { grants?: string[]; skipPermissions?: boolean } = {},
): PolicyDecision =>
  decide({
    call,
    root: ROOT,
    grants: new Set(options.grants ?? []),
    skipPermissions: options.skipPermissions ?? false,
    realpath,
    isDirectory,
    isGitDirectory,
    // The fixture is a repository: its `.git/hooks` is what `hooks-link` points at.
    isGitRepository: () => true,
    homedir: HOME,
  });

const bash = (
  command: string,
  options: { grants?: string[]; skipPermissions?: boolean } = {},
): PolicyDecision => at({ tool: "local_bash", params: { command } }, options);

describe("given a folder shared with a Langy conversation", () => {
  describe("when Langy reads, lists, finds or searches inside the folder", () => {
    /** @scenario "Reading, listing and searching never ask" */
    it("runs every read-only tool at once", () => {
      const calls: LocalToolCall[] = [
        { tool: "local_read", params: { path: "src/app.py" } },
        { tool: "local_ls", params: { path: "src" } },
        { tool: "local_ls", params: {} },
        { tool: "local_find", params: { pattern: "**/*.py" } },
        { tool: "local_grep", params: { pattern: "langwatch", path: "src" } },
      ];
      for (const call of calls) {
        expect(at(call)).toEqual({ kind: "run" });
      }
    });
  });

  describe("when Langy runs a command from the read-only set", () => {
    /** @scenario "A read-only shell command runs at once" */
    it("runs it at once", () => {
      const commands = [
        "ls -la src",
        "cat package.json",
        "head -n 20 README.md",
        "git status",
        "git log --oneline -20",
        "git diff HEAD",
        "git rev-parse --abbrev-ref HEAD",
        "git remote",
        "node -v",
        "python3 --version",
        "go version",
        "wc -l src/app.py",
        "pwd",
        "which node",
        "git status && git diff",
        "cat package.json | wc -l",
        "git config --get remote.origin.url",
        "git rev-list --count HEAD",
        "git symbolic-ref --short HEAD",
        "true",
      ];
      for (const command of commands) {
        expect(bash(command)).toEqual({ kind: "run" });
      }
    });

    /** @scenario "A git chain that only reads runs at once" */
    it("runs a git chain that only reads, and still asks when a reference is moved by hand", () => {
      expect(
        bash(
          "git status --porcelain && git remote -v && git symbolic-ref --short refs/remotes/origin/HEAD || true",
        ),
      ).toEqual({ kind: "run" });

      // The remote's branch list is ordinary git work; a config value that is
      // set names what git runs next, so it asks like a moved reference.
      expect(bash("git ls-remote origin")).toEqual({ kind: "run" });

      const writes = [
        "git config user.name Riley",
        "git config --unset user.name",
        "git symbolic-ref HEAD refs/heads/main",
        "git symbolic-ref --delete refs/remotes/origin/HEAD",
      ];
      for (const command of writes) {
        const decision = bash(command);
        expect(decision.kind, command).toBe("ask");
        if (decision.kind !== "ask") continue;
        expect(decision.reason, command).toBe("This changes the git repository.");
      }
    });

    /** @scenario "The GitHub CLI sign-in check runs at once" */
    it("runs the GitHub CLI sign-in check and its version at once", () => {
      for (const command of ["gh auth status", "gh --version", "gh version"]) {
        expect(bash(command)).toEqual({ kind: "run" });
      }
      for (const command of [
        "gh pr create --title x",
        "gh auth login",
        "gh repo clone acme/support",
      ]) {
        expect(bash(command).kind).toBe("ask");
      }
    });
  });

  describe("when Langy lists the git worktrees", () => {
    /** @scenario "Listing the git worktrees runs at once" */
    it("runs the worktree verbs and asks for the one that forces a removal", () => {
      const worktrees: [string, PolicyDecision["kind"]][] = [
        ["git worktree list", "run"],
        ["git worktree list --porcelain", "run"],
        ["git worktree add langy-work -b langy/x", "ask"],
        ["git worktree remove old", "run"],
        ["git worktree prune", "run"],
        ["git worktree move old new", "run"],
        ["git worktree lock old", "run"],
        ["git worktree remove --force old", "ask"],
        // A worktree outside the folder is refused before anything else.
        ["git worktree add ../copy main", "refuse"],
      ];
      for (const [command, kind] of worktrees) {
        expect(bash(command).kind).toBe(kind);
      }
    });
  });
});

describe("given a folder shared with a Langy conversation", () => {
  describe("when Langy does ordinary git work in the folder", () => {
    /**
     * The git a person expects an agent working in their repository to run.
     * Langy works on a `langy/*` branch of their own checkout and commits in
     * their own git identity, so none of these spends a card.
     */
    const ordinary: readonly string[] = [
      "git add app.py",
      "git add .",
      'git commit -m "Initial commit"',
      "git checkout -b langy/add-tracing origin/main",
      // A dirty tree branches with no start point and commits by file name.
      "git checkout -b langy/add-tracing",
      'git add app.py langwatch_setup.py && git commit -m "Add LangWatch tracing"',
      "git checkout main",
      "git switch -c langy/add-tracing",
      "git branch langy/add-tracing",
      "git branch -d langy/old",
      "git fetch origin",
      "git pull --rebase origin main",
      "git push -u origin HEAD",
      "git push origin langy/add-tracing",
      "git merge origin/main",
      "git rebase origin/main",
      "git stash push -m wip",
      "git stash pop",
      "git tag v1.2.0",
      "git tag -d v1.2.0",
      "git init",
      "git remote add upstream https://example.test/acme.git",
      "git config --get user.email",
      "git cherry-pick a1b2c3d",
      "git revert a1b2c3d",
      "git restore --staged app.py",
      "git reset HEAD app.py",
      "git rm old.py",
      "git clean -n",
      // The chains the code-changes skill runs.
      'git add app.py && git commit -m "Initial commit"',
      "git fetch origin && git checkout -b langy/x origin/main",
      'git branch --list "langy/*" && git ls-remote --heads origin "langy/*"',
    ];

    /** @scenario "Git work in the folder runs without asking" */
    it("runs every one of them with no card", () => {
      for (const command of ordinary) {
        expect(bash(command), command).toEqual({ kind: "run" });
      }
    });

    /**
     * The forms that throw work away, rewrite history another machine has
     * already read, or change git outside the folder. Each is decided by
     * parsing the command, never by what the model says about it.
     */
    const destructive: [string, string, string][] = [
      ["git push --force", "git push --force", "rewrites history on the remote"],
      ["git push -f origin main", "git push -f", "rewrites history on the remote"],
      [
        "git push --force-with-lease origin main",
        "git push --force-with-lease",
        "rewrites history on the remote",
      ],
      ["git push origin +main:main", "git push +main:main", "rewrites history on the remote"],
      ["git push --delete origin langy/x", "git push --delete", "deletes a branch on the remote"],
      ["git push origin :langy/x", "git push :langy/x", "deletes a branch on the remote"],
      ["git reset --hard origin/main", "git reset --hard", "discards work in the git repository"],
      ["git clean -fd", "git clean -fd", "discards work in the git repository"],
      ["git clean -x", "git clean -x", "discards work in the git repository"],
      ["git checkout -- app.py", "git checkout --", "discards work in the git repository"],
      ["git checkout .", "git checkout .", "discards work in the git repository"],
      ["git checkout -f main", "git checkout -f", "discards work in the git repository"],
      ["git restore app.py", "git restore", "discards work in the git repository"],
      [
        "git switch --discard-changes main",
        "git switch --discard-changes",
        "discards work in the git repository",
      ],
      ["git branch -D langy/old", "git branch -D", "discards work in the git repository"],
      [
        "git branch --delete --force langy/old",
        "git branch --delete --force",
        "discards work in the git repository",
      ],
      ["git stash drop", "git stash drop", "discards work in the git repository"],
      ["git stash clear", "git stash clear", "discards work in the git repository"],
      [
        "git filter-branch --tree-filter x HEAD",
        "git filter-branch",
        "rewrites the history of the git repository",
      ],
      [
        "git filter-repo --path src",
        "git filter-repo",
        "rewrites the history of the git repository",
      ],
      [
        "git reflog expire --expire=now --all",
        "git reflog expire",
        "discards work in the git repository",
      ],
      ["git gc --prune=now", "git gc --prune=now", "discards work in the git repository"],
      [
        "git worktree remove --force old",
        "git worktree remove --force",
        "discards work in the git repository",
      ],
      ["git rm -f old.py", "git rm -f", "discards work in the git repository"],
      [
        "git update-ref -d refs/heads/langy/x",
        "git update-ref -d",
        "discards work in the git repository",
      ],
      [
        "git config --global user.email dev@example.test",
        "git config --global",
        "changes git settings outside this folder",
      ],
      [
        "git config --system core.editor vim",
        "git config --system",
        "changes git settings outside this folder",
      ],
    ];

    /** @scenario "Destructive git forms still ask" */
    it("asks for each destructive form and says what it does", () => {
      for (const [command, pattern, clause] of destructive) {
        const decision = bash(command);
        expect(decision.kind, command).toBe("ask");
        if (decision.kind !== "ask") continue;
        expect(decision.pattern, command).toBe(pattern);
        expect(decision.reason, command).toBe(`This ${clause}.`);
      }
    });

    /** @scenario "Destructive git forms still ask" */
    it("asks for a git subcommand this policy has never heard of", () => {
      const unknown: [string, string][] = [
        ["git bisect start", "This changes the git repository."],
        ["git apply patch.diff", "This changes the git repository."],
        ["git submodule update --init", "This reaches the network."],
      ];
      for (const [command, reason] of unknown) {
        const decision = bash(command);
        expect(decision.kind, command).toBe("ask");
        if (decision.kind !== "ask") continue;
        expect(decision.reason, command).toBe(reason);
      }
    });

    /** @scenario "Destructive git forms still ask" */
    it("asks for the whole chain when one part of it is destructive", () => {
      const decision = bash("git add . && git push --force");
      expect(decision.kind).toBe("ask");
      if (decision.kind !== "ask") return;
      expect(decision.pattern).toBe("git push --force");
      expect(decision.patterns).toEqual(["git push --force"]);
      expect(decision.reason).toBe("This rewrites history on the remote.");
      expect(decision.segments).toEqual([
        { command: "git add .", pattern: "git add", readOnly: true },
        {
          command: "git push --force",
          pattern: "git push --force",
          readOnly: false,
        },
      ]);
    });

    /** @scenario "Git work in the folder runs without asking" */
    it("still judges the path, the redirect and the program name of a git part", () => {
      const guarded: [string, PolicyDecision["kind"]][] = [
        ["git add ../other/notes.txt", "refuse"],
        ["git -C /etc add .", "refuse"],
        ["git add . > staged.txt", "ask"],
        ["./git add .", "ask"],
        ["FOO=1 git add .", "ask"],
        ["git add $(ls)", "ask"],
      ];
      for (const [command, kind] of guarded) {
        expect(bash(command).kind, command).toBe(kind);
      }
    });
  });
});

describe("given a folder shared with a Langy conversation", () => {
  describe("when Langy writes or edits a file inside the folder", () => {
    /** @scenario "Editing a file inside the folder runs at once" */
    it("applies the change with no card", () => {
      expect(at({ tool: "local_write", params: { path: "src/new.py", content: "x" } })).toEqual({
        kind: "run",
      });
      expect(
        at({
          tool: "local_edit",
          params: { path: "src/app.py", edits: [{ oldText: "a", newText: "b" }] },
        }),
      ).toEqual({ kind: "run" });
    });
  });

  describe("when a read-only command is chained with one that is not", () => {
    /** @scenario "A compound command is judged by its strictest part" */
    it("asks for the whole command and names the offending part", () => {
      const decision = bash("git status && pnpm typecheck");
      expect(decision.kind).toBe("ask");
      if (decision.kind !== "ask") return;
      expect(decision.summary).toBe("git status && pnpm typecheck");
      expect(decision.pattern).toBe("pnpm typecheck");
      expect(decision.segments).toEqual([
        { command: "git status", pattern: "git status", readOnly: true },
        { command: "pnpm typecheck", pattern: "pnpm typecheck", readOnly: false },
      ]);
    });

    /** @scenario "A command chain is split into its segments" */
    it("lists every segment of the chain with the pattern it would grant", () => {
      const chain = [
        "git add app.py README.md",
        'git commit -m "feat: add tracing"',
        "git push -u origin HEAD",
        "pnpm typecheck",
        'gh pr create --base main --title "Add tracing"',
      ].join(" && ");
      const decision = bash(chain);
      expect(decision.kind).toBe("ask");
      if (decision.kind !== "ask") return;
      // The git parts run on their own, so the answer is about the parts that
      // ask: the pull request and the check that runs before it.
      expect(decision.segments).toEqual([
        {
          command: "git add app.py README.md",
          pattern: "git add",
          readOnly: true,
        },
        {
          command: 'git commit -m "feat: add tracing"',
          pattern: "git commit",
          readOnly: true,
        },
        {
          command: "git push -u origin HEAD",
          pattern: "git push",
          readOnly: true,
        },
        {
          command: "pnpm typecheck",
          pattern: "pnpm typecheck",
          readOnly: false,
        },
        {
          command: 'gh pr create --base main --title "Add tracing"',
          pattern: "gh pr",
          readOnly: false,
        },
      ]);
      expect(decision.patterns).toEqual(["pnpm typecheck", "gh pr"]);
    });

    /** @scenario "A here-document is one command" */
    it("reads a here-document as the text of one command, with one grant", () => {
      const script = [
        "python - <<'PY'",
        "import socket",
        "s = socket.socket()",
        "print(s)",
        "PY",
      ].join("\n");
      const decision = bash(script);
      expect(decision.kind).toBe("ask");
      if (decision.kind !== "ask") return;
      // Code fed to an interpreter is granted as this exact text, its body included.
      const exact = `only this exact command: ${script}`;
      expect(decision.pattern).toBe(exact);
      expect(decision.patterns).toEqual([exact]);
      expect(decision.segments).toEqual([{ command: script, pattern: exact, readOnly: false }]);
      expect(decision.reason).toBe("This runs a program that is not read-only.");
      expect(bash(script, { grants: [exact] })).toEqual({ kind: "run", answered: true });
      expect(bash(script.replace("print(s)", "print(1)"), { grants: [exact] }).kind).toBe("ask");
      expect(bash(script, { grants: ["python -", "python *"] }).kind).toBe("ask");

      // A command after the body is a segment of its own, and the body's
      // lines never are.
      const chained = bash(`${script}\necho done`);
      expect(chained.kind).toBe("ask");
      if (chained.kind !== "ask") return;
      expect(chained.segments?.map((segment) => segment.command)).toEqual([script, "echo done"]);

      // A read-only program fed a here-document still reads only, and `<<-`
      // strips the tabs before the closing word.
      expect(bash("cat <<'EOF'\nhello\nEOF")).toEqual({ kind: "run" });
      expect(bash("cat <<-'EOF'\n\thello\n\tEOF")).toEqual({ kind: "run" });
    });

    /** @scenario "A pattern grant covers exactly the segments the card named" */
    it("runs a later chain whose segments the grants all cover, and asks otherwise", () => {
      const grants = ["pnpm typecheck", "git push --force", "gh pr"];
      expect(
        bash('git add . && git commit -m "wip" && git push --force', {
          grants,
        }),
      ).toEqual({ kind: "run", answered: true });
      expect(bash("pnpm typecheck && gh pr create --title x", { grants })).toEqual({
        kind: "run",
        answered: true,
      });

      // The grant names the form: a force push is allowed, a delete is not.
      const wider = bash("git add . && git push --delete origin langy/x", {
        grants,
      });
      expect(wider.kind).toBe("ask");
      if (wider.kind !== "ask") return;
      expect(wider.pattern).toBe("git push --delete");
      expect(wider.segments?.map((segment) => segment.command)).toEqual([
        "git add .",
        "git push --delete origin langy/x",
      ]);
    });

    /** @scenario "The reason says what the command changes" */
    it("reads as one sentence about what changes, with no command quoted", () => {
      const table: { command: string; reason: string }[] = [
        {
          command: "pnpm typecheck",
          reason: "This runs the project's own checks.",
        },
        { command: "rm -rf build", reason: "This writes files in the folder." },
        {
          command: "git bisect start",
          reason: "This changes the git repository.",
        },
        {
          command: "gh pr create --title x",
          reason: "This reaches the network.",
        },
        {
          command: "uv sync && uv run pytest -s",
          reason: "This installs packages and runs the project's own checks.",
        },
        {
          command: "git reset --hard origin/main",
          reason: "This discards work in the git repository.",
        },
        {
          command: 'git add . && git commit -m "feat: x" && git push --force',
          reason: "This rewrites history on the remote.",
        },
        {
          command: "git bisect start && gh pr create --title x",
          reason: "This changes the git repository and reaches the network.",
        },
        {
          command: "ls -la > listing.txt",
          reason: "This writes files in the folder.",
        },
        {
          command: "python -m compileall src",
          reason: "This runs the project's own checks.",
        },
        {
          command: "cat $(ls)",
          reason:
            "This runs a command substitution, so what it does is not knowable before it runs.",
        },
      ];
      for (const row of table) {
        const decision = bash(row.command);
        expect(decision.kind).toBe("ask");
        if (decision.kind !== "ask") continue;
        expect(decision.reason).toBe(row.reason);
        expect(decision.reason).not.toContain('"');
      }
    });

    it("judges every separator the shell has", () => {
      for (const command of [
        "ls; rm -rf build",
        "ls || rm -rf build",
        "ls | xargs rm",
        "ls\nrm -rf build",
      ]) {
        expect(bash(command).kind).toBe("ask");
      }
    });
  });
});

describe("given a folder shared with a Langy conversation", () => {
  describe("when a read-only command carries a write flag or a redirect", () => {
    /** @scenario "A read-only command with a write flag or a redirect asks" */
    it("asks", () => {
      const withExec = bash("find . -name '*.py' -exec rm {} ;");
      expect(withExec.kind).toBe("ask");
      if (withExec.kind !== "ask") return;
      expect(withExec.reason).toContain("writes files");

      const redirected = bash("ls -la > listing.txt");
      expect(redirected.kind).toBe("ask");
      if (redirected.kind !== "ask") return;
      expect(redirected.reason).toContain("writes files");

      for (const command of [
        "cat package.json >> log.txt",
        "wc -l < package.json",
        "ls 2> errors.txt",
        "find . -delete",
      ]) {
        expect(bash(command).kind).toBe("ask");
      }
    });

    it("asks for a command substitution because what it expands to is unknown", () => {
      for (const command of [
        "cat $(ls)",
        "cat `ls`",
        "diff <(cat a) <(cat b)",
        'echo "value: $(whoami)"',
      ]) {
        expect(bash(command).kind).toBe("ask");
      }
    });

    it("keeps a quoted operator inside its own command", () => {
      expect(bash('echo "build && deploy"')).toEqual({ kind: "run" });
      expect(bash("echo 'rm -rf /'")).toEqual({ kind: "run" });
    });
  });

  describe("when a read-only command is named by its path", () => {
    /** @scenario "Only a bare command name can be read-only" */
    it("asks", () => {
      for (const command of ["./sed -i s/a/b/ x", "/usr/bin/ls -la", "/bin/cat x"]) {
        const decision = bash(command);
        expect(decision.kind).toBe("ask");
        if (decision.kind !== "ask") continue;
        expect(decision.segments?.[0]?.readOnly).toBe(false);
      }
    });

    it("asks when the command is prefixed with environment variables", () => {
      expect(bash("FOO=1 ls").kind).toBe("ask");
    });
  });
});

describe("given a folder shared with a Langy conversation", () => {
  describe("when the user allowed a pattern for this session", () => {
    /** @scenario "A grant follows the command name and its first argument" */
    it("runs a command with the same name and first argument", () => {
      expect(bash("uv run pytest -s tests", { grants: ["uv run"] })).toEqual({
        kind: "run",
        answered: true,
      });
      expect(bash("uv run", { grants: ["uv run"] })).toEqual({ kind: "run", answered: true });
    });

    it("still asks for the same command with another first argument", () => {
      const decision = bash("uv sync", { grants: ["uv run"] });
      expect(decision.kind).toBe("ask");
      if (decision.kind !== "ask") return;
      expect(decision.pattern).toBe("uv sync");
    });

    /** @scenario "Destructive git forms still ask" */
    it("grants one destructive git form and not the whole subcommand", () => {
      const grants = ["git push --force"];
      expect(bash("git push --force origin main", { grants })).toEqual({
        kind: "run",
        answered: true,
      });
      const other = bash("git push --delete origin langy/x", { grants });
      expect(other.kind).toBe("ask");
      if (other.kind !== "ask") return;
      expect(other.pattern).toBe("git push --delete");
    });

    it("runs any command of a name granted with a star", () => {
      expect(bash("pnpm typecheck", { grants: ["pnpm *"] })).toEqual({
        kind: "run",
        answered: true,
      });
      expect(bash("pnpm install --frozen-lockfile", { grants: ["pnpm *"] })).toEqual({
        kind: "run",
        answered: true,
      });
    });

    it("offers the name and its first argument as the pattern", () => {
      expect(grantPatternFor({ tokens: ["pnpm", "typecheck"] })).toBe("pnpm typecheck");
      expect(grantPatternFor({ tokens: ["make"] })).toBe("make *");
      expect(grantsAllow({ tokens: ["pnpm", "test"], grants: new Set(["pnpm *"]) })).toBe(true);
      expect(grantsAllow({ tokens: [], grants: new Set(["pnpm *"]) })).toBe(false);
    });

    /** @scenario "The session grant names the program and its first argument" */
    it("keeps a first argument that is a flag out of a grant over the whole program", () => {
      const patterns: [string[], boolean[] | undefined, string][] = [
        [
          [".venv/bin/python", "-c", "from app import x"],
          [false, false, true],
          ".venv/bin/python -c",
        ],
        [[".venv/bin/python", "-m", "compileall", "-q"], undefined, ".venv/bin/python -m"],
        [["git", "commit", "-m", "done"], undefined, "git commit"],
        [["uv", "run", "pytest"], undefined, "uv run"],
        [["pnpm", "-r", "build"], undefined, "pnpm -r"],
        [["make"], undefined, "make *"],
        [["echo", "hello"], [false, true], "echo *"],
      ];
      for (const [tokens, quoted, expected] of patterns) {
        expect(
          grantPatternFor({
            tokens,
            ...(quoted === undefined ? {} : { quoted }),
          }),
        ).toBe(expected);
      }
    });

    /** @scenario "The session grant names the program and its first argument" */
    it("asks again for the same interpreter with another first argument", () => {
      const grants = [".venv/bin/python -c"];
      // Code on the line is granted as its exact text, never by the program and its option.
      expect(bash(".venv/bin/python -c 'import app'", { grants }).kind).toBe("ask");
      const asked = bash(".venv/bin/python -m http.server", { grants });
      expect(asked.kind).toBe("ask");
      if (asked.kind !== "ask") return;
      expect(asked.pattern).toBe(".venv/bin/python -m");
    });
  });

  describe("when the same interpreter is written under two names", () => {
    /** @scenario "Interpreter aliases share one grant" */
    it("spends one grant on both spellings", () => {
      const asked = bash("python -m compileall src");
      expect(asked.kind).toBe("ask");
      if (asked.kind !== "ask") return;
      expect(asked.pattern).toBe("python -m");

      const grants = ["python *"];
      expect(bash("python -m compileall src", { grants })).toEqual({
        kind: "run",
        answered: true,
      });
      expect(bash("python3 -m compileall src", { grants })).toEqual({
        kind: "run",
        answered: true,
      });
      expect(bash("python3 setup.py check", { grants })).toEqual({
        kind: "run",
        answered: true,
      });
    });

    it("folds both spellings of an interpreter into one pattern", () => {
      expect(grantPatternFor({ tokens: ["python3", "-m", "compileall"] })).toBe("python -m");
      expect(grantPatternFor({ tokens: ["nodejs", "server.js"] })).toBe("node server.js");
      expect(grantPatternFor({ tokens: ["pip3", "install", "-r", "reqs.txt"] })).toBe(
        "pip install",
      );
    });

    it("leaves every other command name alone", () => {
      expect(grantPatternFor({ tokens: ["pnpm", "typecheck"] })).toBe("pnpm typecheck");
      expect(grantsAllow({ tokens: ["go", "test"], grants: new Set(["python *"]) })).toBe(false);
    });
  });
});

function expectPathRefused(commands: string[]): void {
  for (const command of commands) {
    expect(bash(command), command).toMatchObject({ kind: "refuse", code: "path_refused" });
  }
}

function expectCommandsNotRefused(commands: string[]): void {
  for (const command of commands) expect(bash(command).kind, command).not.toBe("refuse");
}

function expectCallsRefusedNamingRoot(calls: LocalToolCall[]): void {
  for (const call of calls) {
    expect(at(call)).toMatchObject({
      kind: "refuse",
      code: "path_refused",
      message: expect.stringContaining(ROOT),
    });
  }
}

describe("given a folder shared with a Langy conversation", () => {
  describe("when a path points outside the folder", () => {
    /** @scenario "A path outside the folder is refused" */
    it("refuses every escape shape and names the folder that is allowed", () => {
      const calls: LocalToolCall[] = [
        { tool: "local_read", params: { path: "../other/secrets.txt" } },
        { tool: "local_read", params: { path: "/etc/passwd" } },
        { tool: "local_read", params: { path: "~/.ssh/config" } },
        { tool: "local_read", params: { path: "outside-link/notes.txt" } },
        { tool: "local_ls", params: { path: ".." } },
        {
          tool: "local_edit",
          params: { path: "/etc/hosts", edits: [{ oldText: "a", newText: "b" }] },
        },
        { tool: "local_write", params: { path: "../escape.txt", content: "x" } },
        { tool: "local_grep", params: { pattern: "key", path: "/etc" } },
      ];
      expectCallsRefusedNamingRoot(calls);
    });

    it("refuses a command argument that leaves the folder", () => {
      expectPathRefused([
        "cat /etc/passwd",
        "cat ../other/notes.txt",
        "cat ~/.netrc",
        "ls outside-link",
      ]);
    });

    /** @scenario "A redirect into /dev/null is not a path outside the folder" */
    it("lets a redirect into /dev/null through and keeps every other escape refused", () => {
      expectCommandsNotRefused([
        "git status --porcelain 2>/dev/null",
        "git branch --show-current 2> /dev/null && git remote -v",
        "npm ls langwatch >/dev/null",
        "node -e \"require('langwatch')\" &>/dev/null",
        "cat agent.mjs >> /dev/null",
        "node agent.mjs </dev/null",
      ]);
      expectPathRefused([
        "cat agent.mjs > /etc/hosts",
        "git status 2>/tmp/langy.log",
        "node agent.mjs < /etc/passwd",
        "cat agent.mjs > /dev/null/../../etc/hosts",
        "cat /dev/null",
      ]);
    });

    /** @scenario "The script of sed or awk and the pattern of grep are not judged paths" */
    it("reads the script or pattern as the command's own words and still checks every file", () => {
      expectCommandsNotRefused([
        "git remote show origin | sed -n '/HEAD branch/s/.*: //p'",
        "sed -e '/^#/d' agent.mjs",
        "awk '/^import/ {print $2}' agent.mjs",
        "grep -n '/api/' agent.mjs",
        "rg '/v1/chat' src",
        "sed -e 's/a/b/' -e '/^#/d' agent.mjs",
        "sed -ne '/HEAD/p' agent.mjs",
        "grep -A 2 -n '/api/' agent.mjs",
        "grep --regexp=/api/ agent.mjs",
        "sed --expression='/^#/d' agent.mjs",
      ]);
      expectPathRefused([
        "sed -n '/HEAD branch/p' /etc/passwd",
        "sed -e 's/a/b/' ../other/notes.txt",
        "sed -f /etc/evil.sed agent.mjs",
        "awk '{print}' /etc/passwd",
        "grep -n root /etc/passwd",
        "grep -e root -- /etc/passwd",
        "grep --regexp=KEY /etc/passwd",
        "grep --regexp KEY /etc/passwd",
        "grep -eroot /etc/passwd",
        "grep -ie root /etc/passwd",
        "grep -f/etc/patterns agent.mjs",
        "grep --file=/etc/patterns agent.mjs",
        "grep -e > /etc/passwd",
        "rg --files /etc",
        "rg --ignore-file /etc/ignore KEY",
        "grep --ignore-case root /etc/passwd",
        "sed --in-place 's/a/b/' /etc/hosts",
      ]);
    });

    it("allows a home path that lands inside the folder", () => {
      const decision = decide({
        call: { tool: "local_read", params: { path: "~/acme/src/app.py" } },
        root: "/home/dev/acme",
        grants: new Set(),
        skipPermissions: false,
        realpath: (value) => value,
        homedir: HOME,
      });
      expect(decision).toEqual({ kind: "run" });
    });
  });

  describe("when a command changes into a directory outside the folder", () => {
    /** @scenario "A command that changes directory outside the folder is refused" */
    it("refuses the change and the directory flags", () => {
      for (const command of [
        "cd /tmp && ls",
        "cd ../other && git status",
        "git -C /etc status",
        "git --git-dir=/other/.git log",
        "git --work-tree /other status",
      ]) {
        const decision = bash(command);
        expect(decision.kind).toBe("refuse");
        if (decision.kind !== "refuse") continue;
        expect(decision.code).toBe("path_refused");
        expect(decision.message).toContain(ROOT);
      }
    });

    it("asks rather than refuses when the directory is inside the folder", () => {
      const decision = bash("cd packages/app && ls");
      expect(decision.kind).toBe("ask");
    });
  });

  describe("when a command prints a quoted string", () => {
    /** @scenario "A quoted string a command prints is not judged a path" */
    it("reads the quoted string as text and keeps checking everything else", () => {
      for (const command of [
        "printf '/etc/passwd\\n'",
        "echo '~/.ssh/config'",
        "git status --porcelain && printf '\\nDEFAULT=/etc/paths\\n' && git diff",
        'printf "/etc/hosts"',
      ]) {
        expect(bash(command).kind).not.toBe("refuse");
      }

      for (const command of [
        "cat '/etc/passwd'",
        "printf 'hello' > /etc/passwd",
        "printf 'hello' > '/etc/passwd'",
        "printf '%s\\n' ../other/notes.txt",
      ]) {
        const decision = bash(command);
        expect(decision.kind).toBe("refuse");
        if (decision.kind !== "refuse") continue;
        expect(decision.code).toBe("path_refused");
      }
    });

    it("names the arguments a printing command reads as text", () => {
      expect(isTextArgument({ name: "printf", token: "/etc/passwd", quoted: true })).toBe(true);
      expect(isTextArgument({ name: "echo", token: "~/.ssh/config", quoted: true })).toBe(true);
      expect(isTextArgument({ name: "cat", token: "/etc/passwd", quoted: true })).toBe(false);
      expect(isTextArgument({ name: "printf", token: "/etc/passwd", quoted: false })).toBe(false);
      // Escape sequences and conversions belong to text, never to a path.
      expect(isTextArgument({ name: "grep", token: "/etc/passwd\\n", quoted: true })).toBe(true);
      expect(isTextArgument({ name: "grep", token: "%s/etc/passwd", quoted: true })).toBe(true);
    });

    it("offers the command name rather than the quoted string as the pattern", () => {
      expect(
        grantPatternFor({
          tokens: ["printf", "\\nLANGWATCH_API_KEY=x\\n", ".env.example"],
          quoted: [false, true, false],
        }),
      ).toBe("printf *");
      expect(
        grantsAllow({
          tokens: ["printf", "\\nLANGWATCH_API_KEY=x\\n", ".env.example"],
          quoted: [false, true, false],
          grants: new Set(["printf *"]),
        }),
      ).toBe(true);
    });

    it("carries the quoted arguments and the redirect targets of a part", () => {
      const parsed = parseCommand("printf '/etc/passwd' > out.txt");
      expect(parsed.parts[0]?.tokens).toEqual(["printf", "/etc/passwd", "out.txt"]);
      expect(parsed.parts[0]?.quoted).toEqual([false, true, false]);
      expect(parsed.parts[0]?.redirectTarget).toEqual([false, false, true]);
    });
  });
});

describe("given a folder shared with a Langy conversation", () => {
  describe("when a git or GitHub CLI command writes its own words", () => {
    /** @scenario "A git or GitHub CLI word is not judged a path" */
    it("reads a subcommand, an option flag and a reference as words", () => {
      const words: [string, boolean][] = [
        ["git remote -v && git symbolic-ref --short HEAD", false],
        ["git rev-parse --abbrev-ref HEAD", false],
        ["git log --oneline -5 origin/main", false],
        ["git diff HEAD~1", false],
        ["gh pr view 12 --json title", false],
        // A separator, a relative path or a home path is still a path.
        ["git add ../other/notes.txt", true],
        ["git apply /etc/patch.diff", true],
        ["git checkout -- ../other/notes.txt", true],
        ["gh pr create --body-file ~/../../etc/passwd", true],
        // The directory flags keep their argument whatever it looks like.
        ["git --git-dir=/etc status", true],
        ["git --work-tree /etc status", true],
      ];
      for (const [command, refused] of words) {
        expect(bash(command).kind === "refuse").toBe(refused);
      }
    });

    it("names the tokens a command's own vocabulary covers", () => {
      expect(isPathCandidate({ name: "git", token: "HEAD" })).toBe(false);
      expect(isPathCandidate({ name: "git", token: "symbolic-ref" })).toBe(false);
      expect(isPathCandidate({ name: "git", token: "--short" })).toBe(false);
      expect(isPathCandidate({ name: "git", token: "src/app.py" })).toBe(true);
      expect(isPathCandidate({ name: "git", token: "../other" })).toBe(true);
      expect(isPathCandidate({ name: "git", token: "~/notes" })).toBe(true);
      // After the end-of-options marker every word is a path.
      expect(
        isPathCandidate({
          name: "git",
          token: "HEAD",
          afterEndOfOptions: true,
        }),
      ).toBe(true);
      // Every other command keeps the wide net: a bare name can be a symlink.
      expect(isPathCandidate({ name: "cat", token: "outside-link" })).toBe(true);
    });

    it("still refuses a bare name that is a symlink out of the folder", () => {
      const decision = bash("cat outside-link");
      expect(decision.kind).toBe("refuse");
    });
  });

  describe("when a command is refused for naming a path outside the folder", () => {
    /** @scenario "A refusal names the argument it judged a path" */
    it("names the argument, where it points and the folder that is allowed", () => {
      const decision = bash("cat /etc/passwd");
      expect(decision.kind).toBe("refuse");
      if (decision.kind !== "refuse") return;
      expect(decision.message).toBe(
        `Only paths inside ${ROOT} are allowed. The argument "/etc/passwd" was read as a path, and it points at /etc/passwd, which is outside the folder.`,
      );
    });
  });

  describe("when a command asks for administrator rights", () => {
    /** @scenario "Privilege escalation is refused" */
    it("refuses sudo, su and doas anywhere in the command", () => {
      for (const command of [
        "sudo rm -rf /",
        "ls && sudo systemctl restart nginx",
        "su - root",
        "doas pkg install",
        "echo hi | sudo tee /etc/hosts",
      ]) {
        const decision = bash(command);
        expect(decision.kind).toBe("refuse");
        if (decision.kind !== "refuse") continue;
        expect(decision.code).toBe("command_refused");
        expect(decision.message).toContain("without administrator rights");
      }
    });
  });

  describe("when the file may hold secrets", () => {
    /** @scenario "A secret file asks even for a read" */
    it("asks even for a read and says why", () => {
      const names = [
        ".env",
        ".env.local",
        "server.pem",
        "tls.key",
        "id_rsa",
        "id_ed25519.pub",
        ".netrc",
        ".npmrc",
        ".pypirc",
        "credentials.json",
      ];
      for (const name of names) {
        const decision = at({ tool: "local_read", params: { path: name } });
        expect(decision.kind).toBe("ask");
        if (decision.kind !== "ask") continue;
        expect(decision.reason).toContain("may hold secrets");
        expect(decision.summary).toBe(`read ${name}`);
      }
      expect(isSecretFileName("app.py")).toBe(false);
      expect(isSecretFileName(".env")).toBe(true);
    });

    /** @scenario "The credentials write says it writes" */
    it("says the credentials file is written, not read", () => {
      const decision = at({
        tool: "local_langwatch_env",
        params: { path: ".env" },
      });
      expect(decision.kind).toBe("ask");
      if (decision.kind !== "ask") return;
      expect(decision.summary).toBe("write .env");
      expect(decision.reason).toBe(
        ".env may hold secrets, so it is not written for you without an answer.",
      );
    });

    /** @scenario "A committed example environment file is not a secret" */
    it("runs a read of a committed example environment file at once", () => {
      for (const name of [
        ".env.example",
        ".env.sample",
        ".env.template",
        ".env.dist",
        ".env.EXAMPLE",
      ]) {
        expect(isSecretFileName(name)).toBe(false);
        expect(at({ tool: "local_read", params: { path: name } })).toEqual({
          kind: "run",
        });
      }
      expect(isSecretFileName(".env.example.local")).toBe(true);
    });

    it("asks for a write to a secret file too", () => {
      const decision = at({
        tool: "local_write",
        params: { path: "config/.env.production", content: "x" },
      });
      expect(decision.kind).toBe("ask");
    });
  });

  describe("when permission checks are off for this session", () => {
    /** @scenario "Skipping never lifts the folder boundary or the privilege rule" */
    it("runs what would ask and still refuses what is out of bounds", () => {
      const skipPermissions = true;
      expect(bash("pnpm typecheck", { skipPermissions })).toEqual({ kind: "run", answered: true });
      expect(at({ tool: "local_read", params: { path: ".env" } }, { skipPermissions })).toEqual({
        kind: "run",
        answered: true,
      });

      const outside = bash("cat /etc/passwd", { skipPermissions });
      expect(outside.kind).toBe("refuse");
      const escalated = bash("sudo rm -rf /", { skipPermissions });
      expect(escalated.kind).toBe("refuse");
      const outsideRead = at(
        { tool: "local_read", params: { path: "../other/x" } },
        { skipPermissions },
      );
      expect(outsideRead.kind).toBe("refuse");
    });
  });
});

describe("the command reader", () => {
  describe("when a command carries quotes and operators", () => {
    it("splits on the operators that are not quoted", () => {
      const parsed = parseCommand("git status && echo 'a && b' | wc -l");
      expect(parsed.parts.map((part) => part.tokens)).toEqual([
        ["git", "status"],
        ["echo", "a && b"],
        ["wc", "-l"],
      ]);
      expect(parsed.hasSubstitution).toBe(false);
    });

    it("reports a substitution wherever it appears", () => {
      expect(parseCommand("echo $(date)").hasSubstitution).toBe(true);
      expect(parseCommand("echo `date`").hasSubstitution).toBe(true);
      expect(parseCommand('echo "$(date)"').hasSubstitution).toBe(true);
      expect(parseCommand("echo '$(date)'").hasSubstitution).toBe(false);
    });

    it("reports a redirect on the part that carries it", () => {
      const parsed = parseCommand("ls > out.txt");
      expect(parsed.parts[0]?.hasRedirect).toBe(true);
      expect(parseCommand("ls").parts[0]?.hasRedirect).toBe(false);
    });
  });

  describe("when a token is checked against the folder boundary", () => {
    it("recognises the shapes a path is written in", () => {
      expect(looksLikeAPath("../other")).toBe(true);
      expect(looksLikeAPath("/etc/passwd")).toBe(true);
      expect(looksLikeAPath("~/notes")).toBe(true);
      expect(looksLikeAPath("./run.sh")).toBe(true);
      expect(looksLikeAPath("src/app.py")).toBe(true);
      // A bare word is a candidate too: it may be a symlink out of the folder.
      expect(looksLikeAPath("status")).toBe(true);
      expect(looksLikeAPath("--oneline")).toBe(false);
      expect(looksLikeAPath("https://langwatch.ai/x")).toBe(false);
      expect(looksLikeAPath("FOO=1")).toBe(false);
    });
  });
});

describe("when a command wraps another one in env", () => {
  /**
   * The operand grammar of every form of `env` this policy understands. A
   * form that is not in this table asks, whatever it looks like.
   */
  const forms: [string, PolicyDecision["kind"]][] = [
    ["env", "ask"],
    ["env -0", "ask"],
    ["printenv", "ask"],
    ["printenv PATH", "ask"],
    ["env ls -la", "run"],
    ["env -u NODE_ENV ls", "run"],
    ["env NODE_ENV=test ls", "run"],
    ["env NODE_ENV=test rm -rf build", "ask"],
    ["env touch marker", "ask"],
    ["env --split-string='touch marker'", "ask"],
    ["env -S 'touch marker'", "ask"],
    ["env --default-signal=INT ls", "ask"],
    ["env --ignore-signal=INT ls", "ask"],
    ["env --block-signal=INT ls", "ask"],
    // A directory outside the folder is refused before the grammar is read.
    ["env -C /tmp ls", "refuse"],
    ["env --chdir=/tmp ls", "refuse"],
    ["env -C . ls", "ask"],
  ];

  /** @scenario "An env option that can carry a program asks" */
  it("runs only the forms that prepare the environment of a read-only command", () => {
    for (const [command, kind] of forms) {
      expect(bash(command).kind).toBe(kind);
    }
  });

  /** @scenario "An env that empties the environment or unsets a git variable asks" */
  it("asks when env empties the environment or unsets a GIT_ name, in every spelling", () => {
    for (const command of [
      "env -i ls",
      "env -i git status",
      "env --ignore-environment git status",
      "env - git status",
      "env -u GIT_CONFIG_COUNT git status --short",
      "env --unset GIT_CONFIG_COUNT git status",
      "env --unset=GIT_CONFIG_COUNT git status",
      "env -uGIT_CONFIG_COUNT git status",
      "env -u GIT_CONFIG_KEY_0 git log --oneline",
    ]) {
      expect(bash(command).kind, command).toBe("ask");
    }
    expect(bash("env -u NODE_ENV git status").kind).toBe("run");
  });

  /** @scenario "An env option that can carry a program asks" */
  it("says the environment may hold secrets when it would be printed", () => {
    const decision = bash("env");
    expect(decision.kind).toBe("ask");
    if (decision.kind !== "ask") return;
    expect(decision.reason).toContain("prints the environment");
  });
});

describe("when an allowed command carries an operand that writes", () => {
  /**
   * The operand grammar of the read-only commands. A subcommand or an option
   * that writes takes the command out of the read-only class, whatever the
   * name in front of it is.
   */
  const grammar: [string, PolicyDecision["kind"]][] = [
    ["git branch", "run"],
    ["git branch -a", "run"],
    ["git branch --list", "run"],
    ["git branch new-branch", "run"],
    ["git branch -d old-branch", "run"],
    ["git branch -D old-branch", "ask"],
    ["git tag", "run"],
    ["git tag v1.2.0", "run"],
    ["git remote", "run"],
    ["git remote -v", "run"],
    ["git remote get-url origin", "run"],
    ["git remote show origin", "run"],
    ["git remote add upstream https://example.test/acme.git", "run"],
    ["git worktree list", "run"],
    ["git worktree add ../copy main", "refuse"],
    ["git status --porcelain", "run"],
    ["git log -8 --oneline", "run"],
    ["git rev-parse --abbrev-ref HEAD", "run"],
    ["sort package.json", "run"],
    ["sort -o sorted.txt package.json", "ask"],
    ["sort --output=sorted.txt package.json", "ask"],
    ["uniq package.json", "run"],
    ["uniq package.json copy.json", "ask"],
    ["tree -L 2", "run"],
    ["tree -o listing.txt", "ask"],
    ["date", "run"],
    ["date -s 12:00", "ask"],
    ["wc -l package.json", "run"],
    ["head -n 3 package.json", "run"],
  ];

  /** @scenario "An allowed command with an operand that writes asks" */
  it("judges the operands and not only the command name", () => {
    for (const [command, kind] of grammar) {
      expect(bash(command).kind).toBe(kind);
    }
  });
});

describe("when a shell command reads a file that may hold secrets", () => {
  /** @scenario "A shell command that reads a file which may hold secrets asks" */
  it("asks for the same file a read of it asks for", () => {
    const reads: [string, PolicyDecision["kind"]][] = [
      ["cat .env", "ask"],
      ["head -n 3 .env.local", "ask"],
      ["grep KEY .env", "ask"],
      ["grep KEY .env*", "ask"],
      ["cat *.pem", "ask"],
      ["cat config/credentials.json", "ask"],
      ["cat .npmrc", "ask"],
      ["cat .env.example", "run"],
      ["cat package.json", "run"],
      ["ls -la", "run"],
      ["cat src/main.py", "run"],
    ];
    for (const [command, kind] of reads) {
      expect(bash(command).kind).toBe(kind);
    }

    // The file tool and the shell answer the same way for the same file.
    expect(at({ tool: "local_read", params: { path: ".env" } }).kind).toBe("ask");
    const shell = bash("cat .env");
    expect(shell.kind).toBe("ask");
    if (shell.kind !== "ask") return;
    expect(shell.reason).toContain(".env may hold secrets");
    expect(shell.segments?.[0]?.readOnly).toBe(false);
  });
});

describe("when Langy lists the branches or the tags of the repository", () => {
  /**
   * The listing forms of the subcommands that also write. The skill asks
   * Langy to list the branches of a prefix before it makes one, so these are
   * read-only, and their operands are references rather than file names.
   */
  const listings: [string, PolicyDecision["kind"]][] = [
    ["git branch --list 'langy/*'", "run"],
    ["git branch -l 'langy/*'", "run"],
    ["git branch --show-current", "run"],
    ["git branch --contains HEAD", "run"],
    ["git branch --merged main", "run"],
    ["git branch --no-merged main", "run"],
    ["git branch --points-at HEAD", "run"],
    ["git branch --sort=-committerdate", "run"],
    ["git tag -l 'v*'", "run"],
    ["git tag --list 'v*'", "run"],
    // Making one runs too, and only the forced delete asks.
    ["git branch langy/add-tracing", "run"],
    ["git tag v1.2.0", "run"],
    ["git branch -d langy/old", "run"],
    ["git branch -D langy/old", "ask"],
  ];

  /** @scenario "A listing form of a git subcommand that also writes runs" */
  it("runs the listing forms as reads", () => {
    for (const [command, kind] of listings) {
      expect(bash(command).kind, command).toBe(kind);
    }
    const listed = bash("git branch --list 'langy/*' && pnpm typecheck");
    expect(listed.kind).toBe("ask");
    if (listed.kind !== "ask") throw new Error("unreachable: asserted above");
    expect(listed.segments?.[0]?.readOnly).toBe(true);
  });

  /** @scenario "A listing form of a git subcommand that also writes runs" */
  it("reads a reference pattern as a reference, not as a wildcard over the folder", () => {
    // The glob rule holds for every other command, and a git or GitHub word
    // is judged by its exact name only.
    expect(bash("git branch --list 'langy/*'").kind).toBe("run");
    expect(bash("gh pr list --search 'secret*'").kind).toBe("ask");
    expect(bash("cat *.pem").kind).toBe("ask");
  });
});

describe("when a write option is attached to its value or to another flag", () => {
  /** @scenario "An allowed command with an operand that writes asks" */
  it("reads the option whichever way it is written", () => {
    const spellings: [string, PolicyDecision["kind"]][] = [
      ["sort -o out.txt package.json", "ask"],
      ["sort -oout.txt package.json", "ask"],
      ["sort -ro out.txt package.json", "ask"],
      ["sort --output=out.txt package.json", "ask"],
      ["sort --output out.txt package.json", "ask"],
      ["sort -r package.json", "run"],
      ["sort -u package.json", "run"],
      ["tree -o listing.txt", "ask"],
      ["tree -L 2", "run"],
      ["date -s 12:00", "ask"],
      ["date -u", "run"],
    ];
    for (const [command, kind] of spellings) {
      expect(bash(command).kind).toBe(kind);
    }
  });
});

describe("when a file may hold secrets", () => {
  /**
   * The names and the paths that ask. Every one of them was read with no
   * card before, through the file tool or through a shell command.
   */
  const secrets: readonly string[] = [
    ".env",
    ".env.local",
    ".envrc",
    ".git-credentials",
    ".pgpass",
    ".my.cnf",
    ".htpasswd",
    ".netrc",
    ".npmrc",
    "credentials.json",
    "keystore.p12",
    "signing.pfx",
    "release.jks",
    "app.keystore",
    "github.token",
    "token",
    "tokens",
    ".secrets",
    "secrets.yml",
    "config/secrets.yml",
    "secret.json",
    "SECRETS.md",
    ".git/config",
    ".docker/config.json",
    ".ssh/known_hosts",
    ".aws/config",
    "id_rsa",
    "server.key",
    "key.pem",
  ];

  /** @scenario "A shell command that reads a file which may hold secrets asks" */
  it("reads what a printing command is given as text rather than as a file", () => {
    expect(bash("echo secret-output")).toEqual({ kind: "run" });
    expect(bash("printf 'the secret is %s' x")).toEqual({ kind: "run" });
    expect(bash("echo x > .env").kind).toBe("ask");
  });

  const ordinary: readonly string[] = [
    ".env.example",
    ".env.sample",
    "package.json",
    "app/main.py",
    "README.md",
    ".github/workflows/ci.yml",
    "config/database.yml",
  ];

  /** @scenario "A shell command that reads a file which may hold secrets asks" */
  it("asks for the same file through the file tool and through the shell", () => {
    for (const target of secrets) {
      expect(at({ tool: "local_read", params: { path: target } }).kind).toBe("ask");
      expect(bash(`cat ${target}`).kind, `cat ${target}`).toBe("ask");
    }
  });

  /** @scenario "A shell command that reads a file which may hold secrets asks" */
  it("runs the files that carry placeholders or code", () => {
    for (const target of ordinary) {
      expect(at({ tool: "local_read", params: { path: target } }).kind).toBe("run");
      expect(bash(`cat ${target}`).kind, `cat ${target}`).toBe("run");
    }
  });
});

describe("when a command carries a word the shell fills in when it runs", () => {
  const filledIn: readonly string[] = [
    "git diff ${U:---output=out.txt}",
    'git diff "${U:---output=out.txt}"',
    "git diff {--output=out.txt,--stat}",
    'git fetch {"--upload-pack=true x",origin}',
    "git fetch {--upload-pack=true\\ x,origin}",
    "git diff --stat{,}",
    "git diff $'--output=out.txt'",
    'git diff $"--output=out.txt"',
    "echo ${x@P}",
    "echo $HOME",
    'echo "$HOME"',
    "cat $FILE",
    "ls {1..3}",
    "cat ~root/.profile",
    "cat ~+/README.md",
    "cat ~-/README.md",
    "cat <<EOF\n$(date)\nEOF",
    "cat <<EOF\n`date`\nEOF",
    "cat <<EOF\nhello $USER\nEOF",
  ];

  /** @scenario "A word the shell fills in when it runs asks" */
  it("asks, since what the command does is not known before it runs", () => {
    for (const command of filledIn) {
      const decision = bash(command);
      expect(decision.kind, command).toBe("ask");
      if (decision.kind !== "ask") continue;
      expect(decision.reason, command).toContain("not knowable before it runs");
    }
  });

  /** @scenario "A word the shell fills in when it runs asks" */
  it("reads the same text as written when it is quoted", () => {
    const literal: readonly string[] = [
      "echo '{a,b} *'",
      "printf '%s\\n' hello",
      "cat <<'EOF'\n$(date) $USER\nEOF",
      'cat <<"EOF"\n$(date)\nEOF',
      "git show HEAD@{1}",
      "git log --format='%h %s' -3",
      "ls *.py",
      "git log -- *.py",
    ];
    for (const command of literal) {
      expect(bash(command), command).toEqual({ kind: "run" });
    }
  });

  /** @scenario "A line is read where bash ends it" */
  it("asks for a quoted string that holds a dollar, a backquote or a nested quote", () => {
    for (const command of ["echo '$HOME'", 'echo "it\'s"', "echo 'a`b`'", 'echo "a\\b"']) {
      const decision = bash(command);
      expect(decision, command).toMatchObject({
        kind: "ask",
        reason: expect.stringContaining("plain forms"),
      });
    }
  });

  /** @scenario "A word the shell fills in when it runs asks" */
  it("asks for a wildcard where an option could stand, for git and option-sensitive commands", () => {
    for (const command of ["git diff *", "git add *.py", "git log ?x", "sort *", "sort [a-z]*"]) {
      expect(bash(command).kind, command).toBe("ask");
    }
  });
});

describe("when Langy runs git with an option", () => {
  /** @scenario "A git option that is not named for its subcommand asks" */
  it("asks for an option that is not named for the subcommand", () => {
    const unnamed: [string, string][] = [
      ["git fetch --upload-pack='true' ./", "git fetch --upload-pack to a folder"],
      ["git fetch --upload-pack true origin", "git fetch --upload-pack"],
      ["git pull --upload-pack=true origin main", "git pull --upload-pack"],
      ["git ls-remote --upload-pack=true .", "git ls-remote --upload-pack to a folder"],
      ["git push --receive-pack=true . HEAD:x", "git push --receive-pack to a folder"],
      ["git push --exec=true origin", "git push --exec"],
      ["git rebase --exec 'make' origin/main", "git rebase --exec"],
      ["git rebase -x make origin/main", "git rebase -x"],
      ["git rebase -i origin/main", "git rebase -i"],
      ["git init --template=tpl", "git init --template"],
      ["git diff --output=out.txt", "git diff --output"],
      ["git diff --out=out.txt", "git diff --out"],
      ["git log --output=out.txt", "git log --output"],
      ["git show --ext-diff HEAD", "git show --ext-diff"],
      ["git commit --template=msg.txt", "git commit --template"],
      ["git merge -s custom origin/main", "git merge -s"],
      ["git checkout --pathspec-from-file=list.txt", "git checkout --pathspec-from-file"],
      ["git status --frobnicate", "git status --frobnicate"],
    ];
    for (const [command, pattern] of unnamed) {
      const decision = bash(command);
      expect(decision.kind, command).toBe("ask");
      if (decision.kind !== "ask") continue;
      expect(decision.pattern, command).toBe(pattern);
      expect(decision.reason, command).toContain(
        "This uses a git option that is not on the list that runs without asking",
      );
    }
  });

  /** @scenario "A git option that is not named for its subcommand asks" */
  it("asks for a git option before the subcommand that is not named", () => {
    for (const command of [
      "git --exec-path=. status",
      "git -c core.pager=less log",
      "git --config-env=core.pager=PAGER log",
      "git --namespace=x log",
    ]) {
      expect(bash(command).kind, command).toBe("ask");
    }
  });

  /** @scenario "A git option that is not named for its subcommand asks" */
  it("runs the ordinary options of each subcommand at once", () => {
    const ordinary: readonly string[] = [
      "git --no-pager log --oneline -5",
      "git -P diff --stat",
      "git log -p -3 --stat --author=dev",
      "git log --graph --decorate --all -n 20",
      "git status -sb",
      "git status --short --branch --untracked-files=all",
      "git diff --cached --name-only",
      "git diff --name-status HEAD~1 HEAD",
      "git show --stat HEAD",
      "git show HEAD:README.md",
      'git commit -am "Add tracing"',
      "git commit --amend --no-edit",
      "git push -u origin HEAD",
      "git push --set-upstream origin langy/x",
      "git fetch --all --prune",
      "git pull --rebase origin main",
      "git checkout -b langy/x origin/main",
      "git switch -c langy/x",
      "git stash push -u -m wip",
      "git stash show -p",
      "git branch -vv",
      "git tag -a v1.2.0 -m release",
      "git rev-parse --show-toplevel",
      "git ls-files --others --exclude-standard",
      "git blame -L 1,20 README.md",
      "git merge --no-ff origin/main",
      "git rebase --continue",
      "git cherry-pick -x a1b2c3d",
      "git rm --cached old.py",
      "git ls-remote --heads origin",
      "git status -uno",
      "git status -uall",
      "git tag -n5",
      "git log -M50% --stat",
      "git diff --no-ext-diff --no-textconv",
      "git commit -F -",
      "git commit -F-",
    ];
    for (const command of ordinary) {
      expect(bash(command), command).toEqual({ kind: "run" });
    }
  });
});

describe("when a git subcommand runs without a card", () => {
  /** @scenario "A git option that is not named for its subcommand asks" */
  it("names the options it runs with, so none runs with whatever option it is given", () => {
    for (const subcommand of [...ALLOWED_GIT_SUBCOMMANDS, ...READ_ONLY_GIT_SUBCOMMANDS]) {
      expect(GIT_SUBCOMMAND_OPTIONS.has(subcommand), subcommand).toBe(true);
    }
  });
});

describe("when Langy fetches from or pushes to a repository in a folder", () => {
  /** @scenario "A git option that is not named for its subcommand asks" */
  it("asks when the repository is a folder on this machine", () => {
    for (const command of [
      "git push -u ./bare-dir feat",
      "git push . HEAD:refs/heads/copy",
      "git push -o ci.skip ./bare-dir feat",
      "git push -u bare-dir feat",
      "git fetch /work/acme/bare-dir",
      "git fetch file:///work/acme/bare-dir",
      "git pull ./bare-dir main",
      "git ls-remote ./bare-dir",
      "git remote add copy ./bare-dir",
      "git remote set-url origin bare-dir",
      "git remote add --mirror copy bare-dir",
      "git remote add --mirror=push copy https://example.test/acme.git",
    ]) {
      expect(bash(command).kind, command).toBe("ask");
    }
  });

  /** @scenario "A git option that is not named for its subcommand asks" */
  it("runs a remote by its name or by a network address", () => {
    for (const command of [
      "git push -u origin langy/x",
      "git push origin HEAD:refs/heads/langy/x",
      "git push https://example.test/acme.git HEAD",
      "git fetch git@example.test:acme/app.git",
      "git fetch --depth 1 origin main",
      "git remote add upstream https://example.test/acme.git",
    ]) {
      expect(bash(command), command).toEqual({ kind: "run" });
    }
  });
});

describe("when Langy sets or reads a git config value", () => {
  /** @scenario "Setting a git config value asks and reading one runs" */
  it("asks for a value that is set, added, unset or edited", () => {
    for (const command of [
      "git config user.name Riley",
      "git config core.fsmonitor 'true'",
      "git config --unset user.name",
      "git config --add remote.origin.fetch x",
      "git config set user.name Riley",
      "git config --local core.pager less",
      "git config -e",
      "git config edit",
      "git config unset user.name",
    ]) {
      const decision = bash(command);
      expect(decision.kind, command).toBe("ask");
    }
    const set = bash("git config user.name Riley");
    if (set.kind !== "ask") throw new Error("unreachable: asserted above");
    expect(set.reason).toBe("This changes the git repository.");
  });

  /** @scenario "Setting a git config value asks and reading one runs" */
  it("runs a read, a listing and where a value comes from", () => {
    for (const command of [
      "git config user.email",
      "git config --get user.email",
      "git config --get-all remote.origin.fetch",
      "git config --get-regexp '^remote'",
      "git config --list",
      "git config -l --show-origin",
      "git config --show-scope --get user.name",
      "git config get user.name",
      "git config list",
    ]) {
      expect(bash(command), command).toEqual({ kind: "run" });
    }
  });
});

describe("when a read-only command carries an option that runs a program or writes", () => {
  /** @scenario "A read-only command with an option that runs a program or writes asks" */
  it("asks for the option however it is written", () => {
    for (const command of [
      "printf -v name %s 1",
      "printf -v 'a[1]' %s 1",
      "sort --compress-program=gzip package.json",
      "sort -T tmp package.json",
      "sort -Ttmp package.json",
      "sort --temporary-directory=tmp package.json",
      "sort --files0-from=list package.json",
      "wc --files0-from=list",
      "du --files0-from=list",
      "tree -R -H . -L 1",
      "file -C -m magic",
      "file --compile -m magic",
    ]) {
      expect(bash(command).kind, command).toBe("ask");
    }
  });

  /** @scenario "A read-only command with an option that runs a program or writes asks" */
  it("runs the same commands without those options", () => {
    for (const command of [
      "printf '%s\\n' hello",
      "sort -t, -k2 package.json",
      "sort -rn package.json",
      "tree -L 2",
      "file package.json",
      "wc -l package.json",
      "du -sh src",
    ]) {
      expect(bash(command), command).toEqual({ kind: "run" });
    }
  });
});

describe("when env sets a variable for a read-only command", () => {
  /** @scenario "An env option that can carry a program asks" */
  it("runs only for a variable that changes how output reads", () => {
    const forms: [string, PolicyDecision["kind"]][] = [
      ["env NODE_ENV=test ls", "run"],
      ["env LANG=C sort package.json", "run"],
      ["env LC_ALL=C ls", "run"],
      ["env TZ=UTC date", "run"],
      ["env GIT_EXTERNAL_DIFF=true git diff", "ask"],
      ["env GIT_PAGER=less git log", "ask"],
      ["env LD_PRELOAD=./lib.so ls", "ask"],
      ["env PAGER=less git log", "ask"],
      ["env TMPDIR=tmp sort package.json", "ask"],
    ];
    for (const [command, kind] of forms) {
      expect(bash(command).kind, command).toBe(kind);
    }
  });
});

describe("when Langy writes under the git directory", () => {
  const write = (target: string): PolicyDecision =>
    at({ tool: "local_write", params: { path: target, content: "x" } });

  /** @scenario "Writing under the git directory asks" */
  it("asks for every write there, in any letter case or through a link", () => {
    for (const target of [
      ".git/hooks/pre-commit",
      ".git/info/attributes",
      ".git/HEAD",
      ".GIT/hooks/pre-commit",
      "vendor/lib/.git/hooks/post-checkout",
      "hooks-link/pre-commit",
      "backup.git/hooks/pre-receive",
      "backup.git/config",
    ]) {
      const decision = write(target);
      expect(decision.kind, target).toBe("ask");
      if (decision.kind !== "ask") continue;
      expect(decision.reason, target).toContain("git");
    }
    const edit = at({
      tool: "local_edit",
      params: { path: ".git/HEAD", edits: [{ oldText: "a", newText: "b" }] },
    });
    expect(edit.kind).toBe("ask");
  });

  /** @scenario "Writing under the git directory asks" */
  it("runs a read there and the files git keeps in the working tree", () => {
    expect(at({ tool: "local_read", params: { path: ".git/HEAD" } }).kind).toBe("run");
    for (const target of [
      ".gitattributes",
      ".gitignore",
      ".github/workflows/ci.yml",
      ".husky/pre-commit",
      "src/git/client.ts",
    ]) {
      expect(write(target), target).toEqual({ kind: "run" });
    }
  });
});

describe("when a git option takes its value only when written straight after it", () => {
  /** @scenario "A git option that is not named for its subcommand asks" */
  it("reads the next word after --unified or -U as its own option", () => {
    for (const command of [
      "git diff --unified --output=notes.txt",
      "git diff -U --output=notes.txt",
      "git log --unified --output=notes.txt",
      "git show --unified --output=notes.txt",
    ]) {
      expect(bash(command).kind, command).toBe("ask");
    }
    for (const command of [
      "git diff -U3",
      "git diff --unified=5",
      "git diff --unified",
      "git log -U0 -p",
    ]) {
      expect(bash(command).kind, command).toBe("run");
    }
  });
});

describe("when bash would end a word, a line or a here-document elsewhere than the parse", () => {
  /** @scenario "A line is read where bash ends it" */
  it("asks when a here-document delimiter or a comment could hide the next line", () => {
    for (const command of [
      `cat <<"E'F"\nx\nE'F\ntouch marker`,
      `cat <<'E\\F'\nx\nE\\F\ntouch marker`,
      `cat <<"E\\F"\nx\nE\\F\ntouch marker`,
      `cat <<E$'x'\nx\nEx\ntouch marker\nE$x`,
      `cat <<E\u00a0F\nx\nE\u00a0F\ntouch marker`,
      `cat <<EOF\r\nx\nEOF\r\ntouch marker`,
      `cat <<EOF\nhello\nEO\\\nF\ntouch marker\nEOF`,
      `ls # it's\ntouch marker\n'`,
      `ls # <<EOF\ntouch marker\nEOF`,
      `echo "a" #"\ntouch marker\n"`,
      `# a note\ntouch marker`,
      `cat <<\\\nEOF\n$(touch marker)\nEOF`,
      `cat <<E\\\nOF\n$(touch marker)\nEOF`,
      `echo $[ #$(touch marker)]`,
      "echo $[ 1 #`touch marker`]",
      `echo $[1<<2]\ntouch marker\n2]`,
      `echo $\\\n(touch marker)`,
      `echo "$\\\n(touch marker)"`,
    ]) {
      expect(bash(command).kind, JSON.stringify(command)).toBe("ask");
    }
  });

  /** @scenario "A line is read where bash ends it" */
  it("still runs ordinary here-documents and continued lines", () => {
    for (const command of [
      `cat <<'EOF'\nhello\nEOF`,
      `cat <<"EOF"\nhello\nEOF\ngit status`,
      `cat <<-'EOF'\n\thello\n\tEOF`,
      "git log \\\n  --oneline -3",
    ]) {
      expect(bash(command).kind, JSON.stringify(command)).toBe("run");
    }
  });
});

describe("when a command is read against the plain grammar", () => {
  /** @scenario "A line is read where bash ends it" */
  it("asks for any form bash could read in another way, under a grant too", () => {
    for (const command of [
      "cat <<E''$(a)\nE\ntouch marker\nE''$(a)",
      "cat <<E$'x'\nx\nEx\ntouch marker",
      "cat <<<x\ntouch marker",
      'git log -S {"\\"",--output=f}',
      "echo a#b",
      "echo $HOME",
      "ls ~root",
      "git status; touch marker &",
      "(git status)",
    ]) {
      expect(bash(command).kind, JSON.stringify(command)).toBe("ask");
    }
    expect(bash("cat f <<<x\ntouch marker", { grants: ["cat f"] }).kind).toBe("ask");
  });

  /** @scenario "A line is read where bash ends it" */
  it("runs ordinary words, quotes, chains and quoted here-documents", () => {
    for (const command of [
      'git commit -m "Add tracing to the checkout flow"',
      "git log --oneline -3 && git diff HEAD~1 --stat",
      "ls src | wc -l",
      "printf '%s\\n' hello",
      "git show HEAD@{1}",
      "cat <<'EOF'\n$(date) `id` $HOME\nEOF",
    ]) {
      expect(bash(command).kind, JSON.stringify(command)).toBe("run");
    }
  });

  /** @scenario "A line is read where bash ends it" */
  it("asks at once for a line past the limits, after the refusals, and runs it in skip mode", () => {
    const { characters, parts, wildcards } = LINE_LIMITS;
    const over = `echo ${"a".repeat(characters - 4)}`;
    expect(over).toHaveLength(characters + 1);
    expect(bash(over, { skipPermissions: true })).toEqual({ kind: "run", answered: true });
    for (const options of [{}, { grants: ["echo *"] }]) {
      expect(bash(over, options)).toMatchObject({
        kind: "ask",
        summary: over,
        reason: expect.stringContaining("longer than the rules read"),
      });
    }
    expect(bash(`echo ${"a".repeat(characters - 5)}`)).toEqual({ kind: "run" });
    expect(bash(Array.from({ length: parts + 1 }, () => "ls").join(";")).kind).toBe("ask");
    expect(bash(Array.from({ length: parts }, () => "ls").join(";"))).toEqual({ kind: "run" });
    expect(bash(`ls ${"a* ".repeat(wildcards + 1)}`).kind).toBe("ask");
    expect(bash(`ls ${"a* ".repeat(wildcards)}`)).toEqual({ kind: "run" });
    expect(bash(`ls ${"'a*' ".repeat(wildcards + 1)}`).kind).toBe("ask");
    for (const head of ["sudo ls", "cat /etc/passwd"]) {
      for (const skipPermissions of [false, true]) {
        const line = `${head}; echo ${"a".repeat(20_000)}`;
        expect(bash(line, { skipPermissions }).kind, head).toBe("refuse");
      }
    }
    const fill = (unit: string) => unit.repeat(Math.ceil(20_000 / unit.length)).slice(0, 20_000);
    const started = Date.now();
    for (const line of [
      fill("ls;"),
      fill("cat a | "),
      `git diff -- ${fill("s/* ")}`,
      fill("cd s && git diff;"),
    ]) {
      expect(bash(line).kind).toBe("ask");
    }
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  /** @scenario "A word the shell fills in when it runs asks" */
  it("asks for a wildcard that could become an option, and runs one that cannot", () => {
    for (const command of [
      "sort *.txt",
      "sort -*",
      'git log ""*.ts',
      "git stash list -- *.ts",
      "tree -*",
    ]) {
      const decision = bash(command);
      expect(decision, command).toMatchObject({
        kind: "ask",
        reason: expect.stringContaining("wildcard"),
      });
    }
    for (const command of [
      "wc -l *.ts",
      "du -sh *.log",
      "ls *.py",
      "sort ./*.txt",
      "git log -- *.ts",
    ]) {
      expect(bash(command).kind, command).toBe("run");
    }
  });
});

describe("when a read-only command carries an option", () => {
  /** @scenario "A read-only command with an option that runs a program or writes asks" */
  it("runs only the options written for it, so a shortened long option asks", () => {
    for (const command of [
      "sort --compress-prog=./x a",
      "sort --out=f a",
      "file -f names",
      "file --files-from names",
      "tail --foll README.md",
      "printf -v x y",
      "head -n --follow README.md",
    ]) {
      const decision = bash(command);
      expect(decision.kind, command).toBe("ask");
    }
    for (const command of [
      "ls -la src",
      "head -n 5 README.md",
      "tail -20 README.md",
      "sort -u -k2,2 names.txt",
      "printf '- item value\\n'",
      "cut -d, -f1 names.csv",
    ]) {
      expect(bash(command).kind, command).toBe("run");
    }
  });
});

describe("when git is read the way git reads it", () => {
  /** @scenario "Setting a git config value asks and reading one runs" */
  it("reads git config options only up to the first operand", () => {
    for (const command of [
      "git config core.pager x --get",
      "git config core.pager x --list",
      "git config core.pager x -l",
    ]) {
      expect(bash(command).kind, command).toBe("ask");
    }
    expect(bash("git config --get core.pager").kind).toBe("run");
    expect(bash("git config core.pager").kind).toBe("run");
  });

  /** @scenario "A git option that is not named for its subcommand asks" */
  it("asks when a word read as a value could be an option for git", () => {
    for (const command of [
      "git shortlog -sn --output=f",
      "git stash list -m --output=f",
      "git stash show -m --output=f",
      "git log -pn --output=f",
      "git pull -rm --upload-pack=x",
      "git stash list -- --output=f",
      "git add -p",
      "git add -i",
      "git add -e",
      "git cat-file --filters HEAD:a",
      "git cat-file --textconv HEAD:a",
      "git pull --rebase=interactive",
      "git fetch --recurse-submodules",
    ]) {
      expect(bash(command).kind, command).toBe("ask");
    }
    for (const command of [
      "git shortlog -sn",
      "git stash list --format=%gd",
      "git commit --file=-",
    ]) {
      expect(bash(command).kind, command).toBe("run");
    }
  });

  /** @scenario "A path outside the folder is refused" */
  it("lets git commit -F read a file in the folder and turns down one outside it", () => {
    expect(bash("git commit -F msg.txt").kind).toBe("run");
    expect(bash("git commit -F /etc/passwd").kind).toBe("refuse");
    expect(bash("git commit -F/etc/passwd").kind).toBe("refuse");
    expect(bash("git commit --file=../notes").kind).toBe("refuse");
  });

  /** @scenario "A pattern grant covers exactly the segments the card named" */
  it("covers with a grant only the exact set of options it named", () => {
    const grants = ["git log --show-signature", "git push --force"];
    expect(bash("git log --show-signature", { grants })).toEqual({ kind: "run", answered: true });
    expect(bash("git log --show-signature --output=f", { grants }).kind).toBe("ask");
    expect(bash("git --exec-path=./x push --force origin main", { grants }).kind).toBe("ask");
  });

  /** @scenario "Writing under the git directory asks" */
  it("asks for git that names a path in the git directory", () => {
    for (const command of [
      "git mv f .git/hooks/x",
      "git mv -f d/config .git",
      "git mv f .GIT/x",
      "git mv f hooks-link/post-merge",
      "git mv f backup.git/hooks/post-receive",
    ]) {
      const decision = bash(command);
      expect(decision, command).toMatchObject({
        kind: "ask",
        reason: expect.stringContaining("git directory"),
      });
    }
  });

  /** @scenario "Git that runs without a card leaves the repository's hooks and layout alone" */
  it("reads every repository a fetch --multiple names", () => {
    expect(bash("git fetch --multiple origin ./backup").kind).toBe("ask");
    expect(bash("git fetch --multiple origin upstream").kind).toBe("run");
  });
});

describe("given a real folder holding a bare repository and a plain directory", () => {
  let root: string;

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "langy-policy-")));
    execFileSync("git", ["init", "-q", "--bare", path.join(root, "backup.git")]);
    fs.mkdirSync(path.join(root, "notes"));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  const onDisk = (call: LocalToolCall): PolicyDecision =>
    decide({ call, root, grants: new Set(), skipPermissions: false });

  /** @scenario "Writing under the git directory asks" */
  it("finds the bare repository and the directory on disk with the default checks", () => {
    const write = onDisk({
      tool: "local_write",
      params: { path: "backup.git/hooks/post-receive", content: "x" },
    });
    expect(write.kind).toBe("ask");
    expect(onDisk({ tool: "local_write", params: { path: "notes/a.md", content: "x" } })).toEqual({
      kind: "run",
    });
    expect(onDisk({ tool: "local_bash", params: { command: "git fetch notes" } }).kind).toBe("ask");
    expect(onDisk({ tool: "local_bash", params: { command: "git fetch origin" } }).kind).toBe(
      "run",
    );
  });
  /** @scenario "Writing under the git directory asks" */
  it("asks for a git mv onto the bare repository's own folder", () => {
    const decision = onDisk({
      tool: "local_bash",
      params: { command: "git mv -f d/config backup.git" },
    });
    expect(decision.kind).toBe("ask");
  });

  /** @scenario "A git option that is not named for its subcommand asks" */
  it("reads -F as a message file only where git reads it as an option", () => {
    fs.symlinkSync("/etc/hostname", path.join(root, "out"));
    const run = (command: string) => onDisk({ tool: "local_bash", params: { command } });
    expect(run("git commit --allow-empty -m -Fout").kind).not.toBe("refuse");
    expect(run("git commit --allow-empty -- -Fout").kind).not.toBe("refuse");
    expect(run("git commit -Fout").kind).toBe("refuse");
  });

  /** @scenario "A git option that is not named for its subcommand asks" */
  it("reads a commit message file through a link as the file it reaches", () => {
    fs.symlinkSync("/etc/hostname", path.join(root, "out"));
    const decision = onDisk({ tool: "local_bash", params: { command: "git commit -F out" } });
    expect(decision.kind).toBe("refuse");
  });
});

describe("when a line could be read in another way under a grant", () => {
  /** @scenario "A line is read where bash ends it" */
  it("reads 2>&1 as one redirect, so a grant does not cover a word after it", () => {
    expect(parseCommand("git push origin main 2>&1 --force").parts).toHaveLength(1);
    expect(parseCommand("git push origin main >&2 --force").parts).toHaveLength(1);
    // What a line split at the `&` would have granted covers none of these.
    const grants = ["git push", "1 *", "2 *"];
    for (const command of [
      "git push origin main 2>&1 --force",
      "git log 2>&1 --output=f",
      "cat a 2>&1 .env",
      "git status 2>&1x",
    ]) {
      expect(bash(command, { grants }).kind, command).not.toBe("run");
    }
    expect(bash("pnpm test 2>&1", { grants: ["pnpm test"] })).toEqual({
      kind: "run",
      answered: true,
    });
    expect(bash("git status 2>&1 | head -5")).toEqual({ kind: "run" });
  });

  /** @scenario "A git option that is not named for its subcommand asks" */
  it("names a force push to a folder apart from a force push, in the pattern and the reason", () => {
    const decision = bash("git push --force ./backup main");
    expect(decision).toMatchObject({
      kind: "ask",
      pattern: "git push --force to a folder",
      reason: expect.stringContaining("rewrites history"),
    });
    const reason = decision.kind === "ask" ? decision.reason : "";
    expect(reason).toContain("repository");
    expect(bash("git push --force ./backup main", { grants: ["git push --force"] }).kind).toBe(
      "ask",
    );
    expect(bash("git push --force origin main", { grants: ["git push --force"] })).toEqual({
      kind: "run",
      answered: true,
    });
  });
});

describe("when a line names several unusual things at once", () => {
  /** @scenario "A git option that is not named for its subcommand asks" */
  it("names the destructive form, the unnamed options and the folder in one grant", () => {
    const decision = bash("git push --force --receive-pack=x ./backup main");
    expect(decision).toMatchObject({
      kind: "ask",
      pattern: "git push --force --receive-pack to a folder",
    });
    const reason = decision.kind === "ask" ? decision.reason : "";
    for (const clause of ["not on the list", "rewrites history", "repository"]) {
      expect(reason, clause).toContain(clause);
    }
    for (const grant of [
      "git push --force",
      "git push --force --receive-pack",
      "git push --force to a folder",
    ]) {
      expect(
        bash("git push --force --receive-pack=x ./backup main", { grants: [grant] }).kind,
        grant,
      ).toBe("ask");
    }
  });
});

describe("when options are joined into one word", () => {
  /** @scenario "A git option that is not named for its subcommand asks" */
  it("runs a bundle only of listed flags, with a value letter only at its end", () => {
    for (const command of [
      'git commit -am "Add tracing"',
      "git status -uno",
      "git log -n5",
      "tree -dL 2",
      "sort -t, -k2 names.txt",
      "sort -k2nr a",
      "head -c1k a",
      "cut -dx -f1 a",
      "date -Iseconds",
      "du -BM src",
      "ls -la",
    ]) {
      expect(bash(command), command).toEqual({ kind: "run" });
    }
    for (const command of [
      'git commit -qma "Add tracing"',
      "tree -Ld 2",
      "tree -L2o out.txt",
      "sort -nro out names.txt",
      "ls -lwx",
    ]) {
      expect(bash(command).kind, command).toBe("ask");
    }
  });

  /** @scenario "A git option that is not named for its subcommand asks" */
  it("runs a --no- form only when it is itself on a list", () => {
    for (const command of [
      "git log --no-merges",
      "git commit --no-verify -m x",
      "git branch --no-merged main",
    ]) {
      expect(bash(command), command).toEqual({ kind: "run" });
    }
    for (const command of [
      "git commit --no-post-rewrite -m x",
      "git log --no-output",
      "sort --no-unique a",
    ]) {
      expect(bash(command).kind, command).toBe("ask");
    }
  });
});

describe("when an output copy runs into more characters", () => {
  /** @scenario "A line is read where bash ends it" */
  it("reads the whole word as the file it writes, and asks", () => {
    expect(bash("printf sample >&2/output.log").kind).toBe("ask");
    expect(bash("printf sample 2>&1x").kind).toBe("ask");
  });
});

describe("when git config takes a read mode back", () => {
  /** @scenario "Setting a git config value asks and reading one runs" */
  it("asks for every --no- form of a read mode", () => {
    for (const command of [
      "git config --get --no-get core.pager ./x",
      "git config --list --no-list core.fsmonitor x",
      "git config --get-all --no-get-all core.pager x",
      "git config --get-regexp --no-get-regexp core.pager x",
      "git config --get-urlmatch --no-get-urlmatch core.pager x",
    ]) {
      expect(bash(command).kind, command).toBe("ask");
    }
    expect(bash("git config --get core.pager")).toEqual({ kind: "run" });
  });
});

describe("when tree joins a letter to an option that takes a value", () => {
  /** @scenario "A read-only command with an option that runs a program or writes asks" */
  it("asks unless -L carries only digits and -P and -I take the next word", () => {
    for (const command of ["tree -L2o out.txt", "tree -Po a out.txt", "tree -Ia"]) {
      expect(bash(command).kind, command).toBe("ask");
    }
    for (const command of ["tree -L2", "tree -L 2", "tree -P '*.ts'", "tree -I node_modules"]) {
      expect(bash(command), command).toEqual({ kind: "run" });
    }
  });
});

describe("when permission checks are off", () => {
  /** @scenario "Git that runs without a card leaves the repository's hooks and layout alone" */
  it("treats every run as answered, a plain commit too", () => {
    expect(bash("git commit -m x", { skipPermissions: true })).toEqual({
      kind: "run",
      answered: true,
    });
    expect(bash("git commit -m x")).toEqual({ kind: "run" });
  });
});

describe("when an ordinary read names a usual path or a negative number", () => {
  /** @scenario "A read-only shell command runs at once" */
  it("runs brackets inside a path, letters outside ASCII and a number that starts with a dash", () => {
    for (const command of [
      "cat app/[id]/page.tsx",
      "cat é.txt",
      "head -n -1 a",
      "date -d '-1 day'",
      "tail -n -5 log.txt",
    ]) {
      expect(bash(command), command).toEqual({ kind: "run" });
    }
    expect(bash("git log -n -1").kind).toBe("ask");
  });
});

describe("when git commit reads its message from a file named by a bare word", () => {
  /** @scenario "A secret file asks even for a read" */
  it("judges the file as a path, for secret names and the folder", () => {
    for (const command of [
      "git commit -F secrets.yml",
      "git commit --file secrets.yml",
      "git commit --file=.env",
      "git commit -F.env",
    ]) {
      expect(bash(command).kind, command).toBe("ask");
    }
    expect(bash("git commit -F msg.txt")).toEqual({ kind: "run" });
    expect(bash("git commit -F - <<'EOF'\nx\nEOF")).toEqual({ kind: "run" });
  });
});
