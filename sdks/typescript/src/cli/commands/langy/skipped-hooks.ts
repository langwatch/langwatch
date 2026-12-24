/**
 * Names the repository hooks a command that ran without a card did not run.
 * Such a command runs git with `core.hooksPath=/dev/null` (ADR-129), so the
 * developer and Langy are told which installed hooks that left out.
 */

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import type { BashOutput } from "../../../agent/local-control-protocol";
import { commandEnvironment } from "./executor";
import { envCommandStart, parseCommand, readGitCommandLine } from "./policy";

const COMMIT_HOOKS = ["prepare-commit-msg", "commit-msg", "post-commit"];
const MERGE_HOOKS = ["pre-merge-commit", "prepare-commit-msg", "commit-msg", "post-merge"];
const REBASE_HOOKS = ["pre-rebase", "post-rewrite", "post-checkout"];
const REF_HOOK = "reference-transaction";
const INDEX_HOOK = "post-index-change";

/** The hooks each git subcommand that runs without a card can start, from githooks(5). */
export const GIT_HOOKS_BY_SUBCOMMAND: ReadonlyMap<string, readonly string[]> = new Map([
  ["commit", ["pre-commit", ...COMMIT_HOOKS, INDEX_HOOK, REF_HOOK]],
  ["merge", [...MERGE_HOOKS, REF_HOOK]],
  ["pull", [...MERGE_HOOKS, ...REBASE_HOOKS, REF_HOOK]],
  ["rebase", [...REBASE_HOOKS, ...COMMIT_HOOKS, REF_HOOK]],
  ["cherry-pick", [...COMMIT_HOOKS, REF_HOOK]],
  ["revert", [...COMMIT_HOOKS, REF_HOOK]],
  ["checkout", ["post-checkout", INDEX_HOOK, REF_HOOK]],
  ["switch", ["post-checkout", INDEX_HOOK, REF_HOOK]],
  ["worktree", ["post-checkout"]],
  ["push", ["pre-push", REF_HOOK]],
  ["gc", ["pre-auto-gc"]],
  ["fetch", [REF_HOOK]],
  ["branch", [REF_HOOK]],
  ["tag", [REF_HOOK]],
  ["update-ref", [REF_HOOK]],
  ["reset", [INDEX_HOOK, REF_HOOK]],
  ["stash", [INDEX_HOOK, REF_HOOK]],
  ["add", [INDEX_HOOK]],
  ["rm", [INDEX_HOOK]],
  ["mv", [INDEX_HOOK]],
  ["restore", [INDEX_HOOK]],
  ["remote", [REF_HOOK]],
]);

type LeftOut = readonly string[] | "all";

/** Per subcommand, the options with which it would not have run some hooks anyway. */
const HOOKS_AN_OPTION_LEAVES_OUT: ReadonlyMap<string, ReadonlyMap<string, LeftOut>> = new Map([
  [
    "commit",
    new Map<string, LeftOut>([
      ["-n", ["pre-commit", "commit-msg"]],
      ["--no-verify", ["pre-commit", "commit-msg"]],
      ["--dry-run", "all"],
    ]),
  ],
  ["merge", new Map<string, LeftOut>([["--no-verify", ["pre-merge-commit", "commit-msg"]]])],
  ["pull", new Map<string, LeftOut>([["--no-verify", ["pre-merge-commit", "commit-msg"]]])],
  ["push", new Map<string, LeftOut>([["--no-verify", ["pre-push"]]])],
]);

interface GitRun {
  folder: string;
  hooks: readonly string[];
}

/** Each git part of the command that can start a hook, with the folder git runs in. */
function gitRunsWithHooks({ command, root }: { command: string; root: string }): GitRun[] {
  const runs: GitRun[] = [];
  for (const part of parseCommand(command).parts) {
    const start = part.tokens[0] === "env" ? (envCommandStart(part.tokens) ?? 0) : 0;
    if (part.tokens[start] !== "git") continue;
    const { globals, subcommand, rest } = readGitCommandLine(part.tokens.slice(start + 1));
    if (subcommand === undefined) continue;
    const named = GIT_HOOKS_BY_SUBCOMMAND.get(subcommand);
    if (named === undefined) continue;
    const hooks = hooksItWouldRun({ subcommand, hooks: named, rest });
    if (hooks.length === 0) continue;
    const at = globals.lastIndexOf("-C");
    const folder = at >= 0 && globals[at + 1] ? path.resolve(root, globals[at + 1]!) : root;
    runs.push({ folder, hooks });
  }
  return runs;
}

/** The hooks left once the options that skip some of them are taken out. */
function hooksItWouldRun({
  subcommand,
  hooks,
  rest,
}: {
  subcommand: string;
  hooks: readonly string[];
  rest: string[];
}): readonly string[] {
  const options = HOOKS_AN_OPTION_LEAVES_OUT.get(subcommand);
  if (options === undefined) return hooks;
  let left = hooks;
  for (const word of rest) {
    const leftOut = options.get(word);
    if (leftOut === "all") return [];
    if (leftOut !== undefined) left = left.filter((hook) => !leftOut.includes(hook));
  }
  return left;
}

/** Husky keeps a stub for every hook in `.husky/_`; only one the team wrote beside it counts. */
function isWrittenHook({ directory, name }: { directory: string; name: string }): boolean {
  if (path.basename(directory) !== "_") return true;
  return fs.existsSync(path.join(path.dirname(directory), name));
}

/** The hooks installed for the repository at `folder`, read as the developer's own git does. */
function installedHooks(folder: string): ReadonlySet<string> {
  try {
    const hooksPath = execFileSync("git", ["rev-parse", "--git-path", "hooks"], {
      cwd: folder,
      env: commandEnvironment(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5_000,
    }).trim();
    const directory = path.resolve(folder, hooksPath);
    const names = fs.readdirSync(directory).filter((name) => {
      if (name.endsWith(".sample")) return false;
      const stat = fs.statSync(path.join(directory, name), { throwIfNoEntry: false });
      const executable = stat?.isFile() === true && (stat.mode & 0o111) !== 0;
      return executable && isWrittenHook({ directory, name });
    });
    return new Set(names);
  } catch {
    return new Set();
  }
}

/** The one sentence a command that ran without a card carries when it left installed hooks out. */
export function skippedHooksNotice({
  command,
  root,
}: {
  command: string;
  root: string;
}): string | null {
  const skipped = new Set<string>();
  for (const { folder, hooks } of gitRunsWithHooks({ command, root })) {
    const installed = installedHooks(folder);
    for (const hook of hooks) if (installed.has(hook)) skipped.add(hook);
  }
  if (skipped.size === 0) return null;
  return `Git ran without this repository's hooks (${[...skipped].join(", ")}), because the command ran without asking; run it yourself to run them.`;
}

/** The output Langy reads: the notice, when there is one, as the last line of stderr. */
export function withNotice({
  output,
  notice,
}: {
  output: BashOutput;
  notice: string | null;
}): BashOutput {
  if (notice === null) return output;
  const separator = output.stderr === "" || output.stderr.endsWith("\n") ? "" : "\n";
  return { ...output, stderr: `${output.stderr}${separator}${notice}\n` };
}
