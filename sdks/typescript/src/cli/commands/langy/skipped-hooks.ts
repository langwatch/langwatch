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
import { pathOutsideFolder, programOutsideFolder } from "./folder-programs";
import {
  envCommandStart,
  gitOptionsFor,
  parseCommand,
  readGitCommandLine,
  readGitOptions,
  gitKeepsTheFiles,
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
  /** Options with which it runs more hooks than its plain form. */
  addedBy?: Readonly<Record<string, readonly string[]>>;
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
      addedBy: { "--amend": ["post-rewrite"] },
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
  [
    "merge",
    {
      hooks: [...MERGE_HOOKS, INDEX_HOOK, REF_HOOK],
      addedBy: { "--continue": ["pre-commit", "post-commit"] },
      leftOutBy: {
        "--no-verify": NO_COMMIT_CHECKS,
        "--ff-only": ["pre-merge-commit", "prepare-commit-msg", "commit-msg"],
      },
    },
  ],
  [
    "pull",
    {
      hooks: [...MERGE_HOOKS, ...REBASE_HOOKS, "post-commit", INDEX_HOOK, REF_HOOK],
      leftOutBy: {
        "--no-verify": NO_COMMIT_CHECKS,
        "--dry-run": "all",
        "--no-rebase": ["post-commit"],
      },
    },
  ],
  [
    "rebase",
    {
      hooks: [...REBASE_HOOKS, ...COMMIT_HOOKS, INDEX_HOOK, REF_HOOK],
      leftOutBy: { "--no-verify": ["pre-rebase"] },
    },
  ],
  [
    "cherry-pick",
    { hooks: [...COMMIT_HOOKS, INDEX_HOOK, REF_HOOK], addedBy: { "--continue": ["pre-commit"] } },
  ],
  [
    "revert",
    { hooks: [...COMMIT_HOOKS, INDEX_HOOK, REF_HOOK], addedBy: { "--continue": ["pre-commit"] } },
  ],
  ["checkout", { hooks: ["post-checkout", INDEX_HOOK, REF_HOOK] }],
  ["switch", { hooks: ["post-checkout", INDEX_HOOK, REF_HOOK] }],
  [
    "worktree",
    {
      hooks: ["post-checkout", INDEX_HOOK, REF_HOOK],
      verbs: new Set(["add"]),
      leftOutBy: { "--no-checkout": ["post-checkout", INDEX_HOOK] },
    },
  ],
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
  [
    "restore",
    { hooks: [INDEX_HOOK], addedBy: { "--staged": ["post-checkout"], "-S": ["post-checkout"] } },
  ],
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
  const read = gitOptionsFor({ subcommand, rest });
  if (rule === undefined || read === undefined) return [];
  const { unnamed, flags, operands } = readGitOptions(read);
  // A form read only in part, under a grant, names every hook the subcommand can start.
  if (unnamed !== null) return rule.hooks;
  if (!formRunsHooks({ rule, flags, operands })) return [];
  let left = [...rule.hooks, ...flags.flatMap((flag) => rule.addedBy?.[flag] ?? [])];
  for (const flag of flags) {
    const leftOut = rule.leftOutBy?.[flag];
    if (leftOut === "all") return [];
    if (leftOut !== undefined) left = left.filter((hook) => !leftOut.includes(hook));
  }
  return left;
}

interface GitRun {
  folder: string;
  subcommand: string;
  rest: string[];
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
    const at = globals.lastIndexOf("-C");
    const folder = at >= 0 && globals[at + 1] ? path.resolve(root, globals[at + 1]!) : root;
    runs.push({ folder, subcommand, rest, hooks: hooksItWouldRun({ subcommand, rest }) });
  }
  return runs;
}

/** Husky keeps a stub for every hook in `.husky/_`; only one the team wrote beside it counts. */
function isWrittenHook({ directory, name }: { directory: string; name: string }): boolean {
  if (path.basename(directory) !== "_") return true;
  return fs.existsSync(path.join(path.dirname(directory), name));
}

/** The hooks folder git reads for `folder`, as the developer's own git does, and where it sits. */
function hooksFolder({
  folder,
  root,
}: {
  folder: string;
  root: string;
}): { directory: string; inWorkingTree: boolean } | null {
  const environment = commandEnvironment();
  environment.PATH = pathOutsideFolder({ value: environment.PATH, root });
  // The real file of the git a command finds, never a program of the folder.
  const git = programOutsideFolder({ name: "git", root });
  if (git === null) return null;
  try {
    const [hooksPath = "", gitDir = ""] = execFileSync(
      git,
      ["rev-parse", "--git-path", "hooks", "--git-dir"],
      {
        cwd: folder,
        env: environment,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 5_000,
      },
    )
      .trim()
      .split("\n");
    const directory = path.resolve(folder, hooksPath);
    const gitDirectory = path.resolve(folder, gitDir);
    const inGitDirectory = directory.startsWith(`${gitDirectory}${path.sep}`);
    return { directory, inWorkingTree: !inGitDirectory && directory !== "/dev/null" };
  } catch {
    return null;
  }
}

/** The hooks installed in a hooks folder: executable files, samples left out. */
function installedHooks(directory: string): ReadonlySet<string> {
  try {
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

/** What a command that ran without a card left out, and what it read of Langy's own settings. */
export interface SkippedHooks {
  hooks: string[];
  /** A checkout earlier in the command could have brought in hooks kept in the working tree. */
  mayHaveMore: boolean;
  /** It read git config or the hooks path, which show the settings Langy sets. */
  readsSettings: boolean;
}

/** The installed hooks the command's git would have started. */
export function skippedHooks({ command, root }: { command: string; root: string }): SkippedHooks {
  const runs = gitRunsWithHooks({ command, root });
  const skipped = new Set<string>();
  let mayHaveMore = false;
  runs.forEach((run, index) => {
    if (run.hooks.length === 0) return;
    const found = hooksFolder({ folder: run.folder, root });
    if (found === null) return;
    const installed = installedHooks(found.directory);
    for (const hook of run.hooks) if (installed.has(hook)) skipped.add(hook);
    const checkoutBefore = runs.slice(0, index).some((earlier) => !gitKeepsTheFiles(earlier));
    if (checkoutBefore && found.inWorkingTree) mayHaveMore = true;
  });
  const readsSettings = runs.some(
    ({ subcommand, rest }) =>
      subcommand === "config" || (subcommand === "rev-parse" && rest.includes("--git-path")),
  );
  return { hooks: [...skipped], mayHaveMore, readsSettings };
}

const SETTINGS_SENTENCE =
  "Git ran with core.hooksPath=/dev/null, safe.bareRepository=explicit, protocol.ext.allow=never and protocol.file.allow=never set by Langy, because the command ran without asking; they are not the repository's own settings.";

/** The sentences a command that ran without a card carries, or null when it has none. */
export function hooksNotice({ hooks, mayHaveMore, readsSettings }: SkippedHooks): string | null {
  const sentences: string[] = [];
  if (hooks.length > 0) {
    const more = mayHaveMore ? "; a checkout earlier in it may have brought in more" : "";
    sentences.push(
      `Git ran without this repository's hooks (${hooks.join(", ")}), because the command ran without asking${more}; run it yourself to run them.`,
    );
  } else if (mayHaveMore) {
    sentences.push(
      "Git ran without this repository's hooks, because the command ran without asking, and a checkout earlier in it may have brought some in; run it yourself to run them.",
    );
  }
  if (readsSettings) sentences.push(SETTINGS_SENTENCE);
  return sentences.length === 0 ? null : sentences.join(" ");
}

/** Two readings of the same command, before and after it ran, as one. */
export function mergeSkippedHooks(first: SkippedHooks, second: SkippedHooks): SkippedHooks {
  return {
    hooks: [...new Set([...first.hooks, ...second.hooks])],
    mayHaveMore: first.mayHaveMore || second.mayHaveMore,
    readsSettings: first.readsSettings || second.readsSettings,
  };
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
