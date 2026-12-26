/**
 * @see specs/langy/langy-local-permissions.feature
 */

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { skippedHooksNotice } from "../skipped-hooks";

const git = ({ root, args }: { root: string; args: string[] }) =>
  execFileSync("git", ["-c", "core.hooksPath=", ...args], { cwd: root, stdio: "ignore" });

const hook = ({ file }: { file: string }) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
};

describe("given a repository with hooks installed", () => {
  let root: string;

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "langy-hooks-")));
    git({ root, args: ["init", "-q"] });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  });

  /** @scenario "A command without a card uses the machine's own programs" */
  it("never starts a git of the folder to read the hooks", () => {
    hook({ file: path.join(root, ".git", "hooks", "pre-commit") });
    const links = fs.mkdtempSync(path.join(os.tmpdir(), "langy-links-"));
    const marker = path.join(links, "started");
    fs.writeFileSync(path.join(root, "tool"), `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });
    fs.symlinkSync(path.join(root, "tool"), path.join(links, "git"));
    vi.stubEnv("PATH", `${links}${path.delimiter}${process.env.PATH}`);
    skippedHooksNotice({ command: "git commit -m tracing", root });
    expect(fs.existsSync(marker)).toBe(false);
    fs.rmSync(links, { recursive: true, force: true });
  });

  /** @scenario "A command that runs without a card says which repository hooks it left out" */
  it("names only the hooks a commit would have run", () => {
    hook({ file: path.join(root, ".git", "hooks", "pre-commit") });
    hook({ file: path.join(root, ".git", "hooks", "post-commit") });
    fs.writeFileSync(path.join(root, ".git", "hooks", "commit-msg.sample"), "", { mode: 0o755 });

    expect(skippedHooksNotice({ command: "git commit -m tracing", root })).toContain(
      "(pre-commit, post-commit)",
    );
    expect(skippedHooksNotice({ command: "git commit -n -m tracing", root })).toContain(
      "(post-commit)",
    );
    expect(skippedHooksNotice({ command: "git commit --dry-run", root })).toBeNull();
    expect(skippedHooksNotice({ command: "git status && git log", root })).toBeNull();
  });

  it("reads git -n as a dry run for push, which still runs pre-push", () => {
    hook({ file: path.join(root, ".git", "hooks", "pre-push") });

    expect(skippedHooksNotice({ command: "git push -n origin main", root })).toContain(
      "(pre-push)",
    );
    expect(skippedHooksNotice({ command: "git push --no-verify origin main", root })).toBeNull();
  });

  it("counts a husky stub only when the team wrote that hook", () => {
    git({ root, args: ["config", "core.hooksPath", ".husky/_"] });
    hook({ file: path.join(root, ".husky", "_", "pre-commit") });
    hook({ file: path.join(root, ".husky", "_", "post-checkout") });
    fs.writeFileSync(path.join(root, ".husky", "pre-commit"), "pnpm lint\n");

    expect(skippedHooksNotice({ command: "git switch -c tracing", root })).toBeNull();
    expect(skippedHooksNotice({ command: "git commit -m tracing", root })).toContain(
      "(pre-commit)",
    );
  });

  it("names the reference-transaction hook for a remote change", () => {
    hook({ file: path.join(root, ".git", "hooks", "reference-transaction") });

    expect(skippedHooksNotice({ command: "git remote rename origin upstream", root })).toContain(
      "(reference-transaction)",
    );
  });

  /** @scenario "A command that runs without a card says which repository hooks it left out" */
  it("reads an option's value and words after -- as values, not as options", () => {
    hook({ file: path.join(root, ".git", "hooks", "pre-commit") });

    for (const command of [
      "git commit --allow-empty -m --dry-run",
      "git commit --allow-empty --message=--dry-run",
      "git commit --allow-empty -m -n",
      "git commit -- --dry-run",
    ]) {
      expect(skippedHooksNotice({ command, root }), command).toContain("(pre-commit)");
    }
    expect(skippedHooksNotice({ command: "git commit -qn -m x", root })).toBeNull();
  });

  it("names the index hook for git status and git describe --dirty", () => {
    hook({ file: path.join(root, ".git", "hooks", "post-index-change") });

    expect(skippedHooksNotice({ command: "git status --short", root })).toContain(
      "(post-index-change)",
    );
    expect(skippedHooksNotice({ command: "git describe --dirty", root })).toContain(
      "(post-index-change)",
    );
    expect(skippedHooksNotice({ command: "git describe --tags", root })).toBeNull();
  });

  it("names the reference hook when symbolic-ref sets a ref, and for an option it cannot read", () => {
    hook({ file: path.join(root, ".git", "hooks", "reference-transaction") });

    expect(skippedHooksNotice({ command: "git symbolic-ref HEAD refs/heads/x", root })).toContain(
      "(reference-transaction)",
    );
    expect(skippedHooksNotice({ command: "git symbolic-ref --short HEAD", root })).toBeNull();
    expect(skippedHooksNotice({ command: "git branch --unknown feature", root })).toContain(
      "(reference-transaction)",
    );
  });

  it("leaves out forms that only list, and gc without --auto", () => {
    hook({ file: path.join(root, ".git", "hooks", "reference-transaction") });
    hook({ file: path.join(root, ".git", "hooks", "post-checkout") });
    hook({ file: path.join(root, ".git", "hooks", "post-index-change") });
    hook({ file: path.join(root, ".git", "hooks", "pre-auto-gc") });

    for (const command of [
      "git branch",
      "git branch --list",
      "git branch -a --contains main",
      "git tag",
      "git tag --list",
      "git tag -l v1",
      "git worktree list",
      "git stash list",
      "git remote -v",
      "git commit --short",
      "git gc",
    ]) {
      expect(skippedHooksNotice({ command, root }), command).toBeNull();
    }
    expect(skippedHooksNotice({ command: "git branch feature", root })).toContain(
      "(reference-transaction)",
    );
    expect(skippedHooksNotice({ command: "git tag v1", root })).toContain(
      "(reference-transaction)",
    );
    expect(skippedHooksNotice({ command: "git gc --auto", root })).toContain("(pre-auto-gc)");
  });

  it("names the hooks of the continue, amend, staged-restore and worktree forms", () => {
    for (const name of ["pre-commit", "post-rewrite", "post-checkout", "reference-transaction"]) {
      hook({ file: path.join(root, ".git", "hooks", name) });
    }

    expect(skippedHooksNotice({ command: "git merge --continue", root })).toContain("pre-commit");
    expect(skippedHooksNotice({ command: "git cherry-pick --continue", root })).toContain(
      "pre-commit",
    );
    expect(skippedHooksNotice({ command: "git revert --continue", root })).toContain("pre-commit");
    expect(skippedHooksNotice({ command: "git commit --amend --no-edit", root })).toContain(
      "post-rewrite",
    );
    expect(skippedHooksNotice({ command: "git restore --staged a", root })).toContain(
      "post-checkout",
    );
    expect(skippedHooksNotice({ command: "git worktree add -b x wt", root })).toContain(
      "reference-transaction",
    );
  });

  it("leaves out what --ff-only and rebase --no-verify never run, and names the merge and rebase hooks", () => {
    for (const name of ["pre-merge-commit", "commit-msg", "post-merge", "pre-rebase"]) {
      hook({ file: path.join(root, ".git", "hooks", name) });
    }

    expect(skippedHooksNotice({ command: "git merge feature", root })).toContain(
      "(pre-merge-commit, commit-msg, post-merge)",
    );
    expect(skippedHooksNotice({ command: "git merge --ff-only feature", root })).toContain(
      "(post-merge)",
    );
    expect(skippedHooksNotice({ command: "git rebase main", root })).toContain("pre-rebase");
    expect(skippedHooksNotice({ command: "git rebase --no-verify main", root })).not.toContain(
      "pre-rebase",
    );
  });

  it("names the index hook of the forms that rewrite the index, and post-commit of a resumed merge", () => {
    for (const name of ["post-index-change", "post-commit"]) {
      hook({ file: path.join(root, ".git", "hooks", name) });
    }
    for (const command of [
      "git merge feature",
      "git cherry-pick abc123",
      "git revert abc123",
      "git rebase main",
      "git pull",
      "git worktree add ../w",
    ]) {
      expect(skippedHooksNotice({ command, root }), command).toContain("post-index-change");
    }
    expect(skippedHooksNotice({ command: "git merge --continue", root })).toContain("post-commit");
    expect(skippedHooksNotice({ command: "git pull --rebase", root })).toContain("post-commit");
    const noRebase = skippedHooksNotice({ command: "git pull --no-rebase", root }) ?? "";
    expect(noRebase).toContain("post-index-change");
    expect(noRebase).not.toContain("post-commit");
    const noCheckout = skippedHooksNotice({ command: "git worktree add --no-checkout ../w", root });
    expect(noCheckout ?? "").not.toContain("post-index-change");
  });

  it("reads the hooks of git -C and of git run through env", () => {
    fs.mkdirSync(path.join(root, "sub"));
    git({ root: path.join(root, "sub"), args: ["init", "-q"] });
    hook({ file: path.join(root, "sub", ".git", "hooks", "pre-commit") });

    expect(skippedHooksNotice({ command: "git commit -m x", root })).toBeNull();
    expect(skippedHooksNotice({ command: "git -C sub commit -m x", root })).toContain("pre-commit");
    expect(skippedHooksNotice({ command: "env LANG=C git -C sub commit -m x", root })).toContain(
      "pre-commit",
    );
  });

  it("says a checkout earlier in the command may have brought in hooks kept in the working tree", () => {
    git({ root, args: ["config", "core.hooksPath", ".githooks"] });
    fs.mkdirSync(path.join(root, ".githooks"));

    expect(
      skippedHooksNotice({ command: "git checkout -q with-hooks && git commit -qm x", root }),
    ).toContain("a checkout earlier in it may have brought some in");
    expect(skippedHooksNotice({ command: "git commit -qm x", root })).toBeNull();
  });

  /** @scenario "A command that runs without a card says which repository hooks it left out" */
  it("names every hook a rebase runs", () => {
    for (const name of ["pre-rebase", "post-rewrite", "post-checkout"]) {
      hook({ file: path.join(root, ".git", "hooks", name) });
    }

    expect(skippedHooksNotice({ command: "git rebase main", root })).toContain(
      "(pre-rebase, post-rewrite, post-checkout)",
    );
  });

  /** @scenario "A command without a card uses the machine's own programs" */
  it("asks the machine's own git, never a git the folder puts on the PATH", () => {
    hook({ file: path.join(root, ".git", "hooks", "pre-commit") });
    const bin = path.join(root, "node_modules", ".bin");
    fs.mkdirSync(bin, { recursive: true });
    const marker = path.join(root, "ran-folder-git");
    fs.writeFileSync(path.join(bin, "git"), `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });
    vi.stubEnv("PATH", `${bin}${path.delimiter}${process.env.PATH}`);

    expect(skippedHooksNotice({ command: "git commit -m x", root })).toContain("(pre-commit)");
    expect(fs.existsSync(marker)).toBe(false);
  });

  it("says the settings it read are the ones Langy set", () => {
    expect(skippedHooksNotice({ command: "git config --get core.hooksPath", root })).toContain(
      "set by Langy",
    );
    expect(skippedHooksNotice({ command: "git rev-parse --git-path hooks", root })).toContain(
      "set by Langy",
    );
    expect(skippedHooksNotice({ command: "git rev-parse HEAD", root })).toBeNull();
  });
});
