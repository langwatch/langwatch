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
import {
  envCommandStart,
  GIT_SUBCOMMAND_OPTIONS,
  parseCommand,
  readGitCommandLine,
  readGitOptions,
} from "./policy";

const COMMIT_HOOKS = ["prepare-commit-msg", "commit-msg", "post-commit"];
const MERGE_HOOKS = ["pre-merge-commit", "prepare-commit-msg", "commit-msg", "post-merge"];
const REBASE_HOOKS = ["pre-rebase", "post-rewrite", "post-checkout"];
const REF_HOOK = "reference-transaction";
const INDEX_HOOK = "post-index-change";
const NO_COMMIT_CHECKS = ["pre-commit", "commit-msg", "pre-merge-commit"];

type LeftOut = readonly string[] | "all";

/** Which hooks one git subcommand can start, and the forms of it that start fewer or none. */
interface HookRule {
  hooks: readonly string[];
  /** Options with which it would not run some hooks anyway; `all` is every one. */
  leftOutBy?: Readonly<Record<string, LeftOut>>;
  /** The hooks run only when the first operand is one of these verbs. */
  verbs?: ReadonlySet<string>;
  /** The hooks run unless the first operand is one of these verbs; no verb changes. */
  readingVerbs?: ReadonlySet<string>;
  /** The hooks run only with one of these options. */
  onlyWith?: ReadonlySet<string>;
  /** A changing option, or enough operands (one unless named) with no listing option. */
  changing?: { options: ReadonlySet<string>; listing: ReadonlySet<string>; operands?: number };
}

const BRANCH_LISTING = new Set([
  "-l",
  "--list",
  "--show-current",
  "-a",
  "--all",
  "-r",
  "--remotes",
  "-v",
  "--verbose",
  "--contains",
  "--no-contains",
  "--merged",
  "--no-merged",
  "--points-at",
  "--format",
  "--sort",
  "--column",
]);

/** The hooks each git subcommand that runs without a card can start, from githooks(5). */
export const GIT_HOOK_RULES: ReadonlyMap<string, HookRule> = new Map<string, HookRule>([
  [
    "commit",
    {
      hooks: ["pre-commit", ...COMMIT_HOOKS, INDEX_HOOK, REF_HOOK],
      leftOutBy: {
        "-n": NO_COMMIT_CHECKS,
        "--no-verify": NO_COMMIT_CHECKS,
        "--dry-run": "all",
        "--short": "all",
        "--porcelain": "all",
        "--long": "all",
      },
    },
  ],
  ["merge", { hooks: [...MERGE_HOOKS, REF_HOOK], leftOutBy: { "--no-verify": NO_COMMIT_CHECKS } }],
  [
    "pull",
    {
      hooks: [...MERGE_HOOKS, ...REBASE_HOOKS, REF_HOOK],
      leftOutBy: { "--no-verify": NO_COMMIT_CHECKS, "--dry-run": "all" },
    },
  ],
  ["rebase", { hooks: [...REBASE_HOOKS, ...COMMIT_HOOKS, REF_HOOK] }],
  ["cherry-pick", { hooks: [...COMMIT_HOOKS, REF_HOOK] }],
  ["revert", { hooks: [...COMMIT_HOOKS, REF_HOOK] }],
  ["checkout", { hooks: ["post-checkout", INDEX_HOOK, REF_HOOK] }],
  ["switch", { hooks: ["post-checkout", INDEX_HOOK, REF_HOOK] }],
  ["worktree", { hooks: ["post-checkout"], verbs: new Set(["add"]) }],
  [
    "push",
    {
      hooks: ["pre-push", REF_HOOK],
      leftOutBy: { "--no-verify": ["pre-push"], "-n": [REF_HOOK], "--dry-run": [REF_HOOK] },
    },
  ],
  ["gc", { hooks: ["pre-auto-gc"], onlyWith: new Set(["--auto"]) }],
  ["fetch", { hooks: [REF_HOOK], leftOutBy: { "--dry-run": "all" } }],
  [
    "branch",
    {
      hooks: [REF_HOOK],
      changing: {
        options: new Set(["-d", "-D", "--delete", "-m", "-M", "--move", "-c", "-C", "--copy"]),
        listing: BRANCH_LISTING,
      },
    },
  ],
  [
    "tag",
    {
      hooks: [REF_HOOK],
      changing: {
        options: new Set(["-d", "--delete", "-a", "--annotate", "-s", "--sign", "-f", "--force"]),
        listing: new Set([...BRANCH_LISTING, "-n", "--verify"]),
      },
    },
  ],
  ["update-ref", { hooks: [REF_HOOK] }],
  ["reset", { hooks: [INDEX_HOOK, REF_HOOK] }],
  ["stash", { hooks: [INDEX_HOOK, REF_HOOK], readingVerbs: new Set(["list", "show"]) }],
  ["status", { hooks: [INDEX_HOOK] }],
  ["describe", { hooks: [INDEX_HOOK], onlyWith: new Set(["--dirty", "--broken"]) }],
  [
    "symbolic-ref",
    {
      hooks: [REF_HOOK],
      changing: {
        options: new Set(["-d", "--delete"]),
        listing: new Set(["--short", "-q", "--quiet"]),
        operands: 2,
      },
    },
  ],
  ["add", { hooks: [INDEX_HOOK] }],
  ["rm", { hooks: [INDEX_HOOK] }],
  ["mv", { hooks: [INDEX_HOOK] }],
  ["restore", { hooks: [INDEX_HOOK] }],
  [
    "remote",
    { hooks: [REF_HOOK], verbs: new Set(["add", "rename", "remove", "rm", "prune", "set-head"]) },
  ],
]);

/** Whether this form of the subcommand changes anything a hook watches. */
function formRunsHooks({
  rule,
  flags,
  operands,
}: {
  rule: HookRule;
  flags: string[];
  operands: string[];
}): boolean {
  const verb = operands[0];
  if (rule.verbs !== undefined) return verb !== undefined && rule.verbs.has(verb);
  if (rule.readingVerbs !== undefined && verb !== undefined && rule.readingVerbs.has(verb)) {
    return false;
  }
  if (rule.onlyWith !== undefined) return flags.some((flag) => rule.onlyWith!.has(flag));
  if (rule.changing === undefined) return true;
  const { options, listing, operands: needed = 1 } = rule.changing;
  if (flags.some((flag) => options.has(flag))) return true;
  return operands.length >= needed && !flags.some((flag) => listing.has(flag));
}

/** The hooks this form would run: the rule's, less those its options leave out. */
function hooksItWouldRun({ subcommand, rest }: { subcommand: string; rest: string[] }) {
  const rule = GIT_HOOK_RULES.get(subcommand);
  const options = GIT_SUBCOMMAND_OPTIONS.get(subcommand);
  if (rule === undefined || options === undefined) return [];
  const { unnamed, flags, operands } = readGitOptions({ rest, options });
  // A form read only in part, under a grant, names every hook the subcommand can start.
  if (unnamed !== null) return rule.hooks;
  if (!formRunsHooks({ rule, flags, operands })) return [];
  let left = rule.hooks;
  for (const flag of flags) {
    const leftOut = rule.leftOutBy?.[flag];
    if (leftOut === "all") return [];
    if (leftOut !== undefined) left = left.filter((hook) => !leftOut.includes(hook));
  }
  return left;
}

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
    const hooks = hooksItWouldRun({ subcommand, rest });
    if (hooks.length === 0) continue;
    const at = globals.lastIndexOf("-C");
    const folder = at >= 0 && globals[at + 1] ? path.resolve(root, globals[at + 1]!) : root;
    runs.push({ folder, hooks });
  }
  return runs;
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

/** The installed hooks the command's git would have started. */
export function skippedHooks({ command, root }: { command: string; root: string }): string[] {
  const skipped = new Set<string>();
  for (const { folder, hooks } of gitRunsWithHooks({ command, root })) {
    const installed = installedHooks(folder);
    for (const hook of hooks) if (installed.has(hook)) skipped.add(hook);
  }
  return [...skipped];
}

/** The one sentence a command that ran without a card carries when it left installed hooks out. */
export function hooksNotice(hooks: readonly string[]): string | null {
  if (hooks.length === 0) return null;
  return `Git ran without this repository's hooks (${hooks.join(", ")}), because the command ran without asking; run it yourself to run them.`;
}

/** The sentence for a command, from the hooks installed now. */
export function skippedHooksNotice({ command, root }: { command: string; root: string }) {
  return hooksNotice(skippedHooks({ command, root }));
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
