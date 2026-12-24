/**
 * @see specs/langy/langy-local-permissions.feature
 */

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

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
    fs.rmSync(root, { recursive: true, force: true });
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
});
