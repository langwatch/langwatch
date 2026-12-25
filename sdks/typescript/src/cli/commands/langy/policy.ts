/**
 * What Langy may run in the shared folder, decided here and nowhere else.
 * The CLI is the trust boundary; the command is parsed, never trusted from
 * what the model says about it. See dev/docs/adr/129-langy-local-control.md.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import type {
  CommandSegment,
  LocalCallErrorCode,
  LocalToolCall,
} from "../../../agent/local-control-protocol";
import { gitFindsWorkTree } from "./executor";
import { folderAnswers, type FolderAnswers } from "./folder-programs";
import { isPlainCommand, outputCopyAt } from "./plain-command";

/** What the CLI does with one call. */
export type PolicyDecision =
  /** `answered`: a grant or skip mode stands for the developer's answer, so git runs as theirs. */
  | { kind: "run"; answered?: boolean }
  | {
      kind: "ask";
      summary: string;
      /** The pattern the first segment that is not read-only would grant. */
      pattern: string;
      /** Every pattern an "allow this pattern" answer covers. */
      patterns: string[];
      reason: string;
      /** Set for a command: every segment of the chain, in the order it runs. */
      segments?: CommandSegment[];
    }
  | { kind: "refuse"; code: LocalCallErrorCode; message: string };

export interface PolicyInput {
  call: LocalToolCall;
  /** The resolved real path of the shared folder. */
  root: string;
  /** The patterns the user allowed for this session. */
  grants: ReadonlySet<string>;
  skipPermissions: boolean;
  /**
   * How a path becomes its real path. The default resolves the deepest part
   * that exists, so a file that is about to be written still resolves through
   * the symlinks of its parents. Tests pass their own table.
   */
  realpath?: (target: string) => string;
  /** Whether a path is a directory, for a git repository named by a bare word. */
  isDirectory?: (target: string) => boolean;
  /** Whether a path is a plain file, for the two operands `diff` runs on. */
  isFile?: (target: string) => boolean;
  /** Whether git finds a repository from a folder; null when it cannot be told. */
  isGitRepository?: (folder: string) => boolean | null;
  /** Whether a directory is a git directory (HEAD, objects, refs), for a write inside one. */
  isGitDirectory?: (directory: string) => boolean;
  /** What the folder can stand in for. The default reads the disk. */
  folder?: FolderAnswers;
  /** The user's home directory, for a path written with a leading tilde. */
  homedir?: string;
}

/**
 * Commands that only read. Fixed, and short on purpose: a command that is not
 * here asks, which costs one card, while a command that is here by mistake
 * costs the user their machine.
 */
export const READ_ONLY_COMMANDS: ReadonlySet<string> = new Set([
  "ls",
  "cat",
  "head",
  "tail",
  "wc",
  "stat",
  "file",
  "tree",
  "pwd",
  "which",
  "echo",
  "printf",
  "env",
  "printenv",
  "date",
  "uname",
  "id",
  "whoami",
  "du",
  "df",
  "realpath",
  "dirname",
  "basename",
  "sort",
  "uniq",
  "cut",
  "tr",
  "diff",
  "cmp",
  "true",
  "false",
]);

/** The git subcommands that only read the repository. */
export const READ_ONLY_GIT_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "status",
  "log",
  "diff",
  "show",
  "branch",
  "ls-files",
  "blame",
  "remote",
  "rev-parse",
  "rev-list",
  "describe",
  "tag",
  "cat-file",
  "ls-tree",
  "show-ref",
  "for-each-ref",
  "merge-base",
  "name-rev",
  "shortlog",
  "check-ignore",
  // Every form that sets a value asks in `gitAskingForm` first.
  "config",
]);

/**
 * Git subcommands whose operands decide what they do — e.g. `git branch`
 * lists but `git branch new-name` creates. Each reads in its bare form when
 * `bare` is true, and with the verbs named here; every other operand asks.
 */
const GIT_OPERAND_RULES: ReadonlyMap<
  string,
  { bare: boolean; verbs: ReadonlySet<string>; lists?: boolean; refs?: number }
> = new Map([
  ["branch", { bare: true, verbs: new Set<string>(), lists: true }],
  ["tag", { bare: true, verbs: new Set<string>(), lists: true }],
  ["remote", { bare: true, verbs: new Set(["get-url"]) }],
  ["worktree", { bare: false, verbs: new Set(["list"]) }],
  ["symbolic-ref", { bare: false, verbs: new Set<string>(), refs: 1 }],
]);

/**
 * The options that make `git branch` and `git tag` list.
 * With one of these the operands are patterns and references rather than
 * the name of something to write, e.g. `git branch --list "langy/*"`.
 */
const GIT_LIST_OPTIONS: ReadonlySet<string> = new Set([
  "--list",
  "-l",
  "--show-current",
  "--contains",
  "--no-contains",
  "--merged",
  "--no-merged",
  "--points-at",
  "--sort",
  "--format",
]);

/**
 * `git branch`, `git tag` and `git remote` read with no arguments and write
 * with these. A flag or a verb from this set takes the part out of the
 * read-only class.
 */
const GIT_WRITE_ARGUMENTS: ReadonlySet<string> = new Set([
  "-d",
  "-D",
  "-f",
  "-m",
  "-M",
  "--delete",
  "--force",
  "--move",
  "--set-upstream",
  "add",
  "rm",
  "remove",
  "rename",
  "prune",
  "set-url",
  "set-head",
  "set-branches",
  "--unset",
  "--unset-all",
  "--add",
  "--replace-all",
  "--edit",
  "-e",
  "--remove-section",
  "--rename-section",
]);

/**
 * The git subcommands that run with no card although they are not read-only:
 * the ordinary writes, and the reads that reach a remote. The forms that throw
 * work away still ask — `gitDestructiveForm` parses those out.
 */
export const ALLOWED_GIT_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "add",
  "branch",
  "checkout",
  "cherry-pick",
  "clean",
  "commit",
  "fetch",
  "gc",
  "init",
  "ls-remote",
  "merge",
  "pull",
  "push",
  "rebase",
  "reflog",
  "remote",
  "reset",
  "restore",
  "revert",
  "rm",
  "stash",
  "switch",
  "tag",
  "update-ref",
  "worktree",
]);

// ---------------------------------------------------------------------------
// The options each git subcommand runs with
// ---------------------------------------------------------------------------

/** The kinds of option a git subcommand names, each read from the spec in `gitOptions`. */
type GitOptionKind =
  | "long"
  | "exact"
  | "longWithValue"
  | "short"
  | "shortWithValue"
  | "shortAttached";

/**
 * The options one git subcommand runs with, no card asked, by kind (see
 * `gitOptionKind`). Short options are held by their letter.
 */
type GitOptionSet = Record<GitOptionKind, ReadonlySet<string>> & {
  /** A bare count such as `-5` limits a listing. */
  counts: boolean;
  /** A value joined to a short option runs only with no letter in it (`tree -L2o` is `-o`). */
  noLetterInValue: boolean;
};

/** The kind one word of an option spec is, and the name it adds. */
function gitOptionKind(word: string): { kind: GitOptionKind; name: string } {
  if (/^-\w\?$/.test(word)) return { kind: "shortAttached", name: word[1]! };
  if (word.endsWith("!") || /=./.test(word)) return { kind: "exact", name: word.replace(/!$/, "") };
  const takesValue = word.endsWith("=");
  const name = takesValue ? word.slice(0, -1) : word;
  if (name.startsWith("--")) return { kind: takesValue ? "longWithValue" : "long", name };
  return { kind: takesValue ? "shortWithValue" : "short", name: name.slice(1) };
}

/**
 * Reads `"--stat --format= -n= -u? --no-verify --rebase!"`: `=` takes a value, `?`
 * an attached one, and `!` or a written value runs only as written. Any other
 * option asks, a `--no-` form included unless it is written here itself.
 */
function gitOptions(
  spec: string,
  { counts = false, noLetterInValue = false }: { counts?: boolean; noLetterInValue?: boolean } = {},
): GitOptionSet {
  const kinds: Record<GitOptionKind, Set<string>> = {
    long: new Set(),
    exact: new Set(),
    longWithValue: new Set(),
    short: new Set(),
    shortWithValue: new Set(),
    shortAttached: new Set(),
  };
  for (const word of spec.split(/\s+/).filter((entry) => entry !== "")) {
    const { kind, name } = gitOptionKind(word);
    kinds[kind].add(name);
  }
  return { ...kinds, counts, noLetterInValue };
}

const GIT_DIFF_OPTIONS = `--stat --shortstat --numstat --dirstat --summary --name-only --name-status
  --patch -p -u --no-patch -s --raw --patch-with-stat --patch-with-raw --compact-summary --color
  --color-words --color-moved --word-diff --word-diff-regex= --unified -U? --minimal --patience
  --histogram --diff-algorithm= --anchored= --ignore-all-space -w --ignore-space-change -b
  --ignore-space-at-eol --ignore-cr-at-eol --ignore-blank-lines --ignore-matching-lines= -I=
  --function-context -W --inter-hunk-context= --exit-code --quiet --relative --text -a --binary
  --full-index --abbrev --find-renames -M? --find-copies --find-copies-harder --break-rewrites -B?
  --irreversible-delete -D --renames --rename-empty --no-ext-diff --no-textconv --diff-filter= -R --src-prefix= --dst-prefix=
  --prefix --default-prefix --line-prefix= --submodule --ignore-submodules --check
  --ws-error-highlight= -z --merge-base --cached --staged --indent-heuristic
  --stat-width= --stat-name-width= --stat-count= --stat-graph-width= -l= --pickaxe-all
  --pickaxe-regex -S= -G= --find-object= --full-diff`;

const GIT_LOG_OPTIONS = `${GIT_DIFF_OPTIONS} --oneline --format= --pretty --graph --decorate
  --decorate-refs= --decorate-refs-exclude= --source --all --branches --tags --remotes --glob=
  --exclude= -n= --max-count= --skip= --since= --after= --until= --before= --author= --committer=
  --grep= --all-match --invert-grep -i --regexp-ignore-case --basic-regexp --extended-regexp -E
  --fixed-strings -F --perl-regexp --merges --min-parents= --max-parents= --first-parent
  --exclude-first-parent-only --not --reverse --date= --relative-date --abbrev-commit --follow -L=
  --left-right --cherry-pick --cherry-mark --cherry --boundary --ancestry-path
  --simplify-by-decoration --simplify-merges --full-history --dense --sparse --topo-order
  --date-order --author-date-order --walk --do-walk --walk-reflogs -g --mailmap --use-mailmap
  --encoding= --expand-tabs --notes --show-notes --show-linear-break --parents --children
  --log-size --clear-decorations --count --objects --timestamp --header -m --cc -c --dd
  --diff-merges= --remerge-diff --show-pulls -t --root`;

const GIT_FETCH_OPTIONS = `--all --prune -p --prune-tags --tags -t --depth= --deepen=
  --shallow-since= --shallow-exclude= --unshallow --update-shallow --dry-run -n -q --quiet -v
  --verbose --progress -f --force --append -a --multiple --atomic --set-upstream -j= --jobs=
  --refetch --recurse-submodules=no --no-recurse-submodules --filter= --negotiation-tip= --show-forced-updates
  --write-fetch-head --porcelain -k --keep --refmap= -4 --ipv4 -6 --ipv6`;

const GIT_MERGE_OPTIONS = `--ff --ff-only --squash --commit -m= --message= --no-edit --abort --continue
  --quit --allow-unrelated-histories -X= --strategy-option= --stat -n --log --signoff --verify -q
  --quiet -v --verbose --progress --autostash --rerere-autoupdate --into-name= --overwrite-ignore`;

const GIT_PICK_OPTIONS = `-n --no-commit -x -m= --mainline= -s --signoff --continue --abort --skip
  --quit --ff --allow-empty --allow-empty-message --keep-redundant-commits --empty= -X=
  --strategy-option= --rerere-autoupdate --no-edit --reference`;

/**
 * Per git subcommand, the options that run with no card. An option written
 * nowhere here asks, and so does git's own unique-prefix abbreviation of one.
 */
export const GIT_SUBCOMMAND_OPTIONS: ReadonlyMap<string, GitOptionSet> = new Map([
  [
    "status",
    gitOptions(`-s --short -b --branch --porcelain --long -v --verbose -u?
    --untracked-files --ignored --ignore-submodules -z --null --column --ahead-behind --renames
    --find-renames -M? --show-stash`),
  ],
  ["log", gitOptions(GIT_LOG_OPTIONS, { counts: true })],
  [
    "shortlog",
    gitOptions(
      `${GIT_LOG_OPTIONS.replace(" -n= ", " -n ")} --numbered -s --summary -e --email
    --group= -w`,
      { counts: true },
    ),
  ],
  [
    "rev-list",
    gitOptions(
      `${GIT_LOG_OPTIONS} --quiet --disk-usage --in-commit-order
    --object-names --max-age= --min-age=`,
      { counts: true },
    ),
  ],
  ["show", gitOptions(GIT_LOG_OPTIONS, { counts: true })],
  ["diff", gitOptions(GIT_DIFF_OPTIONS)],
  [
    "blame",
    gitOptions(`-L= -l -t -s -e -w -M -f -n -p -c --porcelain --line-porcelain
    --incremental --root --show-stats --date= --abbrev --show-name --show-number --show-email
    --since= --reverse --first-parent --ignore-rev= --color-lines --color-by-age --progress`),
  ],
  [
    "ls-files",
    gitOptions(`-c --cached -d --deleted -m --modified -o --others -i --ignored -s
    --stage -u --unmerged -k --killed -z -t -v -f --full-name --exclude-standard --exclude= -x=
    --directory --empty-directory --error-unmatch --abbrev --debug --eol --deduplicate
    --recurse-submodules --format= --sparse`),
  ],
  [
    "rev-parse",
    gitOptions(`--abbrev-ref --short --verify -q --quiet --show-toplevel --show-cdup
    --show-prefix --is-inside-work-tree --is-inside-git-dir --is-bare-repository
    --is-shallow-repository --symbolic --symbolic-full-name --git-common-dir --git-path=
    --absolute-git-dir --show-superproject-working-tree --local-env-vars --all --branches --tags
    --remotes --glob= --exclude= --sq --default= --revs-only --revs --flags --path-format=
    --show-object-format --show-ref-format --since= --until= --disambiguate= --end-of-options`),
  ],
  [
    "describe",
    gitOptions(`--tags --all --abbrev --long --always --dirty --broken --match=
    --exclude= --contains --first-parent --exact-match --candidates= --debug`),
  ],
  [
    "branch",
    gitOptions(`-a --all -r --remotes -v --verbose -l --list --show-current --contains
    --merged --no-contains --no-merged --points-at= --sort= --format= --color --column --abbrev -i --ignore-case
    --omit-empty -d --delete -D -m --move -M -c --copy -f --force -u= --set-upstream-to=
    --unset-upstream -t --track --create-reflog -q --quiet`),
  ],
  [
    "tag",
    gitOptions(`-l --list -n? --sort= --format= --contains --merged --no-contains --no-merged --points-at= --column
    --color -i --ignore-case -d --delete -a --annotate -m= --message= -f --force --cleanup=
    --create-reflog --omit-empty`),
  ],
  [
    "remote",
    gitOptions(`-v --verbose -f -t= -m= --tags --push --add --delete --all -n
    --dry-run -p --prune`),
  ],
  [
    "cat-file",
    gitOptions(`-t -s -p -e --batch --batch-check --batch-all-objects
    --batch-command --follow-symlinks --buffer --unordered -Z --use-mailmap --allow-unknown-type`),
  ],
  [
    "ls-tree",
    gitOptions(`-d -r -t -l --long -z --name-only --name-status --object-only
    --full-name --full-tree --abbrev --format=`),
  ],
  [
    "show-ref",
    gitOptions(`--head --heads --tags --branches -d --dereference -s --hash --verify
    --abbrev -q --quiet --exists --exclude-existing`),
  ],
  [
    "for-each-ref",
    gitOptions(`--count= --sort= --format= --color --shell --perl --python --tcl
    --points-at= --merged --contains --ignore-case --omit-empty --exclude= --include-root-refs`),
  ],
  ["merge-base", gitOptions("-a --all --octopus --independent --is-ancestor --fork-point")],
  [
    "name-rev",
    gitOptions(`--tags --refs= --exclude= --all --annotate-stdin --name-only
    --undefined --always`),
  ],
  ["check-ignore", gitOptions("-q --quiet -v --verbose -z -n --non-matching --index")],
  [
    "worktree",
    gitOptions(`--porcelain -z -v --verbose --expire= -b= -B= --detach --checkout
    --lock --reason= --orphan --track --guess-remote -f --force -n --dry-run -q --quiet`),
  ],
  ["symbolic-ref", gitOptions("--short -q --quiet -d --delete -m= --recurse")],
  [
    "config",
    gitOptions(`--get --get-all --get-regexp --get-urlmatch --list -l --show-origin
    --show-scope --name-only -z --null --type= --bool --int --bool-or-int --path --expiry-date
    --default= --local --worktree --global --system --includes --add --unset --unset-all
    --replace-all --rename-section --remove-section`),
  ],
  [
    "add",
    gitOptions(`-A --all -u --update -N --intent-to-add -n --dry-run -v
    --verbose --ignore-errors --ignore-missing --ignore-removal --sparse --chmod=`),
  ],
  [
    "commit",
    gitOptions(`-m= --message= -a --all -s --signoff --amend --no-edit --allow-empty
    --allow-empty-message -q --quiet -v --verbose --author= --date= -n --verify --no-gpg-sign
    --only -o --include -i --fixup= --squash= --reset-author --dry-run --short --porcelain
    --long -z --null --status -u? --untracked-files --cleanup= --trailer= -F= --file=`),
  ],
  [
    "checkout",
    gitOptions(`-b= -B= -t --track --detach -q --quiet --orphan= -m --merge --ours
    --theirs -f --force --conflict= --guess --ignore-other-worktrees --progress --overlay
    --ignore-skip-worktree-bits`),
  ],
  [
    "switch",
    gitOptions(`-c= --create= --force-create= -d --detach --guess -t --track --orphan=
    -q --quiet --discard-changes -f --force -m --merge --conflict= --progress
    --ignore-other-worktrees`),
  ],
  [
    "restore",
    gitOptions(`-s= --source= -S --staged -W --worktree --ours --theirs -m --merge
    --conflict= --ignore-unmerged --overlay -q --quiet --progress --ignore-skip-worktree-bits`),
  ],
  [
    "reset",
    gitOptions(`--soft --mixed --hard --merge --keep -q --quiet -N --intent-to-add
    --refresh`),
  ],
  ["rm", gitOptions("--cached -f --force -r -n --dry-run -q --quiet --ignore-unmatch --sparse")],
  ["mv", gitOptions("-f --force -k -n --dry-run -v --verbose --sparse")],
  ["clean", gitOptions("-n --dry-run -f --force -d -x -X -q --quiet -e= --exclude=")],
  [
    "stash",
    gitOptions(`-m= --message= -u --include-untracked -k --keep-index -q --quiet
    --staged -S --index`),
  ],
  ["merge", gitOptions(GIT_MERGE_OPTIONS)],
  ["cherry-pick", gitOptions(GIT_PICK_OPTIONS)],
  ["revert", gitOptions(GIT_PICK_OPTIONS)],
  [
    "rebase",
    gitOptions(`--continue --abort --skip --quit --onto= --root --autosquash
    --autostash -q --quiet -v --verbose --stat -n --keep-base --update-refs
    --committer-date-is-author-date --ignore-date --reset-author-date --rebase-merges -r --verify
    --fork-point --empty= --keep-empty --reapply-cherry-picks -X= --strategy-option= --signoff
    --ff --force-rebase -f --merge -m --apply --whitespace= --rerere-autoupdate`),
  ],
  ["fetch", gitOptions(GIT_FETCH_OPTIONS)],
  [
    "pull",
    gitOptions(`${GIT_FETCH_OPTIONS} ${GIT_MERGE_OPTIONS} --rebase! --rebase=false
    --rebase=true --rebase=merges -r --no-rebase`),
  ],
  [
    "push",
    gitOptions(`-u --set-upstream --tags --follow-tags --all --branches -n --dry-run
    --porcelain -q --quiet -v --verbose --progress --atomic --verify -o= --push-option=
    --recurse-submodules=no --no-recurse-submodules -4 --ipv4 -6 --ipv6 -f --force --force-with-lease --force-if-includes
    -d --delete`),
  ],
  [
    "ls-remote",
    gitOptions(`--heads -h --tags -t --branches -b --refs -q --quiet --exit-code
    --get-url --sort= --symref -o= --server-option=`),
  ],
  [
    "gc",
    gitOptions(`--aggressive --auto --prune --quiet -q --force --keep-largest-pack --cruft
    --detach`),
  ],
  [
    "init",
    gitOptions(`-q --quiet -b= --initial-branch= --bare --object-format= --ref-format=
    --shared`),
  ],
  ["update-ref", gitOptions("-d --delete -m= --deref --create-reflog -z")],
  [
    "reflog",
    gitOptions(
      `${GIT_LOG_OPTIONS} --expire= --expire-unreachable= --rewrite --updateref
    --stale-fix --single-worktree`,
      { counts: true },
    ),
  ],
]);

/** The options git itself takes before the subcommand that run with no card. */
const GIT_GLOBAL_OPTIONS = gitOptions(`--no-pager -P --paginate -p --no-optional-locks
  --literal-pathspecs --glob-pathspecs --noglob-pathspecs --icase-pathspecs --no-replace-objects
  --no-advice --version`);

/** Global options that take a value as the next word, so it is not read as the subcommand. */
const GIT_GLOBAL_VALUE_OPTIONS: ReadonlySet<string> = new Set([
  "-c",
  "-C",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--exec-path",
  "--super-prefix",
  "--config-env",
  "--attr-source",
]);

/** A git command line read into the options before the subcommand, the subcommand and the rest. */
interface GitCommandLine {
  globals: string[];
  subcommand: string | undefined;
  rest: string[];
}

export function readGitCommandLine(args: string[]): GitCommandLine {
  const globals: string[] = [];
  let index = 0;
  while (index < args.length && args[index]!.startsWith("-")) {
    const option = args[index]!;
    globals.push(option);
    index += 1;
    if (GIT_GLOBAL_VALUE_OPTIONS.has(option) && index < args.length) {
      globals.push(args[index]!);
      index += 1;
    }
  }
  return { globals, subcommand: args[index], rest: args.slice(index + 1) };
}

/** The option a short cluster carries that the set does not name, or null. */
function unnamedShortOption({ word, options }: { word: string; options: GitOptionSet }): {
  unnamed: string | null;
  takesNext: boolean;
} {
  const letters = word.slice(1);
  if (options.counts && /^\d+$/.test(letters)) return { unnamed: null, takesNext: false };
  const first = letters[0]!;
  if (options.shortWithValue.has(first) || options.shortAttached.has(first)) {
    // The command takes all of a joined value (`-uno`, `-k2nr`), except `tree`,
    // which reads a letter in it as an option of its own (`tree -L2o` is `-o`).
    const joined = letters.slice(1);
    if (joined === "") return { unnamed: null, takesNext: options.shortWithValue.has(first) };
    const lettered = options.noLetterInValue && /[A-Za-z]/.test(joined);
    return { unnamed: lettered ? word : null, takesNext: false };
  }
  // A bundle (`-qn`) runs only when every letter is a listed flag; a letter that
  // takes a value may only end it and take the next word (`-am msg`).
  const flags = letters.slice(0, -1);
  const last = letters.at(-1)!;
  const unlisted = flags.split("").find((letter) => !options.short.has(letter));
  if (unlisted !== undefined) return { unnamed: `-${unlisted}`, takesNext: false };
  if (options.shortWithValue.has(last)) return { unnamed: null, takesNext: true };
  return { unnamed: options.short.has(last) ? null : `-${last}`, takesNext: false };
}

/** The option a long word carries that the set does not name, or null. */
function unnamedLongOption({ word, options }: { word: string; options: GitOptionSet }): {
  unnamed: string | null;
  takesNext: boolean;
} {
  if (options.exact.has(word)) return { unnamed: null, takesNext: false };
  const equalsAt = word.indexOf("=");
  const name = equalsAt === -1 ? word : word.slice(0, equalsAt);
  if (options.longWithValue.has(name)) return { unnamed: null, takesNext: equalsAt === -1 };
  if (options.long.has(name)) return { unnamed: null, takesNext: false };
  return { unnamed: name, takesNext: false };
}

/**
 * Reads the words after a git subcommand against its option set: the first
 * option it does not name, the operands with every option value taken out,
 * and the options read, one name each (`-qn` is `-q` and `-n`).
 */
export function readGitOptions({
  rest,
  options,
  readOnlyCommand = false,
}: {
  rest: string[];
  options: GitOptionSet;
  /**
   * A read-only command: a value such as `-1` or `-1 day` is a number, not an
   * option.
   */
  readOnlyCommand?: boolean;
}): {
  unnamed: string | null;
  /** Every option the set does not name, by name, in the order written. */
  unnamedAll: string[];
  operands: string[];
  flags: string[];
} {
  const operands: string[] = [];
  const flags: string[] = [];
  const unnamedAll: string[] = [];
  for (let index = 0; index < rest.length; index += 1) {
    const word = rest[index]!;
    if (word === "--") {
      operands.push(...rest.slice(index + 1));
      break;
    }
    if (!word.startsWith("-") || word === "-") {
      operands.push(word);
      continue;
    }
    const read = readOptionWord({ word, next: rest[index + 1], options, readOnlyCommand });
    unnamedAll.push(...read.unnamed);
    flags.push(...read.flags);
    if (read.takesNext) index += 1;
  }
  return { unnamed: unnamedAll[0] ?? null, unnamedAll, operands, flags };
}

/**
 * One option word: its names, or the name the set does not know. A value taken
 * from the next word that starts with a dash may be read as an option by the
 * command itself, so it counts as unnamed and asks.
 */
function readOptionWord({
  word,
  next,
  options,
  readOnlyCommand,
}: {
  word: string;
  next: string | undefined;
  options: GitOptionSet;
  readOnlyCommand: boolean;
}): { unnamed: string[]; flags: string[]; takesNext: boolean } {
  const read = word.startsWith("--")
    ? unnamedLongOption({ word, options })
    : unnamedShortOption({ word, options });
  if (read.unnamed !== null) {
    return { unnamed: [read.unnamed.split("=")[0]!], flags: [], takesNext: false };
  }
  const value = read.takesNext ? next : undefined;
  const number = readOnlyCommand && /^-\d/.test(value ?? "");
  const dashValue = value !== undefined && value.startsWith("-") && value !== "-" && !number;
  return {
    unnamed: dashValue ? [value.split("=")[0]!] : [],
    flags: optionNames({ word, options }),
    takesNext: read.takesNext,
  };
}

/** The option names one word carries: a long one up to `=`, a short cluster letter by letter. */
function optionNames({ word, options }: { word: string; options: GitOptionSet }): string[] {
  if (word.startsWith("--")) return [word.split("=")[0]!];
  const names: string[] = [];
  for (const letter of word.slice(1)) {
    names.push(`-${letter}`);
    if (options.shortWithValue.has(letter) || options.shortAttached.has(letter)) break;
  }
  return names;
}

/** The `git config` forms that read: a mode that reads, or a bare key, or the read verbs. */
const GIT_CONFIG_READ_MODES: ReadonlySet<string> = new Set([
  "--get",
  "--get-all",
  "--get-regexp",
  "--get-urlmatch",
  "--list",
  "-l",
]);

const GIT_CONFIG_READ_VERBS: ReadonlySet<string> = new Set(["get", "list"]);

/** The `git config` modes and verbs that write a value or open an editor. */
const GIT_CONFIG_WRITES: ReadonlySet<string> = new Set([
  "--add",
  "--unset",
  "--unset-all",
  "--replace-all",
  "--rename-section",
  "--remove-section",
  "set",
  "unset",
  "edit",
  "rename-section",
  "remove-section",
]);

/**
 * True when a `git config` command only reads a value. Git reads its options
 * only up to the first operand, so a word after the key is a value, whatever it
 * looks like: `git config core.pager x --get` sets the pager.
 */
function gitConfigReads({ rest }: { rest: string[] }): boolean {
  const first = rest.findIndex((word) => !word.startsWith("-"));
  const options = first === -1 ? rest : rest.slice(0, first);
  const operands = first === -1 ? [] : rest.slice(first);
  const leading = [...options, ...operands.slice(0, 1)];
  if (leading.some((word) => GIT_CONFIG_WRITES.has(word))) return false;
  if (GIT_CONFIG_READ_VERBS.has(operands[0] ?? "")) return true;
  const modes = options.map((word) => word.split("=")[0]!);
  if (modes.some((mode) => GIT_CONFIG_READ_MODES.has(mode))) return true;
  return operands.length === 1;
}

const GIT_STASH_OPTIONS_BY_VERB: ReadonlyMap<string, GitOptionSet> = new Map([
  ["list", gitOptions(GIT_LOG_OPTIONS, { counts: true })],
  ["show", gitOptions(`-u --include-untracked --only-untracked ${GIT_DIFF_OPTIONS}`)],
  ["pop", gitOptions("-q --quiet --index")],
  ["apply", gitOptions("-q --quiet --index")],
  ["drop", gitOptions("-q --quiet")],
  ["clear", gitOptions("")],
]);

/**
 * The option set a git command line is read against, and the words to read:
 * `git stash` takes one set per verb, and `stash list` and `stash show` pass
 * `--` and what follows on to `log` and `diff`, so it hides no option there.
 */
export function gitOptionsFor({ subcommand, rest }: { subcommand: string; rest: string[] }) {
  const read = gitOptionSetFor({ subcommand, rest });
  if (read === undefined) return undefined;
  const long = new Set([...read.options.long, ...GIT_NEGATED_OPTIONS]);
  return { options: { ...read.options, long }, rest: read.rest };
}

/**
 * The `--no-` forms that run with any git subcommand; any other one asks. Each
 * only turns off a check, a colour, a hint or an automatic step, and none takes
 * back a mode of `git config`.
 */
const GIT_NEGATED_OPTIONS: ReadonlySet<string> = new Set(
  `--no-verify --no-edit --no-ff --no-commit --no-squash --no-stat --no-log --no-autostash
  --no-rebase --no-tags --no-prune --no-progress --no-color --no-renames --no-prefix --no-abbrev
  --no-relative --no-merges --no-decorate --no-walk --no-abbrev-commit --no-notes --no-follow
  --no-mailmap --no-use-mailmap --no-track --no-guess --no-overlay --no-signoff --no-status
  --no-gpg-sign --no-ahead-behind --no-column --no-keep-index --no-all --no-ignore-removal
  --no-thin --no-follow-tags --no-autosquash --no-update-refs --no-rerere-autoupdate
  --no-indent-heuristic --no-color-moved --no-rename-empty --no-checkout --no-guess-remote`
    .split(/\s+/)
    .filter((word) => word !== ""),
);

function gitOptionSetFor({ subcommand, rest }: { subcommand: string; rest: string[] }) {
  if (subcommand === "stash") {
    const verb = rest.find((word) => !word.startsWith("-"));
    const byVerb = verb === undefined ? undefined : GIT_STASH_OPTIONS_BY_VERB.get(verb);
    const words = verb === "list" || verb === "show" ? rest.filter((w) => w !== "--") : rest;
    const options = byVerb ?? GIT_SUBCOMMAND_OPTIONS.get("stash");
    return options === undefined ? undefined : { options, rest: words };
  }
  const options = GIT_SUBCOMMAND_OPTIONS.get(subcommand);
  return options === undefined ? undefined : { options, rest };
}

/** True when a word names a path with a `.git` segment, in any letter case. */
const hasGitSegment = (value: string): boolean =>
  value.split(/[/\\]/).some((segment) => segment.toLowerCase() === ".git");

/** The git subcommands whose first operand names the repository they talk to. */
const GIT_REPOSITORY_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "fetch",
  "pull",
  "push",
  "ls-remote",
]);

/** The `git remote` verbs that write a url into the repository's settings. */
const GIT_REMOTE_URL_VERBS: ReadonlySet<string> = new Set(["add", "set-url"]);

/**
 * True when a repository argument is a folder on this machine rather than a
 * remote's name or a network address. git runs its own programs in that
 * folder, under that folder's settings, which an edit in the folder can change.
 */
export function namesALocalRepository({
  word,
  isDirectory,
}: {
  word: string;
  isDirectory: (relative: string) => boolean;
}): boolean {
  if (/^file:/i.test(word)) return true;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(word)) return false;
  // `git@host:acme/app.git`: a colon before any slash is git's ssh shorthand.
  if (/^[^/]+:/.test(word)) return false;
  if (word === "." || word === ".." || word.startsWith("/") || word.includes("/")) return true;
  return isDirectory(word);
}

/** The operands that name a repository: a fetch's remote, or the url `git remote add` writes. */
function repositoryOperands({
  subcommand,
  rest,
  operands,
}: {
  subcommand: string;
  rest: string[];
  operands: string[];
}): string[] {
  if (GIT_REPOSITORY_SUBCOMMANDS.has(subcommand)) {
    return rest.includes("--multiple") ? operands : operands.slice(0, 1);
  }
  if (subcommand === "remote" && GIT_REMOTE_URL_VERBS.has(operands[0] ?? "")) {
    return operands.slice(2);
  }
  return [];
}

/** Git steps whose operands are work-tree paths: git keeps them as links, never writing through. */
const GIT_PATH_OPERANDS: ReadonlySet<string> = new Set(
  "add status diff log show checkout restore rm mv reset stash commit clean blame ls-files grep".split(
    " ",
  ),
);

/** What the operands of one git subcommand make unusual, with the words the pattern adds. */
function gitLineEffects({
  subcommand,
  rest,
  operands,
  isDirectory,
  isGitPath,
  isUnquotedWildcard,
}: {
  subcommand: string;
  rest: string[];
  operands: string[];
  isDirectory: (relative: string) => boolean;
  /** `asLink`: the word is a work-tree path; git stores it as a link and never writes through. */
  isGitPath: (word: string, asLink?: boolean) => boolean;
  isUnquotedWildcard: (word: string) => boolean;
}): { effects: CommandEffect[]; labels: string[] } {
  const effects: CommandEffect[] = [];
  const labels: string[] = [];
  const repositories = repositoryOperands({ subcommand, rest, operands });
  // A fetch, pull or ls-remote only reads the repository it names.
  const reads = GIT_REPOSITORY_SUBCOMMANDS.has(subcommand) && subcommand !== "push";
  const readOnly = reads ? repositories : [];
  const namesGitPath = rest.some(
    (word) =>
      !word.startsWith("-") &&
      !readOnly.includes(word) &&
      isGitPath(word, GIT_PATH_OPERANDS.has(subcommand) && operands.includes(word)),
  );
  if (namesGitPath) {
    effects.push("writes_git_directory");
    labels.push("into the git directory");
  }
  // Git expands a wildcard in a path itself, so a quoted one counts there too.
  const wildcard = operands.some(isWildcard) || rest.some(isUnquotedWildcard);
  if (wildcard && !gitKeepsTheFiles({ subcommand, rest })) {
    effects.push("wildcard_in_git_change");
    labels.push("with a wildcard");
  }
  if (subcommand === "config" && !gitConfigReads({ rest })) effects.push("changes_repository");
  const local = (word: string) =>
    isUnquotedWildcard(word) || namesALocalRepository({ word, isDirectory });
  // A wildcard in any word up to the repository can expand into one.
  const last = repositories.at(-1);
  const upTo = last === undefined ? rest.length : rest.lastIndexOf(last) + 1;
  const leading = GIT_REPOSITORY_SUBCOMMANDS.has(subcommand) ? rest.slice(0, upTo) : [];
  if (repositories.some(local) || leading.some(isUnquotedWildcard)) {
    effects.push("reaches_local_repository");
    labels.push("to a folder");
  }
  return { effects, labels };
}

/** What makes a git command ask before anything else about it is read. */
export interface GitAsking {
  effect: CommandEffect;
  pattern: string;
  /** Every unusual thing the line does, for the card's reason. */
  effects: CommandEffect[];
}

/**
 * Why a git command asks on account of its options or the repository it
 * names, or null. Read alongside `gitDestructiveForm`, which names the
 * forms that throw work away.
 */
export function gitAskingForm({
  args,
  isDirectory = () => false,
  isGitPath = hasGitSegment,
  isUnquotedWildcard = isWildcard,
}: {
  args: string[];
  isDirectory?: (relative: string) => boolean;
  /** Whether a word names a path in a git directory; the file tools' check by default. */
  isGitPath?: (word: string, asLink?: boolean) => boolean;
  /** Whether a word is a wildcard the shell expands; every wildcard by default. */
  isUnquotedWildcard?: (word: string) => boolean;
}): GitAsking | null {
  const { globals, subcommand, rest } = readGitCommandLine(args);
  const unnamedGlobals = readGitOptions({ rest: globals, options: GIT_GLOBAL_OPTIONS }).unnamedAll;
  const read = subcommand === undefined ? undefined : gitOptionsFor({ subcommand, rest });
  const parsed = read === undefined ? undefined : readGitOptions(read);
  const unnamed = [...unnamedGlobals, ...(parsed?.unnamedAll ?? [])];
  const effects: CommandEffect[] = unnamed.length > 0 ? ["unnamed_git_option"] : [];
  const labels: string[] = [];
  if (subcommand !== undefined && parsed !== undefined) {
    const line = gitLineEffects({
      subcommand,
      rest,
      operands: parsed.operands,
      isDirectory,
      isGitPath,
      isUnquotedWildcard,
    });
    effects.push(...line.effects);
    labels.push(...line.labels);
  }
  if (effects.length === 0) return null;
  // One pattern names everything unusual on the line, so a grant missing one asks.
  const destructive = gitDestructiveForm(args)?.pattern;
  const base = destructive ?? (subcommand === undefined ? "git" : `git ${subcommand}`);
  const pattern = [base, ...[...new Set(unnamed)].toSorted(), ...labels].join(" ");
  return { effect: effects[0]!, pattern, effects };
}

/** A git form that asks: what it does, and the pattern a grant for it carries. */
export interface GitDestructiveForm {
  effect: CommandEffect;
  /** The pattern the session grant names, so it covers this form alone. */
  pattern: string;
}

/** The `git push` options that make the remote take a history it does not have. */
const GIT_PUSH_FORCE_OPTIONS: ReadonlySet<string> = new Set([
  "-f",
  "--force",
  "--force-with-lease",
  "--force-if-includes",
]);

/** The `git push` options that remove a branch from the remote. */
const GIT_PUSH_DELETE_OPTIONS: ReadonlySet<string> = new Set(["-d", "--delete"]);

/** The options that make `git clean` remove files. */
const GIT_CLEAN_OPTIONS: ReadonlySet<string> = new Set(["-f", "--force", "-x", "-d"]);

/** The options that overwrite the working tree with the index or a commit. */
const GIT_FORCE_OPTIONS: ReadonlySet<string> = new Set(["-f", "--force"]);

/** The `git config` scopes that reach outside the folder. */
const GIT_CONFIG_OUTSIDE_SCOPES: ReadonlySet<string> = new Set(["--global", "--system"]);

interface GitInvocation {
  args: string[];
  subcommand: string;
  operands: string[];
  option: (options: ReadonlySet<string>) => string | undefined;
  form: (effect: CommandEffect, marker: string) => GitDestructiveForm;
}

type GitFormReader = (invocation: GitInvocation) => GitDestructiveForm | null;

const rewritesHistory: GitFormReader = ({ subcommand }) => ({
  effect: "rewrites_history",
  pattern: `git ${subcommand}`,
});

/** The git subcommands that can be destructive, each with how its dangerous form reads. */
const GIT_FORM_READERS: ReadonlyMap<string, GitFormReader> = new Map<string, GitFormReader>([
  [
    "push",
    ({ operands, option, form }) => {
      const forced =
        option(GIT_PUSH_FORCE_OPTIONS) ?? operands.find((operand) => operand.startsWith("+"));
      if (forced !== undefined) return form("rewrites_remote_history", forced);
      const deleted =
        option(GIT_PUSH_DELETE_OPTIONS) ?? operands.find((operand) => operand.startsWith(":"));
      if (deleted !== undefined) return form("deletes_remote_branch", deleted);
      return null;
    },
  ],
  [
    "reset",
    ({ args, form }) => {
      // A reset with a path moves the index and leaves the working tree alone;
      // only `--hard` throws away what is written in the files.
      const hard = args.find((argument) => argument === "--hard");
      return hard === undefined ? null : form("discards_work", hard);
    },
  ],
  [
    "clean",
    ({ option, form }) => {
      const removing = option(GIT_CLEAN_OPTIONS);
      return removing === undefined ? null : form("discards_work", removing);
    },
  ],
  [
    "checkout",
    ({ args, operands, option, form }) => {
      const forced = option(GIT_FORCE_OPTIONS);
      if (forced !== undefined) return form("discards_work", forced);
      // `git checkout -- <path>` and `git checkout .` overwrite the file with
      // the index; `git checkout -b langy/x origin/main` moves the branch.
      const endOfOptions = args.indexOf("--");
      if (endOfOptions !== -1 && args.length > endOfOptions + 1) {
        return form("discards_work", "--");
      }
      const here = operands.find((operand) => operand === "." || operand === "./");
      return here === undefined ? null : form("discards_work", here);
    },
  ],
  [
    "switch",
    ({ option, form }) => {
      const forced = option(new Set([...GIT_FORCE_OPTIONS, "--discard-changes"]));
      return forced === undefined ? null : form("discards_work", forced);
    },
  ],
  [
    "restore",
    ({ args }) => {
      // `--staged` restores the index alone. Without it the file on disk is
      // overwritten, which is the one form of restore that loses work.
      const staged = args.some(
        (argument) => argument === "--staged" || carriesOption(argument, new Set(["-S"])),
      );
      const worktree = args.some(
        (argument) => argument === "--worktree" || carriesOption(argument, new Set(["-W"])),
      );
      return staged && !worktree ? null : { effect: "discards_work", pattern: "git restore" };
    },
  ],
  [
    "branch",
    ({ option, form }) => {
      const dropped = option(new Set(["-D"]));
      if (dropped !== undefined) return form("discards_work", dropped);
      const deleted = option(new Set(["-d", "--delete"]));
      const forced = option(GIT_FORCE_OPTIONS);
      return deleted === undefined || forced === undefined
        ? null
        : form("discards_work", `${deleted} ${forced}`);
    },
  ],
  [
    "stash",
    ({ operands, form }) => {
      const verb = operands[0];
      return verb === "drop" || verb === "clear" ? form("discards_work", verb) : null;
    },
  ],
  [
    "worktree",
    ({ operands, option, form }) => {
      const forced = option(GIT_FORCE_OPTIONS);
      return operands[0] === "remove" && forced !== undefined
        ? form("discards_work", `remove ${forced}`)
        : null;
    },
  ],
  [
    "rm",
    ({ option, form }) => {
      const forced = option(GIT_FORCE_OPTIONS);
      return forced === undefined ? null : form("discards_work", forced);
    },
  ],
  [
    "update-ref",
    ({ option, form }) => {
      const deleted = option(new Set(["-d", "--delete"]));
      return deleted === undefined ? null : form("discards_work", deleted);
    },
  ],
  [
    "gc",
    ({ args, form }) => {
      const pruned = args.find(
        (argument) => argument === "--prune=now" || argument === "--prune=all",
      );
      return pruned === undefined ? null : form("discards_work", pruned);
    },
  ],
  [
    "reflog",
    ({ operands, form }) => {
      const verb = operands[0];
      return verb === "expire" || verb === "delete" ? form("discards_work", verb) : null;
    },
  ],
  ["filter-branch", rewritesHistory],
  ["filter-repo", rewritesHistory],
  [
    "config",
    ({ option, form }) => {
      const scope = option(GIT_CONFIG_OUTSIDE_SCOPES);
      return scope === undefined ? null : form("changes_git_settings", scope);
    },
  ],
]);

/**
 * The git form this command is, when it is one that asks, and null otherwise.
 * The pattern names that form rather than the whole subcommand, so allowing a
 * force push allows force pushes and not every push.
 */
export function gitDestructiveForm(args: string[]): GitDestructiveForm | null {
  const words = args.filter((argument) => !argument.startsWith("-"));
  const [subcommand, ...operands] = words;
  if (subcommand === undefined) return null;

  const option = (options: ReadonlySet<string>): string | undefined =>
    args.find((argument) => carriesOption(argument, options));
  const form = (effect: CommandEffect, marker: string): GitDestructiveForm => ({
    effect,
    pattern: `git ${subcommand} ${marker}`,
  });

  const reader = GIT_FORM_READERS.get(subcommand);
  return reader === undefined ? null : reader({ args, subcommand, operands, option, form });
}

/**
 * True when a git command runs with no card although it is not read-only: an
 * allowed subcommand in a form that is not destructive.
 */
export function gitRunsWithoutAsking({
  args,
  isDirectory = () => false,
  isGitPath,
  isUnquotedWildcard,
}: {
  args: string[];
  isDirectory?: (relative: string) => boolean;
  isGitPath?: (word: string, asLink?: boolean) => boolean;
  isUnquotedWildcard?: (word: string) => boolean;
}): boolean {
  const { subcommand, rest } = readGitCommandLine(args);
  if (subcommand === undefined) return false;
  if (!ALLOWED_GIT_SUBCOMMANDS.has(subcommand)) return false;
  // `git mv` and `git worktree add` always ask (`mv` is not on the list above).
  if (subcommand === "worktree" && rest.find((word) => !word.startsWith("-")) === "add")
    return false;
  const askingForm = gitAskingForm({
    args,
    isDirectory,
    ...(isGitPath ? { isGitPath } : {}),
    ...(isUnquotedWildcard ? { isUnquotedWildcard } : {}),
  });
  if (askingForm !== null) return false;
  return gitDestructiveForm(args) === null;
}

/**
 * The `gh` invocations that only read, written out in full. Everything
 * else `gh` does reaches GitHub and asks.
 */
export const READ_ONLY_GH_ARGUMENTS: readonly (readonly string[])[] = [
  ["auth", "status"],
  ["--version"],
  ["version"],
];

/**
 * Toolchains that may answer their version and nothing else. `pnpm`, `yarn`
 * and `cargo` ask, since the folder chooses which version of them answers.
 */
export const VERSION_ONLY_COMMANDS: ReadonlySet<string> = new Set([
  "node",
  "python",
  "python3",
  "npm",
  "bun",
  "uv",
  "pip",
  "go",
  "git",
]);

const VERSION_ARGUMENTS: ReadonlySet<string> = new Set(["-v", "-V", "--version", "version"]);

/** Running as another user is refused in every mode. */
const PRIVILEGE_COMMANDS: ReadonlySet<string> = new Set(["sudo", "su", "doas"]);

/** Flags that make an otherwise reading command write. */
const WRITE_FLAGS: ReadonlySet<string> = new Set([
  "-exec",
  "-execdir",
  "-delete",
  "-ok",
  "-okdir",
  "-fls",
  "-fprint",
]);

const HELP = "--help --version";

/**
 * Per read-only command, the exact options it runs with (`gitOptions` format); any
 * other option, a shortened one included, asks. `wildcardAsks`: an option writes or
 * runs a program, so a wildcard asks. `maxOperands`: a later operand is an output.
 */
const READ_ONLY_COMMAND_RULES: ReadonlyMap<
  string,
  { options: GitOptionSet; maxOperands?: number; wildcardAsks?: boolean }
> = new Map([
  [
    "ls",
    {
      options: gitOptions(`-a -A -l -h -R -1 -d -F -G -i -n -o -g -p -r -S -t -u -U -X -v -x -C
        -m -Q -s -k -H -c -B -N -b -q -Z -I= -w= -T= --all --almost-all --color
        --human-readable --recursive --directory --classify --reverse --sort= --time=
        --time-style= --group-directories-first --full-time --inode --size --format=
        --indicator-style= --literal --quoting-style= --hide= --ignore= --width= --tabsize=
        --dereference-command-line --si --block-size= --author
        --numeric-uid-gid --no-group --context --hyperlink --file-type --escape
        --ignore-backups ${HELP}`),
    },
  ],
  [
    "cat",
    {
      options: gitOptions(`-A -b -e -E -n -s -t -T -u -v --number --number-nonblank --show-all
        --show-ends --show-tabs --squeeze-blank --show-nonprinting ${HELP}`),
    },
  ],
  [
    "head",
    {
      options: gitOptions(
        `-n= -c= -q -v -z --lines= --bytes= --quiet --silent --verbose --zero-terminated ${HELP}`,
        { counts: true },
      ),
    },
  ],
  [
    "tail",
    {
      options: gitOptions(
        `-n= -c= -q -v -z -f -F -s= --lines= --bytes= --quiet --silent --verbose
        --zero-terminated --follow --retry --sleep-interval= --pid= --max-unchanged-stats= ${HELP}`,
        { counts: true },
      ),
    },
  ],
  [
    "wc",
    {
      options: gitOptions(
        `-c -m -l -L -w --bytes --chars --lines --words --max-line-length --total= ${HELP}`,
      ),
    },
  ],
  [
    "stat",
    {
      options: gitOptions(
        `-L -f -t -c= --format= --printf= --terse --dereference --file-system --cached= ${HELP}`,
      ),
    },
  ],
  [
    "file",
    {
      options: gitOptions(`-b -i -L -h -z -Z -s -k -r -N -E -0 -p -e= -F= --mime --mime-type
        --mime-encoding --brief --dereference --no-dereference --uncompress
        --uncompress-noreport --special-files --keep-going --raw --no-pad --no-buffer
        --preserve-date --print0 --extension --apple --exclude= --exclude-quiet= --separator=
        ${HELP}`),
      wildcardAsks: true,
    },
  ],
  [
    "tree",
    {
      options: gitOptions(
        `-a -d -f -x -L= -P= -I= -q -N -Q -p -u -g -s -h -D -F -v -t -c -U
        -r -i -A -S -n -C -X -J --ignore-case --matchdirs --metafirst --prune --info
        --gitignore --noreport --charset= --filelimit= --timefmt= --si --du --inodes --device
        --dirsfirst --filesfirst --sort= --nolinks ${HELP}`,
        { noLetterInValue: true },
      ),
      wildcardAsks: true,
    },
  ],
  [
    "du",
    {
      options: gitOptions(`-a -s -h -c -k -m -b -x -P -H -D -l -S -0 -d= -t= -B= --all
        --summarize --human-readable --total --apparent-size --si --exclude= --time --time=
        --time-style= --threshold= --block-size= --max-depth= --null --count-links
        --separate-dirs --inodes --one-file-system --no-dereference
        --dereference-args --bytes ${HELP}`),
    },
  ],
  [
    "df",
    {
      options: gitOptions(`-a -h -H -i -k -l -P -T -B= -t= -x= --all --human-readable --si
        --inodes --local --portability --print-type --total --output --block-size= --type=
        --exclude-type= --sync --no-sync ${HELP}`),
    },
  ],
  [
    "realpath",
    {
      options: gitOptions(`-e -m -L -P -q -s -z --canonicalize-existing --canonicalize-missing
        --logical --physical --quiet --strip --no-symlinks --zero --relative-to=
        --relative-base= ${HELP}`),
    },
  ],
  ["dirname", { options: gitOptions(`-z --zero ${HELP}`) }],
  ["basename", { options: gitOptions(`-a -s= -z --multiple --suffix= --zero ${HELP}`) }],
  [
    "sort",
    {
      options: gitOptions(`-b -d -f -g -h -i -M -n -R -r -V -c -C -m -s -u -z -k= -t= -S=
        --ignore-leading-blanks --dictionary-order --ignore-case --general-numeric-sort
        --human-numeric-sort --ignore-nonprinting --month-sort --numeric-sort --random-sort
        --reverse --version-sort --check --merge --stable --unique --zero-terminated --key=
        --field-separator= --buffer-size= --parallel= --sort= --debug ${HELP}`),
      wildcardAsks: true,
    },
  ],
  [
    "uniq",
    {
      options: gitOptions(`-c -d -D -i -u -z -f= -s= -w= --count --repeated --all-repeated
        --group --skip-fields= --ignore-case --skip-chars= --unique --check-chars=
        --zero-terminated ${HELP}`),
      maxOperands: 1,
      wildcardAsks: true,
    },
  ],
  [
    "cut",
    {
      options: gitOptions(`-b= -c= -d= -f= -n -s -z --bytes= --characters= --delimiter=
        --fields= --complement --only-delimited --output-delimiter= --zero-terminated ${HELP}`),
    },
  ],
  [
    "tr",
    {
      options: gitOptions(
        `-c -C -d -s -t --complement --delete --squeeze-repeats --truncate-set1 ${HELP}`,
      ),
    },
  ],
  [
    "diff",
    {
      options: gitOptions(`-q -s -c -u -e -n -y -p -t -T -i -E -Z -b -w -B -a -d -C= -U=
        -W= -F= -x= -I= --brief --report-identical-files --context --unified --ed --normal
        --rcs --side-by-side --width= --left-column --suppress-common-lines --show-c-function
        --show-function-line= --label= --expand-tabs --initial-tab --tabsize=
        --suppress-blank-empty --no-dereference --exclude= --strip-trailing-cr --ignore-case
        --ignore-tab-expansion --ignore-trailing-space --ignore-space-change
        --ignore-all-space --ignore-blank-lines --ignore-matching-lines= --text --minimal
        --speed-large-files --color --palette= ${HELP}`),
      wildcardAsks: true,
    },
  ],
  [
    "cmp",
    {
      options: gitOptions(`-b -l -s -i= -n= --print-bytes --verbose --quiet --silent
        --ignore-initial= --bytes= ${HELP}`),
    },
  ],
  ["which", { options: gitOptions(`-a --all ${HELP}`) }],
  [
    "uname",
    {
      options: gitOptions(`-a -s -n -r -v -m -p -i -o --all --kernel-name --nodename
        --kernel-release --kernel-version --machine --processor --hardware-platform
        --operating-system ${HELP}`),
    },
  ],
  [
    "id",
    {
      options: gitOptions(
        `-a -Z -g -G -n -r -u -z --context --group --groups --name --real --user --zero ${HELP}`,
      ),
    },
  ],
  ["whoami", { options: gitOptions(HELP) }],
  ["pwd", { options: gitOptions(`-L -P ${HELP}`) }],
  [
    "date",
    {
      options: gitOptions(`-R -u -I? -d= -r= --date= --iso-8601 --rfc-email --rfc-3339=
        --reference= --utc --universal --debug ${HELP}`),
      wildcardAsks: true,
    },
  ],
]);

/** Commands every word of which is text: they read no option that writes or runs. */
const TEXT_ONLY_COMMANDS: ReadonlySet<string> = new Set(["echo", "true", "false"]);

/**
 * The variables `env NAME=value` may set for a read-only command: the ones
 * that change how output reads. Any other one can name a program, a library
 * or a git setting, so it asks.
 */
const ENV_READING_VARIABLES: ReadonlySet<string> = new Set([
  "LANG",
  "LANGUAGE",
  "LC_ALL",
  "TZ",
  "NO_COLOR",
  "FORCE_COLOR",
  "CLICOLOR",
  "CLICOLOR_FORCE",
  "COLUMNS",
  "LINES",
  "TERM",
  "NODE_ENV",
]);

/** True when `env` may set this variable for a read-only command. */
const isReadingVariable = (assignment: string): boolean => {
  const name = assignment.split("=")[0]!;
  return ENV_READING_VARIABLES.has(name) || name.startsWith("LC_");
};

/** The `env` options that only change what the command it runs inherits. */
const ENV_UNDERSTOOD_OPTIONS: ReadonlySet<string> = new Set([
  "-i",
  "--ignore-environment",
  "-0",
  "--null",
  "-u",
  "--unset",
]);

/** `env` options that start the command with an empty environment. */
const ENV_CLEARING_OPTIONS: ReadonlySet<string> = new Set(["-i", "--ignore-environment"]);

/**
 * True when the `env` options empty the environment or unset a `GIT_` name, which
 * drops the git settings a command without a card runs under (ADR-129).
 */
function envDropsGitSettings(options: string[]): boolean {
  return options.some((option, index) => {
    if (ENV_CLEARING_OPTIONS.has(option)) return true;
    const unset = option.startsWith("--unset=") ? option.slice("--unset=".length) : null;
    const named = option === "-u" || option === "--unset" ? options[index + 1] : unset;
    return named?.startsWith("GIT_") === true;
  });
}

/** Flags that point a command at another directory. */
const DIRECTORY_FLAGS: ReadonlySet<string> = new Set([
  "-C",
  "--git-dir",
  "--work-tree",
  "--directory",
]);

/**
 * Environment files that are committed on purpose and carry placeholders
 * rather than values. Reading one is the normal first step of instrumenting a
 * project, so it must not spend a card.
 */
const EXAMPLE_ENV_FILE = /^\.env\.(example|sample|template|dist)$/i;

/** Files that may hold secrets, so a read of one asks. */
const SECRET_FILE_PATTERNS: readonly RegExp[] = [
  /^\.env$/,
  /^\.env\..+$/,
  /^\.envrc$/,
  /\.pem$/,
  /\.key$/,
  /\.p12$/,
  /\.pfx$/,
  /\.jks$/,
  /\.keystore$/,
  /\.token$/,
  /^id_rsa/,
  /^id_ed25519/,
  /^\.netrc$/,
  /^\.npmrc$/,
  /^\.pypirc$/,
  /^\.pgpass$/,
  /^\.my\.cnf$/,
  /^\.htpasswd$/,
  /^\.git-credentials$/,
  /^credentials/,
  /^tokens?$/i,
  /secret/i,
];

/**
 * Directories whose files are credentials whatever they are called, and the
 * files that carry one inside a folder that is otherwise ordinary (e.g.
 * `.git/config` holds the remote urls, including any token in one).
 */
const SECRET_DIRECTORIES: readonly string[] = [".ssh", ".aws"];

const SECRET_RELATIVE_PATHS: readonly string[] = [".git/config", ".docker/config.json"];

/** True when the file name is one a secret usually lives in. */
export function isSecretFileName(name: string): boolean {
  if (EXAMPLE_ENV_FILE.test(name)) return false;
  return SECRET_FILE_PATTERNS.some((pattern) => pattern.test(name));
}

/**
 * True when a path names a file that may hold secrets: by its own name, by
 * the directory it sits in, or because it is one of the files a project
 * keeps credentials in under an ordinary name.
 */
export function isSecretPath(target: string): boolean {
  // Some file systems, macOS's among them, open a file by its name in any letter case.
  const parts = target
    .toLowerCase()
    .split(/[/\\]/)
    .filter((part) => part !== "" && part !== ".");
  const name = parts[parts.length - 1] ?? "";
  if (isSecretFileName(name)) return true;
  const written = parts.join("/");
  let isSecretRelativePath = false;
  for (const secret of SECRET_RELATIVE_PATHS) {
    if (written === secret || written.endsWith(`/${secret}`)) {
      isSecretRelativePath = true;
      break;
    }
  }
  if (isSecretRelativePath) {
    return true;
  }
  return parts.slice(0, -1).some((segment) => SECRET_DIRECTORIES.includes(segment));
}

// ---------------------------------------------------------------------------
// Reading a shell command
// ---------------------------------------------------------------------------

/** One part of a compound command: its tokens and what the shell would do. */
export interface CommandPart {
  /** The part as written, for the reason line. */
  text: string;
  /** Tokens with their quotes removed. */
  tokens: string[];
  /**
   * True at the index of a token the shell read as a whole quoted string
   * literal. A token that mixes quoted and bare characters is not one.
   */
  quoted: boolean[];
  /** True at the index of a token a redirect sends output to or reads from. */
  redirectTarget: boolean[];
  /** True at the index of a token that starts with an unquoted wildcard. */
  globbed?: boolean[];
  /** True at the index of a token with a wildcard outside its quotes, which the shell expands. */
  expands?: boolean[];
  /** True at the index of a token with a brace list outside its quotes, which the shell expands. */
  braced?: boolean[];
  /** The part sends output to a file or reads one in. */
  hasRedirect: boolean;
  /** The folder a plain `cd` moved this part to, relative to the top folder. */
  movedTo?: string;
  /** A plain `cd` moved this part: its stuck values are judged only from there. */
  judgedWhereMoved?: boolean;
}

export interface ParsedCommand {
  parts: CommandPart[];
  /** `$(...)`, a backtick or a process substitution: the parse cannot be trusted. */
  hasSubstitution: boolean;
  /** A variable, a brace list, `$'...'` or `~user`: a word known only when bash runs it. */
  hasExpansion: boolean;
  /** A here-document whose end bash could read elsewhere than this parse does. */
  unclear: boolean;
}

const OPERATORS = ["&&", "||", ";", "|", "&", "\n"];

/** Where bash ends a word: a blank (space or tab only), a newline or an operator character. */
const WORD_END = /[ \t\n;&|<>()]/;

/** What may follow a `$` for bash to fill in a value: a name, `{`, `[`, a special or a quote. */
const EXPANSION_AFTER_DOLLAR = /^[A-Za-z0-9_{[@*#?$!'"-]$/;

/**
 * True when the text starts a brace list or sequence, `{a,b}` or `{1..3}`: an
 * unquoted `,` or `..` before the matching `}`. Quoted and escaped text, a
 * space in it included, stays inside the word, as bash reads it.
 */
function startsBraceList(text: string): boolean {
  let depth = 0;
  // A deep run of braces is read as a list at once, so the scan stays short.
  for (let index = 0; index < text.length && depth <= MAX_BRACE_DEPTH; index += 1) {
    const char = text[index]!;
    if (char === "\\") index += 1;
    else if (char === "'" || char === '"') index = closingQuote({ text, index });
    else if (WORD_END.test(char)) return false;
    else if (char === "{") depth += 1;
    else if (char === "}" && --depth === 0) return false;
    else if (depth === 1 && (char === "," || text.startsWith("..", index))) return true;
  }
  return depth > MAX_BRACE_DEPTH;
}

const MAX_BRACE_DEPTH = 16;

/** Where the quote that opens at `index` closes, or the end of the text. */
function closingQuote({ text, index }: { text: string; index: number }): number {
  const quote = text[index]!;
  for (let cursor = index + 1; cursor < text.length; cursor += 1) {
    if (text[cursor] === quote) return cursor;
    // Inside double quotes a backslash keeps the next character, a `"` included.
    if (quote === '"' && text[cursor] === "\\") cursor += 1;
  }
  return text.length;
}

/** A tilde that names another user or a directory stack entry: `~root`, `~+`, `~-`. */
const TILDE_PREFIX = /^~[^/ \t\n;&|<>()]/;

/** A here-document opened on the current line, read once the line ends. */
interface PendingHeredoc {
  delimiter: string;
  /** `<<-` strips the tabs that indent the body and the delimiter. */
  stripTabs: boolean;
  /** A quoted delimiter keeps the body as written; a bare one fills in `$` and backticks. */
  quoted: boolean;
  /** The delimiter still holds a quote, a backslash or a backtick: bash may end it elsewhere. */
  unclear: boolean;
}

/** The characters a backslash quotes inside double quotes; before any other it stays. */
const DOUBLE_QUOTE_ESCAPES = new Set(["$", "`", '"', "\\", "\n"]);

/** One double-quoted stretch of a delimiter, its quotes removed as bash removes them. */
function readDoubleQuotedWord({ command, open }: { command: string; open: number }) {
  let text = "";
  let cursor = open + 1;
  while (cursor < command.length && command[cursor] !== '"') {
    const escaped = command[cursor] === "\\" && DOUBLE_QUOTE_ESCAPES.has(command[cursor + 1]!);
    // A backslash-newline is kept as a backslash, which leaves the delimiter unclear.
    if (escaped) text += command[cursor + 1] === "\n" ? "\\" : command[cursor + 1];
    else text += command[cursor];
    cursor += escaped ? 2 : 1;
  }
  return cursor < command.length ? { text, end: cursor + 1 } : null;
}

/** One stretch of a delimiter word from `cursor`: its text once bash removes the quotes. */
function readDelimiterStretch({ command, cursor }: { command: string; cursor: number }) {
  const char = command[cursor]!;
  if (char === "'") {
    const close = command.indexOf("'", cursor + 1);
    return close === -1
      ? null
      : { text: command.slice(cursor + 1, close), end: close + 1, quoted: true };
  }
  if (char === '"') {
    const read = readDoubleQuotedWord({ command, open: cursor });
    return read === null ? null : { ...read, quoted: true };
  }
  // A backslash-newline joins the delimiter with the next line; it is left unclear.
  if (char === "\\" && cursor + 1 < command.length) {
    const text = command[cursor + 1] === "\n" ? "\\" : command[cursor + 1]!;
    return { text, end: cursor + 2, quoted: true };
  }
  // `$'...'` and `$"..."` are a quoting of their own; the delimiter they make is left unclear.
  const dollarQuote = char === "$" && (command[cursor + 1] === "'" || command[cursor + 1] === '"');
  return { text: dollarQuote ? "$'" : char, end: cursor + 1, quoted: false };
}

/** Where a `<<` operator's delimiter word ends, and the word as bash reads it. */
function readHeredocOpener(
  command: string,
  index: number,
): { heredoc: PendingHeredoc; end: number } | null {
  let cursor = index + 2;
  const stripTabs = command[cursor] === "-";
  if (stripTabs) cursor += 1;
  while (cursor < command.length && (command[cursor] === " " || command[cursor] === "\t")) {
    cursor += 1;
  }
  let delimiter = "";
  let quoted = false;
  while (cursor < command.length && !WORD_END.test(command[cursor]!)) {
    const stretch = readDelimiterStretch({ command, cursor });
    if (stretch === null) return null;
    delimiter += stretch.text;
    quoted ||= stretch.quoted;
    cursor = stretch.end;
  }
  if (delimiter === "") return null;
  const unclear = /['"\\`]/.test(delimiter);
  return { heredoc: { delimiter, stripTabs, quoted, unclear }, end: cursor };
}

/**
 * Where a here-document's body ends: the index just past its delimiter line,
 * or the end of the command when the delimiter never comes.
 */
function readHeredocBody(command: string, start: number, heredoc: PendingHeredoc): number {
  let cursor = start;
  while (cursor < command.length) {
    const newline = command.indexOf("\n", cursor);
    const lineEnd = newline === -1 ? command.length : newline;
    const line = command.slice(cursor, lineEnd);
    const word = heredoc.stripTabs ? line.replace(/^\t+/, "") : line;
    if (word === heredoc.delimiter) return lineEnd;
    cursor = lineEnd + 1;
  }
  return command.length;
}

const ANSI_ESCAPES: Readonly<Record<string, string>> = {
  a: "\x07",
  b: "\b",
  e: "\x1b",
  E: "\x1b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
  v: "\v",
  "\\": "\\",
  "'": "'",
  '"': '"',
  "?": "?",
};

/** The text one backslash escape of `$'...'` stands for, or null for one not read here. */
function ansiEscapeAt(command: string, at: number): { text: string; width: number } | null {
  const letter = command[at + 1] ?? "";
  const simple = ANSI_ESCAPES[letter];
  if (simple !== undefined) return { text: simple, width: 2 };
  const coded =
    /^(?:x([0-9A-Fa-f]{1,2})|u([0-9A-Fa-f]{1,4})|U([0-9A-Fa-f]{1,8})|([0-7]{1,3}))/.exec(
      command.slice(at + 1),
    );
  if (coded === null) return null;
  const value = parseInt(coded[1] ?? coded[2] ?? coded[3] ?? "", 16);
  const code = coded[4] === undefined ? value : parseInt(coded[4], 8);
  if (!Number.isFinite(code) || code > 0x10ffff || code === 0) return null;
  return { text: String.fromCodePoint(code), width: coded[0].length + 1 };
}

/** One pass over a command, holding the part and token being read. */
class CommandScanner {
  private readonly command: string;
  private readonly parts: CommandPart[] = [];
  private hasSubstitution = false;
  private hasExpansion = false;
  private unclear = false;
  private heredocs: PendingHeredoc[] = [];
  private partStart = 0;
  private tokens: string[] = [];
  private quoted: boolean[] = [];
  private redirectTarget: boolean[] = [];
  private globbed: boolean[] = [];
  private expands: boolean[] = [];
  private braced: boolean[] = [];
  private token = "";
  private tokenOpen = false;
  private tokenQuoted = false;
  private tokenBare = false;
  private tokenGlobbed = false;
  private tokenExpands = false;
  private tokenBraced = false;
  /** How deep the scan is inside a command or process substitution's brackets. */
  private substitutionDepth = 0;
  private redirectPending = false;
  private hasRedirect = false;
  private index = 0;

  constructor(command: string) {
    this.command = command;
  }

  parse(): ParsedCommand {
    while (this.index < this.command.length) this.step();
    this.endPart(this.command.length);
    return {
      parts: this.parts,
      hasSubstitution: this.hasSubstitution,
      hasExpansion: this.hasExpansion,
      unclear: this.unclear || this.heredocs.some((heredoc) => heredoc.unclear),
    };
  }

  private get next(): string | undefined {
    return this.command[this.index + 1];
  }

  private step(): void {
    const char = this.command[this.index]!;
    if (char === "#" && !this.tokenOpen) return this.skipComment();
    if (char === "'") return this.readSingleQuoted();
    if (char === '"') return this.readDoubleQuoted();
    if (char === "\\" && this.index + 1 < this.command.length) return this.readEscaped();
    if (char === "$" && this.next === "'") return this.readAnsiQuoted();
    if (char === "$" && this.next === '"') {
      this.hasExpansion = true;
      this.index += 1;
      return this.readDoubleQuoted();
    }
    if (char === "$" && this.next === "(") {
      this.hasSubstitution = true;
      this.substitutionDepth += 1;
      return this.appendBare("$(", 2);
    }
    if (char === "`") {
      this.hasSubstitution = true;
      return this.appendBare(char, 1);
    }
    if (char === "$" && EXPANSION_AFTER_DOLLAR.test(this.next ?? "")) {
      this.hasExpansion = true;
      return this.appendBare(char, 1);
    }
    this.stepRedirect(char);
  }

  private stepRedirect(char: string): void {
    if (this.readDuplication(char)) return;
    if ((char === "<" || char === ">") && this.next === "(") {
      this.hasSubstitution = true;
      this.hasRedirect = true;
      this.substitutionDepth += 1;
      this.index += 2;
      return;
    }
    const heredocOperator =
      char === "<" && this.next === "<" && this.command[this.index + 2] !== "<";
    if (heredocOperator && this.openHeredoc()) return;
    if (char === ">" || char === "<") {
      this.endToken();
      return this.startRedirect(1);
    }
    // `2>file` and `&>file`: the digit or ampersand belongs to the redirect.
    if (/[0-9&]/.test(char) && this.next === ">" && !this.tokenOpen) return this.startRedirect(2);
    this.stepSeparator(char);
  }

  private stepSeparator(char: string): void {
    const operator = OPERATORS.find((entry) => this.command.startsWith(entry, this.index));
    if (operator === "\n" && this.heredocs.length > 0) return this.endLineWithHeredocs();
    if (operator) {
      this.endPart(this.index);
      this.index += operator.length;
      this.partStart = this.index;
      return;
    }
    if (char === " " || char === "\t") {
      this.endToken();
      this.index += 1;
      if (!this.tokenOpen && this.tokens.length === 0) this.partStart = this.index;
      return;
    }
    // Inside a substitution a bracket belongs to it, and the word goes on after it.
    if (this.substitutionDepth > 0 && (char === "(" || char === ")")) {
      this.substitutionDepth += char === "(" ? 1 : -1;
      return this.appendBare(char, 1);
    }
    // A bare parenthesis is a word of its own to bash, stuck to a word or not.
    if (char === "(" || char === ")") {
      this.endToken();
      this.appendBare(char, 1);
      return this.endToken();
    }
    this.markExpansion(char);
    this.appendBare(char, 1);
  }

  /** A brace list, a `~user` or a leading wildcard, read where the word is bare. */
  private markExpansion(char: string): void {
    if (char === "{" && startsBraceList(this.command.slice(this.index))) {
      this.hasExpansion = true;
      this.tokenBraced = true;
    }
    // A wildcard can make an option when nothing but a dash, or nothing at all, comes before it.
    const optionShaped = this.token === "" || this.token.startsWith("-");
    const wildcard = char === "*" || char === "?" || char === "[";
    if (wildcard) this.tokenExpands = true;
    if (wildcard && optionShaped) this.tokenGlobbed = true;
    if (this.tokenOpen) return;
    if (char === "~" && TILDE_PREFIX.test(this.command.slice(this.index))) this.hasExpansion = true;
  }

  private appendBare(text: string, width: number): void {
    this.token += text;
    this.tokenOpen = true;
    this.tokenBare = true;
    this.index += width;
  }

  /** A `#` that starts a word comments out the rest of the line, quotes and `<<` included. */
  private skipComment(): void {
    const newline = this.command.indexOf("\n", this.index);
    this.index = newline === -1 ? this.command.length : newline;
  }

  /** A backslash keeps the next character; before a newline both go, joining the lines. */
  private readEscaped(): void {
    if (this.next === "\n") {
      this.noteJoinedLine(this.index);
      this.index += 2;
      return;
    }
    this.appendBare(this.command[this.index + 1]!, 2);
  }

  private readSingleQuoted(): void {
    const close = this.command.indexOf("'", this.index + 1);
    const end = close === -1 ? this.command.length : close;
    this.token += this.command.slice(this.index + 1, end);
    this.tokenOpen = true;
    this.tokenQuoted = true;
    this.index = end + 1;
  }

  /** `$'...'`: quoted text with backslash escapes, decoded as bash decodes them. */
  private readAnsiQuoted(): void {
    const { command } = this;
    this.hasExpansion = true;
    let cursor = this.index + 2;
    while (cursor < command.length && command[cursor] !== "'") {
      if (command[cursor] !== "\\") {
        this.token += command[cursor];
        cursor += 1;
        continue;
      }
      const escape = ansiEscapeAt(command, cursor);
      if (escape === null) this.unclear = true;
      this.token += escape?.text ?? "";
      cursor += escape?.width ?? 2;
    }
    this.tokenOpen = true;
    this.tokenQuoted = true;
    this.index = cursor + 1;
  }

  private readDoubleQuoted(): void {
    const { command } = this;
    let cursor = this.index + 1;
    while (cursor < command.length && command[cursor] !== '"') {
      if (command[cursor] === "\\" && DOUBLE_QUOTE_ESCAPES.has(command[cursor + 1]!)) {
        if (command[cursor + 1] === "\n") this.noteJoinedLine(cursor);
        else this.token += command[cursor + 1];
        cursor += 2;
        continue;
      }
      this.noteDoubleQuotedValue(cursor);
      this.token += command[cursor];
      cursor += 1;
    }
    this.tokenOpen = true;
    this.tokenQuoted = true;
    this.index = cursor + 1;
  }

  /** A backslash-newline after a blank joins blanks; elsewhere it makes a word bash reads anew. */
  private noteJoinedLine(backslash: number): void {
    const before = this.command[backslash - 1];
    if (before !== " " && before !== "\t") this.unclear = true;
  }

  /** A `$` or a backtick inside double quotes still fills in a value when bash runs it. */
  private noteDoubleQuotedValue(cursor: number): void {
    const char = this.command[cursor];
    const after = this.command[cursor + 1] ?? "";
    if (char === "`" || (char === "$" && after === "(")) this.hasSubstitution = true;
    if (char === "$" && EXPANSION_AFTER_DOLLAR.test(after)) this.hasExpansion = true;
  }

  /**
   * `2>&1` and `>&2` copy one output to another, as one redirect with no target.
   * When a word character follows at once, bash reads a file name there: unclear.
   */
  private readDuplication(char: string): boolean {
    if (char !== ">" && (this.tokenOpen || !/[0-9]/.test(char))) return false;
    const copy = outputCopyAt(this.command, this.index);
    if (copy === null) return false;
    this.endToken();
    if (!copy.clean) {
      // `>&2/out.log` writes the file `2/out.log`: the whole word is its target, and it asks.
      this.unclear = true;
      this.startRedirect(this.command.indexOf("&", this.index) + 1 - this.index);
      return true;
    }
    // Copying one output to another writes no file, so it is not counted as a redirect.
    this.index += copy.width;
    return true;
  }

  private startRedirect(width: number): void {
    this.hasRedirect = true;
    this.redirectPending = true;
    this.index += width;
    // `>|` writes over a file as `>` does; the bar belongs to the redirect.
    if (this.command[this.index - 1] === ">" && this.command[this.index] === "|") this.index += 1;
  }

  /** Whether a `<<` here opened a here-document; a malformed one reads as a redirect. */
  private openHeredoc(): boolean {
    const opener = readHeredocOpener(this.command, this.index);
    if (!opener) return false;
    this.endToken();
    this.heredocs.push(opener.heredoc);
    this.index = opener.end;
    return true;
  }

  /** The line ends and the bodies it announced follow, one after another. */
  private endLineWithHeredocs(): void {
    let end = this.index + 1;
    for (const heredoc of this.heredocs) {
      const start = end;
      end = readHeredocBody(this.command, end, heredoc);
      const body = this.command.slice(start, end);
      if (!heredoc.quoted && /[$`]/.test(body)) this.hasExpansion = true;
      if (heredoc.unclear || (!heredoc.quoted && body.includes("\\\n"))) this.unclear = true;
    }
    this.heredocs = [];
    this.endPart(end);
    this.index = Math.min(end + 1, this.command.length);
    this.partStart = this.index;
  }

  private endToken(): void {
    if (!this.tokenOpen) return;
    this.tokens.push(this.token);
    this.quoted.push(this.tokenQuoted && !this.tokenBare);
    this.redirectTarget.push(this.redirectPending);
    this.globbed.push(this.tokenGlobbed);
    this.expands.push(this.tokenExpands);
    this.braced.push(this.tokenBraced);
    this.token = "";
    this.tokenOpen = false;
    this.tokenQuoted = false;
    this.tokenBare = false;
    this.tokenGlobbed = false;
    this.tokenExpands = false;
    this.tokenBraced = false;
    this.redirectPending = false;
  }

  private endPart(end: number): void {
    this.endToken();
    const text = this.command.slice(this.partStart, end).trim();
    if (this.tokens.length > 0 || text !== "") {
      const { tokens, quoted, redirectTarget, globbed, expands, braced, hasRedirect } = this;
      this.parts.push({
        text,
        tokens,
        quoted,
        redirectTarget,
        globbed,
        expands,
        braced,
        hasRedirect,
      });
    }
    this.tokens = [];
    this.quoted = [];
    this.redirectTarget = [];
    this.globbed = [];
    this.expands = [];
    this.braced = [];
    this.redirectPending = false;
    this.hasRedirect = false;
  }
}

/**
 * Splits a command into its parts and their tokens. Quotes are honored, so
 * `echo "a && b"` is one part. A substitution is reported rather than
 * parsed, since what it expands to is not knowable here.
 */
export function parseCommand(command: string): ParsedCommand {
  return new CommandScanner(command).parse();
}

/**
 * Interpreter names that run the same program under two spellings, so a
 * grant on one spelling covers the other. Grants only: the read-only set
 * and refusals still see the name the command actually wrote.
 */
export const INTERPRETER_ALIASES: ReadonlyMap<string, string> = new Map([
  ["python", "python"],
  ["python3", "python"],
  ["node", "node"],
  ["nodejs", "node"],
  ["pip", "pip"],
  ["pip3", "pip"],
]);

/** The name a grant is keyed on. An interpreter alias folds into one name. */
export function grantName(name: string): string {
  return INTERPRETER_ALIASES.get(name) ?? name;
}

/**
 * The pattern "allow for this session" would grant: the program and its
 * first argument, so `git commit` grants commits, not every git command.
 */
export function grantPatternFor({
  tokens,
  quoted = [],
  context = NO_CONTEXT,
  code,
}: {
  tokens: string[];
  quoted?: boolean[];
  context?: CommandContext;
  /** The whole line, input included, for a part that may run code given to it. */
  code?: CodeLine;
}): string {
  if (code !== undefined && runsCode(code)) return `${EXACT_COMMAND}${code.line}`;
  const name = grantName(tokens[0] ?? "");
  if (name === "git") {
    const form = gitGrantForm({ args: tokens.slice(1), context });
    if (form !== null) return form.pattern;
  }
  const argument = tokens[1];
  if (argument === undefined || argument === "" || quoted[1] === true) {
    return `${name} *`;
  }
  return `${name} ${argument}`;
}

/** True when the session grants cover this command part. */
export function grantsAllow({
  tokens,
  quoted,
  grants,
  context = NO_CONTEXT,
  code,
}: {
  tokens: string[];
  quoted?: boolean[];
  grants: ReadonlySet<string>;
  context?: CommandContext;
  code?: CodeLine;
}): boolean {
  const name = tokens[0];
  if (name === undefined || name === "") return false;
  const pattern = grantPatternFor({
    tokens,
    context,
    ...(quoted === undefined ? {} : { quoted }),
    ...(code === undefined ? {} : { code }),
  });
  if (pattern.startsWith(EXACT_COMMAND)) return grants.has(pattern);
  return grants.has(pattern) || grants.has(`${grantName(name)} *`);
}

/** The start of a grant that covers one exact line, for a program that runs code given to it. */
export const EXACT_COMMAND = "only this exact command: ";

/** How a shell or interpreter takes code on its line, and its options that take a value. */
interface CodeOptions {
  code: RegExp;
  values: RegExp;
}

const SHELL: CodeOptions = {
  code: /^-[A-Za-z]*[cs]/,
  values: /^[-+][A-Za-z]*[oO]$|^--(?:rcfile|init-file)$/,
};
const SCRIPT = (code: RegExp, values = /^$/): CodeOptions => ({ code, values });

/** Shells and interpreters by name, with the options that hand them code on the line. */
const CODE_OPTIONS: ReadonlyMap<string, CodeOptions> = new Map([
  ...["bash", "sh", "zsh", "dash", "ksh"].map((name) => [name, SHELL] as const),
  ["python", SCRIPT(/^-[A-Za-z]*c/, /^-[WX]$/)],
  ["node", SCRIPT(/^(?:-[A-Za-z]*[ep]|--eval|--print)/, /^(?:-r|--require|--import|--loader)$/)],
  ["perl", SCRIPT(/^-[A-Za-z]*[eE]/, /^-[IM]$/)],
  ["ruby", SCRIPT(/^-[A-Za-z]*e/, /^-[rI]$/)],
  ["php", SCRIPT(/^-r/)],
  ...["bun", "tsx", "deno"].map((name) => [name, SCRIPT(/^(?:-[ep]|--eval|--print)/)] as const),
  ["osascript", SCRIPT(/^-e/)],
]);

/** A program's name as written in any word: its file name, a version at its end left off. */
const programName = (word: string): string =>
  grantName(path.basename(word).replace(/(?<=[a-z])[\d.]+$/, ""));

/** What follows a program: its code option or a lone dash, an operand, or nothing at all. */
function codeAfter({ words, options }: { words: string[]; options: CodeOptions }) {
  for (let at = 0; at < words.length; at += 1) {
    const word = words[at]!;
    if (word === "-" || options.code.test(word)) return "code";
    if (options.values.test(word)) at += 1;
    else if (!word.startsWith("-")) return "operand";
  }
  return "nothing";
}

/**
 * True when a part runs code written on its line or fed to its input, not a file: a
 * shell or interpreter anywhere on the line with a code option or a lone dash before its
 * first operand, or no operand and input fed to it. Eval only as the first word.
 */
function runsCode({ words: tokens, fed }: CodeLine): boolean {
  const [first = "", ...rest] = tokens;
  if (first === "eval" || (first === "uv" && rest[0] === "run" && rest[1] === "-")) return true;
  return tokens.some((token, index) => {
    const name = programName(token);
    const after = tokens.slice(index + 1);
    if (name === "deno" && after[0] === "eval") return true;
    const options = CODE_OPTIONS.get(name);
    if (options === undefined) return false;
    const found = codeAfter({ words: after, options });
    return found === "code" || (found === "nothing" && fed);
  });
}

/** A part read for the code it may run: the line, its words without redirects, and its input. */
interface CodeLine {
  line: string;
  words: string[];
  fed: boolean;
}

/** The part as a code line; it is fed by a pipe, a `<`, a here-document or a here-string. */
function codeLineOf({ part, line }: { part: CommandPart; line: string }): CodeLine {
  const before = line.slice(0, Math.max(0, line.indexOf(part.text))).trimEnd();
  const piped = before.endsWith("|") && !before.endsWith("||");
  return {
    line,
    words: part.tokens.filter((_, index) => part.redirectTarget[index] !== true),
    fed: piped || /<(?![(&])/.test(part.text),
  };
}

/**
 * The git form a card names: the asking form's pattern names the destructive
 * form, the unnamed options and a repository in a folder together; unnamed
 * options lead the reason, then the destructive form.
 */
function gitGrantForm({
  args,
  context,
}: {
  args: string[];
  context: CommandContext;
}): GitAsking | null {
  const { isDirectory, isGitPath, isUnquotedWildcard } = context;
  const asking = gitAskingForm({
    args,
    isDirectory,
    ...(isGitPath ? { isGitPath } : {}),
    ...(isUnquotedWildcard ? { isUnquotedWildcard } : {}),
  });
  const destructive = gitDestructiveForm(args);
  if (asking === null)
    return destructive === null ? null : { ...destructive, effects: [destructive.effect] };
  if (destructive === null) return asking;
  const effect = asking.effect === "unnamed_git_option" ? asking.effect : destructive.effect;
  // A config write the destructive form already names (`--global`) is said once.
  const more = asking.effects.filter((entry) => entry !== "changes_repository");
  return { effect, pattern: asking.pattern, effects: [destructive.effect, ...more] };
}

/** True when the token names a program by its path rather than by its name. */
const namesAPath = (token: string): boolean => token.includes("/") || token.includes("\\");

const isEnvironmentAssignment = (token: string): boolean => /^[A-Za-z_][A-Za-z0-9_]*=/.test(token);

/** What deciding a command needs to know about the folder beyond its words. */
export interface CommandContext {
  /** What the folder makes of a part that would otherwise run without a card, or null. */
  folderEffect?: (part: CommandPart) => CommandEffect | null;
  /** Whether a path, relative to the folder, is a directory. */
  isDirectory: (relative: string) => boolean;
  /** Whether a word names a path in a git directory, as the file tools judge a write. */
  isGitPath?: (word: string, asLink?: boolean) => boolean;
  /** Whether a word is a wildcard the shell expands, not a quoted one. */
  isUnquotedWildcard?: (word: string) => boolean;
}

const NO_CONTEXT: CommandContext = { isDirectory: () => false };

/**
 * True when a word that starts with an unquoted wildcard sits where an option
 * could, for a command whose options can write or run a program: the shell
 * may expand it to a file named like one, which the parse never sees.
 */
function wildcardCouldBeAnOption(part: CommandPart): boolean {
  const name = part.tokens[0] ?? "";
  const optionsMatter = name === "git" || READ_ONLY_COMMAND_RULES.get(name)?.wildcardAsks;
  if (!optionsMatter) return false;
  // `git stash` passes `--` on to `log` and `diff` without ending its own options there.
  const stash = name === "git" && part.tokens.includes("stash");
  const endOfOptions = stash ? -1 : part.tokens.indexOf("--");
  return (part.globbed ?? []).some(
    (globbed, index) => globbed && (endOfOptions === -1 || index < endOfOptions),
  );
}

/**
 * True when the shape of a part keeps it from running on its own whatever its
 * command: a leading assignment, a redirect, a write or directory flag, a
 * program named by its path, or a wildcard where an option could stand.
 */
function hasAskingShape(part: CommandPart): boolean {
  const [name = "", ...args] = part.tokens;
  if (name === "" || isEnvironmentAssignment(name) || namesAPath(name)) return true;
  if (part.hasRedirect) return true;
  const flagged = (argument: string): boolean =>
    WRITE_FLAGS.has(argument) || DIRECTORY_FLAGS.has(argument);
  if (args.some(flagged)) return true;
  return wildcardCouldBeAnOption(part);
}

/**
 * True when this part runs on its own, with no card. What the part does
 * with the machine is a separate question, answered by `effectOf`.
 */
function isReadOnlyPart({
  part,
  context = NO_CONTEXT,
}: {
  part: CommandPart;
  context?: CommandContext;
}): boolean {
  const [name, ...args] = part.tokens;
  if (name === undefined || hasAskingShape(part)) return false;

  if (name === "git") {
    return isReadOnlyGit({
      args,
      isDirectory: context.isDirectory,
      isGitPath: context.isGitPath,
      isUnquotedWildcard: context.isUnquotedWildcard,
    });
  }

  if (name === "gh") {
    return READ_ONLY_GH_ARGUMENTS.some((allowed) => allowed.join(" ") === args.join(" "));
  }

  if (VERSION_ONLY_COMMANDS.has(name)) {
    return args.length === 1 && VERSION_ARGUMENTS.has(args[0]!);
  }

  if (!READ_ONLY_COMMANDS.has(name)) return false;

  // The environment holds the keys of every tool on this machine, so printing
  // it is a read of secrets whichever command prints it.
  if (name === "printenv") return false;
  if (name === "env") return isReadOnlyEnv(part);

  if (TEXT_ONLY_COMMANDS.has(name)) return true;
  if (name === "printf") return printsItsFormat(part);
  // `date 01021530` sets the clock; only a `+` format is a word it reads.
  if (name === "date" && setsTheClock(args)) return false;
  const rule = READ_ONLY_COMMAND_RULES.get(name);
  if (rule === undefined) return false;
  return commandRuleAllows({ args, ...rule });
}

/** A `printf` format made of text and of conversions that print a value. */
const PRINTING_FORMAT = /^(?!-v)(?:[^%]|%%|%[-+ #0-9.*]*[sdiouxXeEfFgGcbq])*$/;

/** True when a `printf` only prints, and its format is written in the command. */
function printsItsFormat({ tokens, quoted }: CommandPart): boolean {
  const at = tokens[1] === "--" ? 2 : 1;
  const format = tokens[at];
  if (format === undefined) return false;
  if (quoted[at] !== true && /[*?[]/.test(format)) return false;
  return PRINTING_FORMAT.test(format);
}

function setsTheClock(args: string[]): boolean {
  const rule = READ_ONLY_COMMAND_RULES.get("date");
  if (rule === undefined) return true;
  const { operands } = readGitOptions({ rest: args, options: rule.options });
  return operands.some((operand) => !operand.startsWith("+"));
}

function commandRuleAllows({
  args,
  options,
  maxOperands,
}: {
  args: string[];
  options: GitOptionSet;
  maxOperands?: number;
}): boolean {
  const { unnamed, operands } = readGitOptions({ rest: args, options, readOnlyCommand: true });
  if (unnamed !== null) return false;
  // A wildcard could stand for more operands than the cap, the last one written to.
  const wildcard = args.some((argument) => /[*?[]/.test(argument));
  return maxOperands === undefined || (operands.length <= maxOperands && !wildcard);
}

/**
 * True when this part runs with no card at all: a read-only command, or a git
 * command in a form that is not destructive. The second one writes, so
 * `isReadOnlyPart` stays the narrower answer.
 */
export function runsWithoutACard({
  part,
  context = NO_CONTEXT,
}: {
  part: CommandPart;
  context?: CommandContext;
}): boolean {
  if (isReadOnlyPart({ part, context })) return true;
  const [name, ...args] = part.tokens;
  if (name !== "git") return false;
  if (part.hasRedirect) return false;
  if (wildcardCouldBeAnOption(part)) return false;
  for (const argument of args) {
    if (WRITE_FLAGS.has(argument)) return false;
  }
  for (const argument of args) {
    if (DIRECTORY_FLAGS.has(argument)) return false;
  }
  return gitRunsWithoutAsking({
    args,
    isDirectory: context.isDirectory,
    isGitPath: context.isGitPath,
    isUnquotedWildcard: context.isUnquotedWildcard,
  });
}

/**
 * True when an argument carries one of these options, however it is
 * written: a short option can attach to its value or combine with others,
 * so `sort -o out`, `sort -oout` and `sort --output=out` all write a file.
 */
export function carriesOption(argument: string, options: ReadonlySet<string>): boolean {
  if (!argument.startsWith("-") || argument === "-" || argument === "--") {
    return false;
  }
  if (argument.startsWith("--")) return options.has(argument.split("=")[0]!);
  const letters = argument.slice(1);
  for (const option of options) {
    if (option.startsWith("--") || option.length !== 2) continue;
    const suffix = option.slice(1);
    if (letters.includes(suffix)) return true;
  }
  return false;
}

/**
 * True when a git command only reads the repository: a read-only subcommand
 * with a write operand still writes.
 */
export function isReadOnlyGit({
  args,
  isDirectory = () => false,
  isGitPath,
  isUnquotedWildcard,
}: {
  args: string[];
  isDirectory?: (relative: string) => boolean;
  isGitPath?: (word: string, asLink?: boolean) => boolean;
  isUnquotedWildcard?: (word: string) => boolean;
}): boolean {
  for (const argument of args) {
    if (GIT_WRITE_ARGUMENTS.has(argument)) return false;
  }
  const askingForm = gitAskingForm({
    args,
    isDirectory,
    ...(isGitPath ? { isGitPath } : {}),
    ...(isUnquotedWildcard ? { isUnquotedWildcard } : {}),
  });
  if (askingForm !== null) return false;
  const { subcommand, rest } = readGitCommandLine(args);
  if (subcommand === undefined) return VERSION_ARGUMENTS.has(args[0] ?? "");
  const operands = rest.filter((argument) => !argument.startsWith("-"));
  const rule = GIT_OPERAND_RULES.get(subcommand);
  if (rule !== undefined) return isReadOnlyGitOperation({ rule, args, operands });
  return READ_ONLY_GIT_SUBCOMMANDS.has(subcommand);
}

/** A subcommand with an operand rule reads only when listing, bare, or given a read verb. */
function isReadOnlyGitOperation({
  rule,
  args,
  operands,
}: {
  rule: NonNullable<ReturnType<typeof GIT_OPERAND_RULES.get>>;
  args: string[];
  operands: string[];
}): boolean {
  if (rule.lists === true) {
    for (const argument of args) {
      const flagName = argument.split("=")[0]!;
      if (GIT_LIST_OPTIONS.has(flagName)) return true;
    }
  }
  if (operands.length === 0) return rule.bare;
  if (rule.refs !== undefined && operands.length <= rule.refs) return true;
  return operands.length <= 2 && rule.verbs.has(operands[0]!);
}

/**
 * True when an `env` invocation only prepares the environment of a command
 * that is itself read-only. The forms written in `envCommandStart` are the
 * only ones that run without a question.
 */
export function isReadOnlyEnv(part: CommandPart): boolean {
  const start = envCommandStart(part.tokens);
  if (start === null || start >= part.tokens.length) return false;
  if (envDropsGitSettings(part.tokens.slice(1, start))) return false;
  const assignments = part.tokens.slice(1, start).filter(isEnvironmentAssignment);
  if (!assignments.every(isReadingVariable)) return false;
  return isReadOnlyPart({
    part: {
      ...part,
      tokens: part.tokens.slice(start),
      quoted: part.quoted.slice(start),
      redirectTarget: part.redirectTarget.slice(start),
      globbed: part.globbed?.slice(start),
      expands: part.expands?.slice(start),
      braced: part.braced?.slice(start),
    },
  });
}

/**
 * Where the command an `env` runs starts, the token length when there is
 * none, and null when the arguments are not understood.
 */
export function envCommandStart(tokens: string[]): number | null {
  let index = 1;
  while (index < tokens.length) {
    const token = tokens[index]!;
    if (!token.startsWith("-")) {
      if (isEnvironmentAssignment(token)) {
        index += 1;
        continue;
      }
      return index;
    }
    const flag = token.split("=")[0]!;
    if (!ENV_UNDERSTOOD_OPTIONS.has(flag)) return null;
    // `-u NAME` and `--unset NAME` name a variable in the next token.
    if ((flag === "-u" || flag === "--unset") && !token.includes("=")) {
      index += 1;
    }
    index += 1;
  }
  return tokens.length;
}

// ---------------------------------------------------------------------------
// What a command changes
// ---------------------------------------------------------------------------

/**
 * What one part of a command does to the machine. The card's reason is built
 * from these classes rather than restating the command, so it says what the
 * answer allows.
 */
export type CommandEffect =
  | "discards_work"
  | "rewrites_history"
  | "rewrites_remote_history"
  | "deletes_remote_branch"
  | "changes_git_settings"
  | "writes_files"
  | "changes_repository"
  | "reaches_network"
  | "installs_packages"
  | "runs_checks"
  | "reads_environment"
  | "unnamed_git_option"
  | "reaches_local_repository"
  | "writes_git_directory"
  | "wildcard_in_git_change"
  | "wildcard_option"
  | "unnamed_option"
  | "compares_folders"
  | "compares_plain_files"
  | "follows_outside_link"
  | "reads_secret_match"
  | "reads_changed_file"
  | "runs_program";

/** The clause each class contributes to the reason sentence. */
const EFFECT_CLAUSES: Record<CommandEffect, string> = {
  discards_work: "discards work in the git repository",
  rewrites_history: "rewrites the history of the git repository",
  rewrites_remote_history: "rewrites history on the remote",
  deletes_remote_branch: "deletes a branch on the remote",
  changes_git_settings: "changes git settings outside this folder",
  writes_files: "writes files in the folder",
  changes_repository: "changes the git repository",
  reaches_network: "reaches the network",
  installs_packages: "installs packages",
  runs_checks: "runs the project's own checks",
  reads_environment: "prints the environment, which may hold secrets",
  unnamed_git_option: "uses a git option that is not on the list that runs without asking",
  reaches_local_repository: "reaches a git repository in a folder on this machine",
  writes_git_directory:
    "writes in the git directory, where git keeps the settings and hooks it runs",
  wildcard_in_git_change: "uses a wildcard in a git command that changes files",
  wildcard_option: "uses a wildcard the shell could turn into an option",
  unnamed_option: "uses an option that is not on the list that runs without asking",
  compares_folders:
    "compares something other than two files, such as whole folders, which may hold secrets",
  compares_plain_files:
    "runs git diff where git finds no repository, so it compares plain files, which may hold secrets",
  follows_outside_link: "uses a wildcard that can lead outside this folder",
  reads_secret_match: "uses a wildcard that matches a file that may hold secrets",
  reads_changed_file: "reads a file that a git command on the same line may replace",
  runs_program: "runs a program that is not read-only",
};

/** The order the clauses read in, whatever order the segments run in. */
const EFFECT_ORDER: readonly CommandEffect[] = [
  "discards_work",
  "rewrites_history",
  "rewrites_remote_history",
  "deletes_remote_branch",
  "changes_git_settings",
  "unnamed_git_option",
  "writes_files",
  "changes_repository",
  "writes_git_directory",
  "wildcard_in_git_change",
  "wildcard_option",
  "unnamed_option",
  "reaches_local_repository",
  "installs_packages",
  "reaches_network",
  "reads_environment",
  "compares_folders",
  "compares_plain_files",
  "follows_outside_link",
  "reads_secret_match",
  "reads_changed_file",
  "runs_checks",
  "runs_program",
];

/** Git subcommands that talk to a remote. */
const GIT_NETWORK_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "push",
  "pull",
  "fetch",
  "clone",
  "submodule",
  "ls-remote",
]);

/** Commands whose whole purpose is a request to another machine. */
const NETWORK_COMMANDS: ReadonlySet<string> = new Set([
  "curl",
  "wget",
  "ssh",
  "scp",
  "rsync",
  "gh",
  "docker",
  "npx",
]);

/** The verbs that make a package manager fetch and install. */
const INSTALL_VERBS: ReadonlySet<string> = new Set([
  "install",
  "add",
  "sync",
  "ci",
  "update",
  "upgrade",
  "get",
]);

/** Package managers, which install with a verb and run scripts without one. */
const PACKAGE_MANAGERS: ReadonlySet<string> = new Set([
  "npm",
  "pnpm",
  "yarn",
  "bun",
  "pip",
  "pip3",
  "uv",
  "poetry",
  "cargo",
  "go",
  "brew",
]);

/** Tokens that name a check the project runs on itself. */
const CHECK_TOKENS: ReadonlySet<string> = new Set([
  "test",
  "tests",
  "typecheck",
  "lint",
  "check",
  "pytest",
  "vitest",
  "jest",
  "mypy",
  "ruff",
  "eslint",
  "tsc",
  "compileall",
]);

/** Commands that create, move or remove files. */
const FILE_WRITE_COMMANDS: ReadonlySet<string> = new Set([
  "rm",
  "mv",
  "cp",
  "mkdir",
  "rmdir",
  "touch",
  "chmod",
  "chown",
  "ln",
  "tee",
  "sed",
  "truncate",
]);

/** True for `printenv`, and `env` with no command after its settings. */
function readsEnvironment(tokens: string[]): boolean {
  if (tokens[0] === "printenv") return true;
  return tokens[0] === "env" && envCommandStart(tokens) === tokens.length;
}

/** True when a read-only command carries an option its rule does not name. */
function hasUnnamedOption({ name, args }: { name: string; args: string[] }): boolean {
  const rule = READ_ONLY_COMMAND_RULES.get(name);
  if (rule === undefined) return false;
  return (
    readGitOptions({ rest: args, options: rule.options, readOnlyCommand: true }).unnamed !== null
  );
}

/** What one part of a command changes. */
export function effectOf({
  part,
  context = NO_CONTEXT,
}: {
  part: CommandPart;
  context?: CommandContext;
}): CommandEffect {
  const [name, ...args] = part.tokens;
  if (name === undefined || name === "") return "runs_program";
  if (part.hasRedirect) return "writes_files";
  if (args.some((argument) => WRITE_FLAGS.has(argument))) return "writes_files";

  const verb = args.find((argument) => !argument.startsWith("-"));

  if (readsEnvironment(part.tokens)) return "reads_environment";

  const folderEffect = context.folderEffect?.(part) ?? null;
  if (folderEffect !== null) return folderEffect;
  if (wildcardCouldBeAnOption(part)) return "wildcard_option";
  if (name === "git") return gitEffectOf({ args, verb, context });
  if (hasUnnamedOption({ name, args })) return "unnamed_option";
  if (PACKAGE_MANAGERS.has(name) && verb !== undefined && INSTALL_VERBS.has(verb)) {
    return "installs_packages";
  }
  if (args.some((argument) => CHECK_TOKENS.has(argument))) return "runs_checks";
  if (CHECK_TOKENS.has(name)) return "runs_checks";
  if (NETWORK_COMMANDS.has(name)) return "reaches_network";
  if (FILE_WRITE_COMMANDS.has(name)) return "writes_files";
  return "runs_program";
}

function gitEffectOf({
  args,
  verb,
  context,
}: {
  args: string[];
  verb: string | undefined;
  context: CommandContext;
}): CommandEffect {
  const form = gitGrantForm({ args, context });
  if (form !== null) return form.effect;
  if (verb !== undefined && GIT_NETWORK_SUBCOMMANDS.has(verb)) {
    return "reaches_network";
  }
  return "changes_repository";
}

/**
 * The reason the card shows: one sentence about what the answer allows. It
 * never quotes the command, since the card already renders it.
 */
export function reasonFor({
  parts,
  context = NO_CONTEXT,
}: {
  parts: CommandPart[];
  context?: CommandContext;
}): string {
  const effects = new Set(parts.map((part) => effectOf({ part, context })));
  for (const part of parts) {
    const git =
      part.tokens[0] === "git" ? gitGrantForm({ args: part.tokens.slice(1), context }) : null;
    for (const effect of git?.effects ?? []) effects.add(effect);
  }
  const clauses = EFFECT_ORDER.filter((effect) => effects.has(effect)).map(
    (effect) => EFFECT_CLAUSES[effect],
  );
  if (clauses.length === 0) return "This runs a command that is not read-only.";
  const last = clauses[clauses.length - 1]!;
  const sentence = clauses.length === 1 ? last : `${clauses.slice(0, -1).join(", ")} and ${last}`;
  return `This ${sentence}.`;
}

// ---------------------------------------------------------------------------
// The folder boundary
// ---------------------------------------------------------------------------

/**
 * The real path of a target that may not exist yet: the deepest part that
 * does exist is resolved through its symlinks and the rest is appended.
 */
const defaultRealpath = (target: string): string => {
  let current = path.resolve(target);
  const suffix: string[] = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(current), ...suffix.reverse());
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(target);
      suffix.push(path.basename(current));
      current = parent;
    }
  }
};

const isReadable = (target: string): boolean => {
  try {
    fs.accessSync(target, fs.constants.R_OK);
    return true;
  } catch {
    return false;
  }
};

const defaultIsDirectory = (target: string): boolean => {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
};

export interface PathCheck {
  /** Where the path leads, each step taken from where the one before it really leads. */
  resolved: string;
  /** Where the path leads read as written, `..` taken from the words before it, as `cd` does. */
  written: string;
  /** True when both readings stay in the folder. */
  inside: boolean;
  /** Whether the path goes through a link, and whether every link on it could be followed. */
  link: "none" | "followed" | "broken";
  /** Where a link on the path that cannot be followed leads by its own text, or null. */
  beyond: LinkEnd | null;
}

/** The place a link that cannot be followed would lead to, or unclear for a loop or no access. */
export type LinkEnd = { kind: "place"; place: string } | { kind: "unclear" };

/** Where a write to the path would land: the place a broken link leads to, else where it leads. */
export const placeOf = (check: PathCheck): string =>
  check.beyond?.kind === "place" ? check.beyond.place : check.resolved;

/** True when a link on the path loops or cannot be read, so where it leads is unknown. */
export const leadsNowhereKnown = (check: PathCheck): boolean => check.beyond?.kind === "unclear";

/** What one step of a path is: a link that can be followed, one that cannot, or no link. */
function linkAt(step: string): PathCheck["link"] {
  const kind = stepAt(step);
  return kind === "missing" || kind === "plain" ? "none" : kind;
}

/** One step of a path as the disk has it: missing, a plain entry, or a link. */
type Step = "missing" | "plain" | "followed" | "broken";

function stepAt(step: string): Step {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(step);
  } catch {
    return "missing";
  }
  if (!stat.isSymbolicLink()) return "plain";
  try {
    fs.realpathSync.native(step);
    return "followed";
  } catch {
    return "broken";
  }
}

/** True when a real path is the shared folder or inside it. */
const isInsideRoot = ({
  target,
  root,
  realpath = defaultRealpath,
}: {
  target: string;
  root: string;
  realpath?: (value: string) => string;
}): boolean => {
  const rootReal = realpath(root);
  return target === rootReal || target.startsWith(`${rootReal}${path.sep}`);
};

/** Where a path argument really points, and whether that is inside the folder. */
export function resolvePathInsideRoot({
  target,
  root,
  realpath = defaultRealpath,
  homedir,
}: {
  target: string;
  root: string;
  realpath?: (value: string) => string;
  homedir?: string;
}): PathCheck {
  const home = homedir ?? process.env.HOME ?? "";
  const expanded =
    target === "~" || target.startsWith("~/") ? path.join(home, target.slice(1)) : target;
  const rootReal = realpath(root);
  const walk = walkPath({ expanded, start: path.isAbsolute(expanded) ? "/" : rootReal, realpath });
  const resolved = realpath(walk.resolved);
  const written = realpath(path.resolve(root, expanded));
  const inside = [resolved, written].every((where) =>
    isInsideRoot({ target: where, root, realpath }),
  );
  const beyond = walk.broken === null ? null : beyondLink({ broken: walk.broken, realpath });
  return { resolved, written, inside, link: walk.link, beyond };
}

/** A link that cannot be followed, and the steps written after it. */
interface BrokenStep {
  at: string;
  rest: string[];
}

/** As many links as the system follows before it gives up on a path. */
const MAX_LINK_HOPS = 40;

/** Where a link that cannot be followed leads by its text, through any links after it. */
function beyondLink({
  broken,
  realpath,
  hops = 0,
}: {
  broken: BrokenStep;
  realpath: (value: string) => string;
  hops?: number;
}): LinkEnd {
  let text: string;
  try {
    text = fs.readlinkSync(broken.at);
  } catch {
    return { kind: "unclear" };
  }
  // The text is walked from the link's folder step by step: a link before `..` is followed first.
  const expanded = [text, ...broken.rest].join("/");
  const start = path.isAbsolute(text) ? "/" : path.dirname(broken.at);
  const walk = walkPath({ expanded, start, realpath });
  if (walk.broken !== null) {
    if (hops >= MAX_LINK_HOPS) return { kind: "unclear" };
    return beyondLink({ broken: walk.broken, realpath, hops: hops + 1 });
  }
  const place = realpath(walk.resolved);
  return missingStepIsAbsent(place) ? { kind: "place", place } : { kind: "unclear" };
}

/** True when the first step of the path that is not there is absent, not out of reach. */
function missingStepIsAbsent(place: string): boolean {
  for (let step = place; ; step = path.dirname(step)) {
    try {
      fs.lstatSync(step);
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") return false;
    }
    if (step === path.dirname(step)) return true;
  }
}

/**
 * The reading of a checked path that leaves the folder, or null. A link that cannot
 * be followed counts by where its text leads when the step opens it, as a read, a
 * write or a redirect does; a step that keeps the link, like `ls`, does not open it.
 */
export function readingOutside({
  check,
  root,
  realpath = defaultRealpath,
  opensLink,
}: {
  check: PathCheck;
  root: string;
  realpath?: (value: string) => string;
  opensLink: boolean;
}): string | null {
  if (!check.inside) {
    return isInsideRoot({ target: check.resolved, root, realpath })
      ? check.written
      : check.resolved;
  }
  if (!opensLink || check.beyond?.kind !== "place") return null;
  const { place } = check.beyond;
  return isInsideRoot({ target: place, root, realpath }) ? null : place;
}

/** One pass over the steps, keeping the real parent; the disk is not read past a missing step. */
function walkPath({
  expanded,
  start,
  realpath,
}: {
  expanded: string;
  start: string;
  realpath: (value: string) => string;
}): { resolved: string; link: PathCheck["link"]; broken: BrokenStep | null } {
  let current = start;
  let link: PathCheck["link"] = "none";
  let missing = false;
  let broken: BrokenStep | null = null;
  const segments = expanded.split("/").filter((step) => step !== "" && step !== ".");
  for (const [index, segment] of segments.entries()) {
    const up = segment === "..";
    current = up ? path.dirname(current) : path.join(current, segment);
    const step: Step = missing || up ? "plain" : stepAt(current);
    if (step === "followed") current = realpath(current);
    if (step === "broken") broken = { at: current, rest: segments.slice(index + 1) };
    link = linkAfter({ link, step });
    missing ||= step === "broken" || step === "missing";
  }
  return { resolved: current, link, broken };
}

/** The last link seen counts; nothing is read after a broken one, so it stays. */
const linkAfter = ({ link, step }: { link: PathCheck["link"]; step: Step }): PathCheck["link"] =>
  step === "followed" || step === "broken" ? step : link;

const isPresent = (target: string): boolean => {
  try {
    fs.lstatSync(target);
    return true;
  } catch {
    return false;
  }
};

/** The name a card gives a path that may hold secrets, or null; `keepsLink` keeps a last link. */
type SecretName = (word: string, keepsLink?: boolean) => string | null;

/**
 * The name a card gives a path that may hold secrets, judged by the name and by
 * the real path behind it, as `decideFileTool` judges a file; a link that cannot
 * be followed or read counts too. Null otherwise.
 */
function secretNameOf({
  root,
  rootReal,
  realpath,
  homedir,
}: {
  root: string;
  rootReal: string;
  realpath?: (value: string) => string;
  homedir?: string;
}): SecretName {
  const real = realpath === undefined || realpath === defaultRealpath ? cachedRealpath() : realpath;
  return (word, keepsLink = false) => {
    if (isSecretPath(word)) return path.basename(word);
    const name = path.basename(word);
    const target = keepsLink ? path.dirname(word) : word;
    const check = resolvePathInsideRoot({ target, root, realpath: real, homedir });
    const unfollowed = keepsLink ? null : unfollowedLink({ name, check });
    if (unfollowed !== null) return unfollowed;
    const behind = secretBehind({ check, rootReal, last: keepsLink ? name : "" });
    return behind === null ? null : `${name} (which leads to ${behind})`;
  };
}

/** Where either reading of a path leads, when that may hold secrets; never the folder itself. */
function secretBehind({
  check,
  rootReal,
  last,
}: {
  check: PathCheck;
  rootReal: string;
  last: string;
}): string | null {
  const places = [check.resolved, check.written].map((where) =>
    path.join(path.relative(rootReal, where), last),
  );
  return places.find((relative) => relative !== "." && isSecretPath(relative)) ?? null;
}

/** A real path finder that finds each folder once: a wildcard can match thousands of names. */
function cachedRealpath(): (value: string) => string {
  const known = new Map<string, string>();
  // Walked up without recursion; a path longer than any on disk is read in one go.
  return (value: string): string => {
    if (value.length > PATH_MAX) return defaultRealpath(value);
    const pending: string[] = [];
    let at = value;
    let found = known.get(at);
    while (found === undefined) {
      const parent = path.dirname(at);
      if (parent === at || linkAt(at) !== "none") found = defaultRealpath(at);
      else {
        pending.push(at);
        at = parent;
        found = known.get(at);
      }
    }
    known.set(at, found);
    for (const step of pending.reverse()) {
      found = path.join(found, path.basename(step));
      known.set(step, found);
    }
    return found;
  };
}

/** The card name of a link that cannot be followed, or of a file there that cannot be read. */
function unfollowedLink({ name, check }: { name: string; check: PathCheck }): string | null {
  if (check.link === "broken") return `${name} (a link that cannot be followed)`;
  const unreadable = isPresent(check.resolved) && !isReadable(check.resolved);
  return check.link === "followed" && unreadable
    ? `${name} (a link to a file that cannot be read)`
    : null;
}

const outsideMessage = ({
  target,
  resolved,
  root,
}: {
  target: string;
  resolved: string;
  root: string;
}): string =>
  `Only paths inside ${root} are allowed. The argument "${target}" was read as a path, and it points at ${resolved}, which is outside the folder.`;

/** Commands whose arguments are text to print rather than files to open. */
const TEXT_PRINTING_COMMANDS: ReadonlySet<string> = new Set(["printf", "echo"]);

/**
 * Escape sequences and printf conversions. A path carries neither, so a quoted
 * string that carries one is text whatever command reads it.
 */
const TEXT_MARKERS = /\\[ntrvfe0]|%[-+ #0-9.]*[sdiufgxXc%]/;

/**
 * True when a quoted argument is text the command prints or matches rather
 * than a path it opens, e.g. `printf '\nDEFAULT=/etc/paths\n'`. A quoted
 * argument to any other command is still a path.
 */
export function isTextArgument({
  name,
  token,
  quoted,
}: {
  name: string;
  token: string;
  quoted: boolean;
}): boolean {
  if (!quoted) return false;
  if (TEXT_PRINTING_COMMANDS.has(name)) return true;
  return TEXT_MARKERS.test(token);
}

/**
 * True when a shell argument is worth checking against the folder boundary.
 * Best effort, and deliberately wide: a bare name can be a symlink that
 * leaves the folder, e.g. `cat outside-link`.
 */
export function looksLikeAPath(token: string): boolean {
  if (token === "" || token.startsWith("-")) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(token)) return false;
  return !isEnvironmentAssignment(token);
}

/**
 * Commands whose bare words are their own vocabulary rather than file names,
 * e.g. `git symbolic-ref --short HEAD`. These read a file only when the
 * argument is written the way a path is written.
 */
const VOCABULARY_COMMANDS: ReadonlySet<string> = new Set(["git", "gh"]);

/** A token written the way a file name is written. */
const WRITTEN_AS_A_PATH = /[/\\]|^[.~]/;

/**
 * True when a token of this command is worth checking against the boundary.
 * The net stays wide for every other command: a bare name can be a symlink
 * that leaves the folder.
 */
export function isPathCandidate({
  name,
  token,
  afterEndOfOptions = false,
}: {
  name: string;
  token: string;
  afterEndOfOptions?: boolean;
}): boolean {
  // After `--` every word is a file name, whatever its shape; a lone `-` stays the input.
  if (afterEndOfOptions) return token !== "" && token !== "-";
  if (!looksLikeAPath(token)) return false;
  if (!VOCABULARY_COMMANDS.has(name)) return true;
  return WRITTEN_AS_A_PATH.test(token);
}

// ---------------------------------------------------------------------------
// The decision
// ---------------------------------------------------------------------------

const TOOL_VERBS: Record<LocalToolCall["tool"], string> = {
  local_read: "read",
  local_write: "write",
  local_edit: "edit",
  local_bash: "bash",
  local_grep: "grep",
  local_find: "find",
  local_ls: "ls",
  local_langwatch_env: "write",
};

/** The same verbs as the reason sentence reads them: "it is not written". */
const TOOL_VERBS_DONE: Record<LocalToolCall["tool"], string> = {
  local_read: "read",
  local_write: "written",
  local_edit: "edited",
  local_bash: "run",
  local_grep: "searched",
  local_find: "listed",
  local_ls: "listed",
  local_langwatch_env: "written",
};

/** The paths one call touches, in the order they were written. */
function pathsOf(call: LocalToolCall): string[] {
  switch (call.tool) {
    case "local_read":
    case "local_write":
    case "local_edit":
      return [call.params.path];
    case "local_grep":
    case "local_find":
    case "local_ls":
      return call.params.path === undefined ? [] : [call.params.path];
    case "local_langwatch_env":
      return [call.params.path ?? ".env"];
    case "local_bash":
      return [];
  }
}

const refusePath = (message: string): PolicyDecision => ({
  kind: "refuse",
  code: "path_refused",
  message,
});

/** The tools that change a file; a read, a listing or a search never does. */
const WRITING_TOOLS: ReadonlySet<LocalToolCall["tool"]> = new Set([
  "local_write",
  "local_edit",
  "local_langwatch_env",
]);

/**
 * True when a path, as written or resolved inside the folder, has a `.git`
 * segment in any letter case, or sits in a bare repository's directory: git
 * reads its settings, hooks and history there, so a write changes what it runs.
 */
function isUnderGitDirectory({
  target,
  resolved,
  rootReal,
  isGitDirectory,
}: {
  target: string;
  resolved: string;
  rootReal: string;
  isGitDirectory: (directory: string) => boolean;
}): boolean {
  const hasGitSegment = (value: string): boolean =>
    value.split(/[/\\]/).some((segment) => segment.toLowerCase() === ".git");
  const written = hasGitSegment(target);
  const inside = hasGitSegment(path.relative(rootReal, resolved));
  if (written || inside) return true;
  for (let directory = resolved; ; directory = path.dirname(directory)) {
    if (isGitDirectory(directory)) return true;
    if (directory === rootReal || directory === path.dirname(directory)) return false;
  }
}

const defaultIsFile = (target: string): boolean => {
  try {
    return fs.statSync(target).isFile();
  } catch {
    return false;
  }
};

const defaultIsGitDirectory = (directory: string): boolean =>
  fs.existsSync(path.join(directory, "HEAD")) &&
  defaultIsDirectory(path.join(directory, "objects")) &&
  defaultIsDirectory(path.join(directory, "refs"));

/** Whether git finds a work tree in the folder, asked once per decision; false when unclear. */
function repositoryAnswer({
  rootReal,
  isGitRepository,
}: {
  rootReal: string;
  isGitRepository: (folder: string) => boolean | null;
}): () => boolean {
  let answer: boolean | null | undefined;
  return () => {
    if (answer === undefined) answer = isGitRepository(rootReal);
    return answer === true;
  };
}

/** The decision for a file tool: the boundary, the secret-file rule, then the git directory. */
function decideFileTool({
  call,
  root,
  realpath = defaultRealpath,
  isGitDirectory = defaultIsGitDirectory,
  homedir,
}: {
  call: LocalToolCall;
  root: string;
  realpath?: (value: string) => string;
  isGitDirectory?: (directory: string) => boolean;
  homedir?: string;
}): PolicyDecision {
  for (const target of pathsOf(call)) {
    const check = resolvePathInsideRoot({ target, root, realpath, homedir });
    const outside = readingOutside({ check, root, realpath, opensLink: true });
    if (outside !== null) return refusePath(outsideMessage({ target, resolved: outside, root }));
    const writes = WRITING_TOOLS.has(call.tool);
    if (leadsNowhereKnown(check)) {
      if (writes) return refusePath(unclearLinkMessage(target));
      return askForUnclearLink({ call, target });
    }
    const place = placeOf(check);
    const name = path.basename(place);
    // Both spellings are read: the path as it was written, and the path it
    // really points at, so a link into `.ssh` is judged as `.ssh`.
    if ([target, check.resolved, place].some(isSecretPath)) {
      const verb = TOOL_VERBS[call.tool];
      return {
        kind: "ask",
        summary: `${verb} ${target}`,
        pattern: `${call.tool} ${target}`,
        patterns: [`${call.tool} ${target}`],
        reason: `${name} may hold secrets, so it is not ${TOOL_VERBS_DONE[call.tool]} for you without an answer.`,
      };
    }
    const rootReal = realpath(root);
    if (
      writes &&
      [check.resolved, place].some((resolved) =>
        isUnderGitDirectory({ target, resolved, rootReal, isGitDirectory }),
      )
    ) {
      const verb = TOOL_VERBS[call.tool];
      return {
        kind: "ask",
        summary: `${verb} ${target}`,
        pattern: `${call.tool} ${target}`,
        patterns: [`${call.tool} ${target}`],
        reason: `${target} is in the git directory, where git keeps the settings and hooks it runs, so it is not ${TOOL_VERBS_DONE[call.tool]} for you without an answer.`,
      };
    }
  }
  return { kind: "run" };
}

/** The refusal for a write through a link whose end cannot be known. */
export const unclearLinkMessage = (target: string): string =>
  `"${target}" goes through a link that loops or cannot be read, so it cannot be read to its end and nothing is written there.`;

function askForUnclearLink({
  call,
  target,
}: {
  call: LocalToolCall;
  target: string;
}): PolicyDecision {
  const verb = TOOL_VERBS[call.tool];
  return {
    kind: "ask",
    summary: `${verb} ${target}`,
    pattern: `${call.tool} ${target}`,
    patterns: [`${call.tool} ${target}`],
    reason: `${target} goes through a link that loops or cannot be read, so it is not ${TOOL_VERBS_DONE[call.tool]} for you without an answer.`,
  };
}

/** The refusal a command meets in every mode: a privilege command, or a path outside the folder. */
function refusalOf({
  parts,
  root,
  realpath,
  homedir,
  reaches,
}: {
  parts: CommandPart[];
  root: string;
  realpath?: (value: string) => string;
  homedir?: string;
  /** The paths a word stands for: itself, and the matches of a wildcard the shell expands. */
  reaches: (word: string, keeps: boolean) => string[];
}): PolicyDecision | null {
  for (const part of parts) {
    const privileged = part.tokens.find((token) => PRIVILEGE_COMMANDS.has(token));
    if (privileged !== undefined) {
      return {
        kind: "refuse",
        code: "command_refused",
        message: `The folder is shared without administrator rights, so ${privileged} cannot run.`,
      };
    }
    const escape = boundaryEscape({ part, root, realpath, homedir, reaches });
    if (escape) return refusePath(escape);
  }
  return null;
}

/**
 * The git forms that never change a file, so a later step of the line reads
 * the files as they are now: a subcommand, or a subcommand and the words it
 * needs. Any other git command makes a later read ask.
 */
const GIT_FORMS_KEEPING_FILES: readonly (readonly string[])[] = [
  ["status"],
  ["log"],
  ["show"],
  ["diff"],
  ["rev-parse"],
  ["ls-files"],
  ["ls-remote"],
  ["branch", "--list"],
  ["branch", "-l"],
  ["tag", "-l"],
  ["tag", "--list"],
  ["stash", "list"],
  ["stash", "show"],
  // `$`: nothing may follow, as `git remote -v add` adds a remote.
  ["remote", "-v", "$"],
];

/** The words of the command a part runs, without the `env` in front of it. */
function commandWords(part: CommandPart): string[] {
  if (part.tokens[0] !== "env") return part.tokens;
  return part.tokens.slice(envCommandStart(part.tokens) ?? part.tokens.length);
}

/** True for one of the git forms that keep the files, read after the global options. */
export function gitKeepsTheFiles({
  subcommand,
  rest,
}: {
  subcommand: string | undefined;
  rest: string[];
}): boolean {
  const words = [subcommand, ...rest];
  const matches = (word: string, index: number) =>
    word === "$" ? words.length === index : words[index] === word;
  return GIT_FORMS_KEEPING_FILES.some((form) => form.every(matches));
}

/** True for any git command but one of the forms that keep the files. */
function changesTheTree(part: CommandPart): boolean {
  const [name, ...args] = commandWords(part);
  return name === "git" && !gitKeepsTheFiles(readGitCommandLine(args));
}

/**
 * What a comparison does beyond two files the line names: `diff` runs on two
 * plain files only; `git diff` asks where git finds no work tree, for a wildcard
 * the shell expands, or when its first two operands exist and one is a folder.
 */
function comparisonEffect({
  words: [name, ...args],
  isDirectory,
  isFile,
  isUnquotedWildcard,
  isInRepository,
  runsElsewhere,
}: {
  words: string[];
  isDirectory: (relative: string) => boolean;
  isFile: (relative: string) => boolean;
  isUnquotedWildcard: (word: string) => boolean;
  /** Whether git finds a work tree in the folder; false when it cannot be told. */
  isInRepository: () => boolean;
  /** A step of the line changes the folder the rest runs in. */
  runsElsewhere: boolean;
}): CommandEffect | null {
  if (name === "diff") return plainDiffEffect({ args, isFile });
  if (name !== "git") return null;
  const { globals, subcommand, rest } = readGitCommandLine(args);
  if (subcommand !== "diff") return null;
  const elsewhere = (word: string) => DIRECTORY_FLAGS.has(word.split("=")[0] ?? word);
  if (runsElsewhere || globals.some(elsewhere)) return "compares_folders";
  if (!isInRepository()) return "compares_plain_files";
  const read = gitOptionsFor({ subcommand, rest });
  if (read === undefined) return "compares_folders";
  if (rest.some(isUnquotedWildcard)) return "compares_folders";
  const [first, second] = readGitOptions(read).operands;
  return namesAFolderPair({ first, second, isDirectory, isFile }) ? "compares_folders" : null;
}

/** `diff` runs only on exactly two written paths that are plain files. */
function plainDiffEffect({
  args,
  isFile,
}: {
  args: string[];
  isFile: (relative: string) => boolean;
}): CommandEffect | null {
  const rule = READ_ONLY_COMMAND_RULES.get("diff");
  if (rule === undefined) return "compares_folders";
  const { operands } = readGitOptions({ rest: args, options: rule.options, readOnlyCommand: true });
  const isPlainFile = (word: string) => word !== "-" && !isWildcard(word) && isFile(word);
  const twoFiles = operands.length === 2 && operands.every(isPlainFile);
  return twoFiles ? null : "compares_folders";
}

/** True when both words name an existing path and at least one is a folder. */
function namesAFolderPair({
  first,
  second,
  isDirectory,
  isFile,
}: {
  first: string | undefined;
  second: string | undefined;
  isDirectory: (relative: string) => boolean;
  isFile: (relative: string) => boolean;
}): boolean {
  if (first === undefined || second === undefined) return false;
  const exists = (word: string) => isDirectory(word) || isFile(word);
  if (!exists(first) || !exists(second)) return false;
  return isDirectory(first) || isDirectory(second);
}

/**
 * What the folder makes of each part of a command: a program it holds, a
 * repository laid out at its top, a link a wildcard follows out of it, or a
 * file an earlier step of the line replaces. Null when it makes nothing of it.
 */
function folderEffectOf({
  parts,
  folder,
  isDirectory,
  isFile,
  isUnquotedWildcard,
  isInRepository,
  topIsGitDirectory,
}: {
  parts: CommandPart[];
  folder: FolderAnswers;
  isDirectory: (relative: string) => boolean;
  isFile: (relative: string) => boolean;
  isUnquotedWildcard: (word: string) => boolean;
  isInRepository: () => boolean;
  topIsGitDirectory: boolean;
}): (part: CommandPart) => CommandEffect | null {
  // A pipe runs its sides at once, so a read anywhere on the line beside such a git step counts.
  const changes = parts.filter(changesTheTree);
  // A step that changes the folder makes where git runs unknown.
  const runsElsewhere = parts.some((other) => CHANGES_DIRECTORY.has(commandWords(other)[0] ?? ""));
  return (part) => {
    const words = commandWords(part);
    const [name = "", ...args] = words;
    if (name === "git" && topIsGitDirectory) return "reaches_local_repository";
    // Before git is asked anything: a git the folder provides must not start while deciding.
    if (runsAFolderProgram({ part, name, args, folder })) return "runs_program";
    const comparison = comparisonEffect({
      words,
      isDirectory,
      isFile,
      isUnquotedWildcard,
      isInRepository,
      runsElsewhere,
    });
    if (comparison !== null) return comparison;
    // A git operand that is a wildcard is followed like a path a read names.
    const gitEffect = effectOfWildcards({ wildcards: gitWildcardsOf(words), folder });
    if (gitEffect !== null) return gitEffect;
    const paths = readsFiles(name) ? pathTokensOf(part) : messageFilesOf(part);
    const besideChange = changes.some((change) => change !== part);
    return effectOfReading({ paths, folder, besideChange });
  };
}

const isWildcard = (word: string): boolean => /[*?[]/.test(word);

/** The commands that change the folder the rest of the line runs in. */
const CHANGES_DIRECTORY: ReadonlySet<string> = new Set(["cd", "pushd", "popd"]);

/** True when a program the part starts, `env` itself included, comes from the folder. */
function runsAFolderProgram({
  part,
  name,
  args,
  folder,
}: {
  part: CommandPart;
  name: string;
  args: string[];
  folder: FolderAnswers;
}): boolean {
  if (answersForAProgram({ name, args }).some(folder.providesProgram)) return true;
  return [name, part.tokens[0] ?? ""].some(folder.runsFromFolder);
}

const gitWildcardsOf = ([name, ...args]: string[]): string[] =>
  name === "git" ? args.filter(isWildcard) : [];

/** True for a read-only command that prints files, not the words it is given. */
function readsFiles(name: string): boolean {
  return READ_ONLY_COMMANDS.has(name) && !TEXT_PRINTING_COMMANDS.has(name);
}

/** What the matches of these wildcards make of a command: a link out, a secret, or null. */
function effectOfWildcards({
  wildcards,
  folder,
}: {
  wildcards: string[];
  folder: FolderAnswers;
}): CommandEffect | null {
  if (wildcards.some(folder.wildcardLeaves)) return "follows_outside_link";
  const matches = wildcards.flatMap(folder.wildcardMatches);
  return matches.some(isSecretPath) ? "reads_secret_match" : null;
}

/** What reading these paths could do beyond printing files of the folder as they are now. */
function effectOfReading({
  paths,
  folder,
  besideChange,
}: {
  paths: string[];
  folder: FolderAnswers;
  besideChange: boolean;
}): CommandEffect | null {
  const effect = effectOfWildcards({ wildcards: paths.filter(isWildcard), folder });
  if (effect !== null) return effect;
  return besideChange && paths.length > 0 ? "reads_changed_file" : null;
}

/** The programs a `which` or a version command answers about. */
function answersForAProgram({ name, args }: { name: string; args: string[] }): string[] {
  if (name === "which") return args;
  return name !== "git" && VERSION_ONLY_COMMANDS.has(name) ? [name] : [];
}

const PLAIN_GRAMMAR_REASON =
  "This uses shell syntax outside the plain forms that run without asking, so it is not run without an answer.";

/** Why a command whose words or lines are not settled before it runs asks. */
function unknowableReason(parsed: ParsedCommand): string {
  if (parsed.hasSubstitution) {
    return "This runs a command substitution, so what it does is not knowable before it runs.";
  }
  if (parsed.unclear) {
    return "This has a line or a here-document whose end is not clear before it runs, so what runs after it is not knowable.";
  }
  return "This uses a value the shell fills in when it runs, so what it does is not knowable before it runs.";
}

/**
 * Whether a git word names a path in a git directory. A wildcard the shell
 * expands is judged by every path it matches, so a grant pattern names them.
 */
function gitPathCheck({
  root,
  rootReal,
  realpath,
  homedir,
  isGitDirectory,
  folder,
  unquotedWildcards,
}: {
  root: string;
  rootReal: string;
  realpath: (value: string) => string;
  homedir: string | undefined;
  isGitDirectory: (directory: string) => boolean;
  folder: FolderAnswers;
  unquotedWildcards: ReadonlySet<string>;
}): (word: string, asLink?: boolean) => boolean {
  const isGitTarget = (target: string, asLink: boolean): boolean => {
    const check = resolvePathInsideRoot({ target, root, realpath, homedir });
    const places = asLink ? [check.resolved] : [check.resolved, placeOf(check)];
    return places.some((resolved) =>
      isUnderGitDirectory({ target, resolved, rootReal, isGitDirectory }),
    );
  };
  const answers = new Map<string, boolean>();
  const answer = (word: string, asLink: boolean): boolean => {
    if (!unquotedWildcards.has(word)) return isGitTarget(word, asLink);
    if (folder.wildcardLeaves(word)) return true;
    return [word, ...folder.wildcardMatches(word)].some((each) => isGitTarget(each, asLink));
  };
  return (word, asLink = false) => {
    const key = `${asLink ? "link" : "open"}:${word}`;
    const known = answers.get(key);
    if (known !== undefined) return known;
    const found = answer(word, asLink);
    answers.set(key, found);
    return found;
  };
}

/**
 * The most a line may hold for the rules to read it: reading takes time the
 * session spends doing nothing else, and it grows with the parts and the
 * wildcards. A bigger line asks at once, under any grant; skip mode runs it.
 */
export const LINE_LIMITS = {
  characters: 4_000,
  parts: 50,
  wildcards: 50,
  /** All matches of the line's wildcards together, measured in ADR-129. */
  matches: 5_000,
} as const;

/** The card for a line past `LINE_LIMITS`, null for one within them. */
function tooLongToRead({
  command,
  parts,
  moved,
  folder,
}: {
  command: string;
  parts: CommandPart[];
  /** The parts a plain `cd` moved, read from there: their matches count too. */
  moved: CommandPart[];
  folder: FolderAnswers;
}): PolicyDecision | null {
  const wildcardsOf = (some: CommandPart[]) =>
    some.flatMap((part) => part.tokens.filter((token) => isWildcard(token)));
  const wildcards = wildcardsOf(parts);
  const within =
    command.length <= LINE_LIMITS.characters &&
    parts.length <= LINE_LIMITS.parts &&
    wildcards.length <= LINE_LIMITS.wildcards &&
    matchesWithin({ wildcards: [...wildcards, ...wildcardsOf(moved)], folder });
  if (within) return null;
  const { characters, parts: most, wildcards: wild, matches } = LINE_LIMITS;
  return {
    kind: "ask",
    summary: command,
    pattern: "* *",
    patterns: ["* *"],
    reason: `This line is longer than the rules read before it runs (over ${characters} characters, ${most} parts, ${wild} wildcards or ${matches} matches), so it is not run without an answer.`,
    segments: [],
  };
}

/**
 * The wildcards the refusal reads, in order, until their matches together pass
 * LINE_LIMITS: the one that passes it is read up to the limit too, so a match
 * outside the folder among those still refuses the line.
 */
function wildcardsRead({
  patterns,
  folder,
}: {
  patterns: string[];
  folder: FolderAnswers;
}): ReadonlySet<string> {
  const read = new Set<string>();
  let count = 0;
  for (const pattern of patterns.slice(0, LINE_LIMITS.wildcards)) {
    read.add(pattern);
    count += folder.wildcardTooMany(pattern)
      ? LINE_LIMITS.matches + 1
      : folder.wildcardMatches(pattern).length;
    if (count > LINE_LIMITS.matches) break;
  }
  return read;
}

/** The most words a brace list is written out to before it is judged by its folder. */
const BRACE_WORDS_LIMIT = 1000;

/**
 * The words a brace list stands for, as bash writes them out, innermost list
 * first; more than BRACE_WORDS_LIMIT words is too many, and a range or a
 * list left after that is one this reading does not write out.
 */
export function braceWords(
  word: string,
): { words: string[] } | { tooMany: true } | { unreadable: true } {
  const list = /\{([^{}]*,[^{}]*)\}|\{(-?\d+|[A-Za-z])\.\.(-?\d+|[A-Za-z])(?:\.\.(-?\d+))?\}/;
  let words = [word];
  let unwritten = false;
  while (words.some((each) => list.test(each))) {
    words = words.flatMap((each) => {
      const found = list.exec(each);
      if (found === null) return [each];
      const [whole, choices, from = "", to = "", step = "1"] = found;
      const before = each.slice(0, found.index);
      const after = each.slice(found.index + whole.length);
      const written = choices?.split(",") ?? rangeWords({ from, to, step: Number(step) });
      if (written === null) unwritten = true;
      return (written ?? []).map((choice) => `${before}${choice}${after}`);
    });
    if (unwritten) return { unreadable: true };
    if (words.length > BRACE_WORDS_LIMIT) return { tooMany: true };
  }
  return words.some(leavesAList) ? { unreadable: true } : { words };
}

/** The words a range writes, numbers or letters, as bash counts them; null for a mixed one. */
function rangeWords({
  from,
  to,
  step,
}: {
  from: string;
  to: string;
  step: number;
}): string[] | null {
  if (/\d/.test(from) !== /\d/.test(to)) return null;
  const numbers = /\d/.test(from);
  const [start, end] = numbers
    ? [Number(from), Number(to)]
    : [from.charCodeAt(0), to.charCodeAt(0)];
  const size = Math.max(1, Math.abs(step));
  const count = Math.floor(Math.abs(end - start) / size) + 1;
  // Past the limit, one word too many stands for the range, so the caller sees too many.
  if (count > BRACE_WORDS_LIMIT) return Array.from({ length: BRACE_WORDS_LIMIT + 1 }, () => "");
  const width = /^-?0\d/.test(from) || /^-?0\d/.test(to) ? Math.max(from.length, to.length) : 0;
  return Array.from({ length: count }, (_, index) => {
    const value = start + Math.sign(end - start) * index * size;
    return numbers ? String(value).padStart(width, "0") : String.fromCharCode(value);
  });
}

/** True when a written-out word still holds a list, such as a range, this reading leaves. */
function leavesAList(word: string): boolean {
  const open = word.indexOf("{");
  return open !== -1 && startsBraceList(word.slice(open));
}

/** True while the wildcards' matches together stay within the limit; stops once past it. */
function matchesWithin({
  wildcards,
  folder,
}: {
  wildcards: string[];
  folder: FolderAnswers;
}): boolean {
  let count = 0;
  for (const wildcard of wildcards) {
    if (folder.wildcardTooMany(wildcard)) return false;
    count += folder.wildcardMatches(wildcard).length;
    if (count > LINE_LIMITS.matches) return false;
  }
  return true;
}

/** Commands that print the names and details of files, never what is in them. */
const NAMES_ONLY_COMMANDS: ReadonlySet<string> = new Set(
  "ls stat tree du df realpath dirname basename pwd which uname id whoami true false".split(" "),
);

/** Git steps that store or show a link as its own text and never open the file behind it. */
const GIT_KEEPS_LINKS: ReadonlySet<string> = new Set(["add", "status", "diff", "log", "show"]);

/**
 * What a part reads may hold secrets: from the folder a plain `cd` moved to, or, after any
 * other folder change, every file it names, since where it reads is not known here.
 */
function secretAfterMove({
  part,
  moved,
  unknown,
  secretRead,
}: {
  part: CommandPart;
  moved: CommandPart | undefined;
  unknown: boolean;
  secretRead: SecretName;
}): string | null {
  const own = secretReadByPart({ part, secretRead });
  if (own !== null) return own;
  if (moved !== undefined) return secretReadByPart({ part: moved, secretRead });
  if (!unknown || !printsContent(commandWords(part)[0] ?? "")) return null;
  const words = pathTokensOf(part);
  const first = words.find((word) => !/^\d+$/.test(word)) ?? words[0];
  return first === undefined ? null : `${first} (read after the line changes folders)`;
}

/** A read-only command that prints what is in the files it is given. */
const printsContent = (name: string): boolean =>
  !NAMES_ONLY_COMMANDS.has(name) &&
  !TEXT_PRINTING_COMMANDS.has(name) &&
  (READ_ONLY_COMMANDS.has(name) || SCRIPT_COMMANDS.has(name));

/** A listing is judged by the names it is given; a command that reads a file, by what it reads. */
function secretReadByPart({
  part,
  secretRead,
}: {
  part: CommandPart;
  secretRead: SecretName;
}): string | null {
  const [name = "", ...args] = part.tokens;
  if (NAMES_ONLY_COMMANDS.has(name)) return secretFileRead(part);
  const { subcommand = "" } = name === "git" ? readGitCommandLine(args) : {};
  if (!GIT_KEEPS_LINKS.has(subcommand)) return secretFileRead(part, secretRead);
  return secretFileRead(part, (word) => secretRead(word, true));
}

/** A word judged as the shell reads it: a wildcard the shell expands reads each of its matches. */
function secretReadOf({
  secretName,
  unquotedWildcards,
  folder,
}: {
  secretName: SecretName;
  unquotedWildcards: ReadonlySet<string>;
  folder: FolderAnswers;
}): SecretName {
  return (word, keepsLink) => {
    const named = secretName(word, keepsLink);
    if (named !== null || !unquotedWildcards.has(word)) return named;
    return (
      folder
        .wildcardMatches(word)
        .map((match) => secretName(match, keepsLink))
        .find((found) => found !== null) ?? null
    );
  };
}

/**
 * The folder each later part of the line runs in, by part: a plain folder for one
 * literal `cd` into the shared folder with no link and no parent step, null for any
 * other folder change. Parts before any change are left out: they run at the top.
 */
function foldersOfParts({
  parts,
  root,
  realpath,
  isDirectory,
}: {
  parts: CommandPart[];
  root: string;
  realpath: (value: string) => string;
  isDirectory: (target: string) => boolean;
}): Map<CommandPart, string | null> {
  const folders = new Map<CommandPart, string | null>();
  let folder: string | null | undefined;
  for (const part of parts) {
    if (folder !== undefined) folders.set(part, folder);
    const [name = "", ...args] = commandWords(part);
    if (!CHANGES_DIRECTORY.has(name)) continue;
    const plain = folder === undefined && name === "cd" && args.length === 1;
    folder = plain ? plainFolder({ target: args[0]!, root, realpath, isDirectory }) : null;
  }
  return folders;
}

/** The folder a `cd` word names when it is plain: inside, no link, no parent step, no wildcard. */
function plainFolder({
  target,
  root,
  realpath,
  isDirectory,
}: {
  target: string;
  root: string;
  realpath: (value: string) => string;
  isDirectory: (target: string) => boolean;
}): string | null {
  // A full path counts when it names the shared folder or a folder in it.
  const relative = path.isAbsolute(target) ? path.relative(root, target) || "." : target;
  const goesUp = [target, relative].some((word) => word.split("/").includes(".."));
  if (/^[-~/]/.test(relative) || goesUp || isWildcard(target)) return null;
  const check = resolvePathInsideRoot({ target: relative, root, realpath });
  const isFolder = isDirectory(check.resolved);
  return check.inside && check.link === "none" && isFolder ? relative : null;
}

/** The parts as written, those a `cd` moved marked so, and each moved part read from there. */
const judgedParts = ({
  parts,
  movedOf,
}: {
  parts: CommandPart[];
  movedOf: Map<CommandPart, CommandPart>;
}): CommandPart[] => [
  ...parts.map((part) => (movedOf.has(part) ? { ...part, judgedWhereMoved: true } : part)),
  ...movedOf.values(),
];

/** Each part a plain `cd` moved, read from there; its wildcards count as the shell's too. */
function movedParts({
  folders,
  unquotedWildcards,
}: {
  folders: Map<CommandPart, string | null>;
  unquotedWildcards: Set<string>;
}): Map<CommandPart, CommandPart> {
  const moved = new Map<CommandPart, CommandPart>();
  for (const [part, where] of folders) {
    if (where === null) continue;
    const inFolder = partIn({ part, folder: where });
    moved.set(part, inFolder);
    for (const [index, token] of inFolder.tokens.entries()) {
      if (inFolder.expands?.[index] === true) unquotedWildcards.add(token);
    }
  }
  return moved;
}

/** The part with its relative path words read from `folder`, for the judges that read paths. */
function partIn({ part, folder }: { part: CommandPart; folder: string }): CommandPart {
  const paths = new Set(pathTokensOf(part));
  const tokens = part.tokens.map((token) =>
    paths.has(token) && !/^[~/]/.test(token) ? `${folder}/${token}` : token,
  );
  return { ...part, tokens, movedTo: folder };
}

/**
 * The refusal a line meets, every brace list written out first, administrator rights
 * included; with checks off, a list not written out is judged by its written parts.
 */
function refusalOfLine({
  parts: written,
  line,
  folder,
  root,
  realpath,
  homedir,
  checksOff,
}: {
  parts: CommandPart[];
  /** The line as written, for the command lines inside its substitutions. */
  line: string;
  folder: FolderAnswers;
  root: string;
  realpath: (value: string) => string;
  homedir: string | undefined;
  checksOff: boolean;
}): PolicyDecision | null {
  const expanded = written.map(withBracesWrittenOut);
  const parts = expanded.map((each) => each.part);
  const unquoted = new Set(
    parts.flatMap((part) => part.tokens.filter((_, index) => part.expands?.[index] === true)),
  );
  const read = wildcardsRead({
    patterns: parts.flatMap((part) => part.tokens.filter((token) => unquoted.has(token))),
    folder,
  });
  // A command that keeps links still goes through those before a match's last step.
  const reaches = (word: string, keeps: boolean): string[] => {
    if (!read.has(word) || !unquoted.has(word)) return [word];
    const all = !keeps || word.endsWith("/");
    return [word, ...(all ? folder.wildcardOutside(word) : folder.wildcardThrough(word))];
  };
  const resolve = realpath === defaultRealpath ? cachedRealpath() : realpath;
  const refusal = refusalOf({ parts, root, realpath: resolve, homedir, reaches });
  if (refusal !== null) return refusal;
  // A list past the limit is judged by the links its folder holds; a list not written out by
  // its written parts, with checks off.
  const crowded = expanded.flatMap((each) => each.crowded);
  const odd = checksOff ? expanded.flatMap((each) => each.unread) : [];
  const targets = [...crowded.flatMap((place) => linksIn({ root, place })), ...odd];
  const escape = hiddenOutside({ targets, root, realpath: resolve, homedir });
  if (escape !== null) return refusePath(escape);
  return substitutionRefusal({ text: line, folder, root, realpath: resolve, homedir, depth: 0 });
}

/** How deep substitutions inside substitutions are read before the line is refused. */
const SUBSTITUTION_DEPTH_LIMIT = 8;

/**
 * The refusal the command lines inside the line's substitutions meet: each is read as a
 * line of its own, every word judged by the links it is or goes through, administrator
 * rights refused, nested ones the same way down to a limit. Arithmetic is no line.
 */
function substitutionRefusal({
  text,
  folder,
  root,
  realpath,
  homedir,
  depth,
}: {
  text: string;
  folder: FolderAnswers;
  root: string;
  realpath: (value: string) => string;
  homedir: string | undefined;
  depth: number;
}): PolicyDecision | null {
  const bodies = substitutionBodies(text);
  if (bodies.length > 0 && depth >= SUBSTITUTION_DEPTH_LIMIT) {
    return {
      kind: "refuse",
      code: "command_refused",
      message: "This nests command substitutions too deep to read, so it is not run.",
    };
  }
  for (const body of bodies) {
    const parts = parseCommand(body).parts.map((part) => withBracesWrittenOut(part).part);
    const privileged = refusalOf({ parts: parts.map(privilegeOnly), root, reaches: (w) => [w] });
    if (privileged !== null) return privileged;
    for (const part of parts) {
      const reaches = wildcardReach({ part, folder });
      const escape = hiddenOutside({ targets: part.tokens, root, realpath, homedir, reaches });
      if (escape !== null) return refusePath(escape);
    }
    const next = { text: body, folder, root, realpath, homedir, depth: depth + 1 };
    const deeper = substitutionRefusal(next);
    if (deeper !== null) return deeper;
  }
  return null;
}

/** Where a part's unquoted wildcards lead: all matches, or only links before the last step. */
function wildcardReach({ part, folder }: { part: CommandPart; folder: FolderAnswers }) {
  const keeps = !opensLinks(part);
  const wildcards = new Set(part.tokens.filter((_, index) => part.expands?.[index] === true));
  return (word: string): string[] => {
    if (!wildcards.has(word)) return [word];
    const all = !keeps || word.endsWith("/");
    return [word, ...(all ? folder.wildcardOutside(word) : folder.wildcardThrough(word))];
  };
}

/** The part's command word alone when it asks for administrator rights, so only that refuses. */
const privilegeOnly = (part: CommandPart): CommandPart => {
  const name = part.tokens.find((token) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) ?? "";
  const tokens = PRIVILEGE_COMMANDS.has(name) ? [name] : [];
  return { ...part, tokens, quoted: tokens.map(() => false), redirectTarget: [] };
};

/** A here-document's end word and whether it was quoted, which keeps its text as written. */
const HEREDOC_START = /^<<-?[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|(\\?)([^\s;&|<>()]+))/;

/**
 * The text inside each outermost `$(...)`, backquotes, `<(...)` and `>(...)` of a line,
 * also inside double quotes and an unquoted here-document; none inside single quotes,
 * a quoted here-document or `$((...))`.
 */
function substitutionBodies(text: string): string[] {
  const bodies: string[] = [];
  const heredocs: { end: string; quoted: boolean }[] = [];
  let quoted = false;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at]!;
    const start = quoted || char !== "<" ? null : HEREDOC_START.exec(text.slice(at));
    if (char === "\\") at += 1;
    else if (char === "'" && !quoted) at = closingQuote({ text, index: at });
    else if (char === '"') quoted = !quoted;
    else if (char === "\n" && !quoted && heredocs.length > 0) {
      at = heredocBodies({ text, from: at + 1, heredocs: heredocs.splice(0), bodies }) - 1;
    } else if (start !== null && text[at + 2] !== "<") {
      const [whole, single, double, slash = "", word = ""] = start;
      heredocs.push({ end: single ?? double ?? word, quoted: slash !== "" || word === "" });
      at += whole.length - 1;
    } else at = substitutionAt({ text, at, quoted, bodies });
  }
  return bodies;
}

/** At a substitution's start, its body added and the index of its end; else the same index. */
function substitutionAt({
  text,
  at,
  quoted,
  bodies,
}: {
  text: string;
  at: number;
  quoted: boolean;
  bodies: string[];
}): number {
  if (text[at] === "`") {
    const end = closingBackquote({ text, from: at + 1 });
    bodies.push(text.slice(at + 1, end));
    return end;
  }
  if (!opensSubstitution({ text, at, quoted })) return at;
  const end = closingBracket({ text, from: at + 2 });
  bodies.push(text.slice(at + 2, end));
  return end;
}

/** The here-documents' text from `from`, the unquoted ones read for substitutions; their end. */
function heredocBodies({
  text,
  from,
  heredocs,
  bodies,
}: {
  text: string;
  from: number;
  heredocs: { end: string; quoted: boolean }[];
  bodies: string[];
}): number {
  let at = from;
  for (const heredoc of heredocs) {
    while (at < text.length) {
      const lineEnd = text.indexOf("\n", at) === -1 ? text.length : text.indexOf("\n", at);
      const line = text.slice(at, lineEnd);
      at = lineEnd + 1;
      if (line.replace(/^\t+/, "") === heredoc.end) break;
      if (!heredoc.quoted) bodies.push(...lineSubstitutions(line));
    }
  }
  return Math.min(at, text.length);
}

/** The substitutions of a here-document line, where quotes are text and backslashes escape. */
function lineSubstitutions(line: string): string[] {
  const bodies: string[] = [];
  for (let index = 0; index < line.length; index += 1) {
    if (line[index] === "\\") index += 1;
    else index = substitutionAt({ text: line, at: index, quoted: true, bodies });
  }
  return bodies;
}

/** True at a `$(` that is no `$((`, or at a `<(` or `>(` outside double quotes. */
function opensSubstitution({ text, at, quoted }: { text: string; at: number; quoted: boolean }) {
  if (text[at + 1] !== "(") return false;
  if (text[at] === "$") return text[at + 2] !== "(";
  return !quoted && (text[at] === "<" || text[at] === ">");
}

/** Where a backquoted text ends: its closing backquote not escaped, or the end of the line. */
function closingBackquote({ text, from }: { text: string; from: number }): number {
  for (let at = from; at < text.length; at += 1) {
    if (text[at] === "\\") at += 1;
    else if (text[at] === "`") return at;
  }
  return text.length;
}

/** Where a substitution's bracket closes, quotes and nested brackets skipped; else the end. */
function closingBracket({ text, from }: { text: string; from: number }): number {
  let depth = 1;
  let quoted = false;
  for (let at = from; at < text.length; at += 1) {
    const char = text[at]!;
    if (char === "\\") at += 1;
    else if (char === "'" && !quoted) at = closingQuote({ text, index: at });
    else if (char === '"') quoted = !quoted;
    else if (char === "(" && !quoted) depth += 1;
    else if (char === ")" && !quoted && --depth === 0) return at;
  }
  return text.length;
}

/** The names in a folder of the line, relative to the top folder; none when it cannot be read. */
function linksIn({ root, place }: { root: string; place: string }): string[] {
  try {
    return fs.readdirSync(path.resolve(root, place)).map((name) => path.join(place, name));
  } catch {
    return [];
  }
}

/**
 * A part with each brace list written out in place, every word keeping the flags of
 * its token; the written parts of a list this reading cannot write out, and the
 * folder of a list past the limit, which both stay as they are.
 */
function withBracesWrittenOut(part: CommandPart): {
  part: CommandPart;
  unread: string[];
  crowded: string[];
} {
  const out: CommandPart = {
    ...part,
    tokens: [],
    quoted: [],
    redirectTarget: [],
    globbed: [],
    expands: [],
    braced: [],
  };
  const unread: string[] = [];
  const crowded: string[] = [];
  for (const [index, token] of part.tokens.entries()) {
    const list = part.braced?.[index] === true ? braceWords(token) : { words: [token] };
    if ("unreadable" in list) unread.push(...writtenParts(token));
    if ("tooMany" in list) crowded.push(path.dirname(`${token.slice(0, token.indexOf("{"))}x`));
    const written = "words" in list ? list.words : [token, ...outsideChoices(token)];
    for (const word of written) {
      out.tokens.push(word);
      out.quoted.push(part.quoted[index] === true);
      out.redirectTarget.push(part.redirectTarget[index] === true);
      out.globbed!.push(part.globbed?.[index] === true);
      out.expands!.push(part.expands?.[index] === true && isWildcard(word));
      out.braced!.push(false);
    }
  }
  return { part: out, unread, crowded };
}

/**
 * The words a list not written out stands for through its whole choices that name a
 * path outside: the text around its first list with each plain choice in between.
 */
function outsideChoices(token: string): string[] {
  const open = token.indexOf("{");
  let depth = 0;
  let close = -1;
  const commas: number[] = [];
  for (let at = open; at < token.length && close === -1; at += 1) {
    if (token[at] === "{") depth += 1;
    else if (token[at] === "}" && --depth === 0) close = at;
    else if (token[at] === "," && depth === 1) commas.push(at);
  }
  if (open === -1 || close === -1) return [];
  const edges = [open, ...commas, close];
  return edges
    .slice(1)
    .map((end, index) => token.slice(edges[index]! + 1, end))
    .filter((choice) => !choice.includes("{"))
    .map((choice) => `${token.slice(0, open)}${choice}${token.slice(close + 1)}`)
    .filter((word) => /^(?:\/|~|\.\.(?:\/|$))/.test(word));
}

/** The written parts of a brace list: the text between its braces and commas. */
const writtenParts = (token: string): string[] =>
  token.split(/[{},]/).filter((piece) => piece !== "" && piece !== "..");

/** The decision for a command: the refusals first, then the read-only set. */
function decideBash({
  command,
  root,
  grants,
  realpath = defaultRealpath,
  isDirectory = defaultIsDirectory,
  isGitDirectory = defaultIsGitDirectory,
  isFile = defaultIsFile,
  isGitRepository = gitFindsWorkTree,
  folder = folderAnswers(root),
  homedir,
  checksOff = false,
}: {
  command: string;
  root: string;
  grants: ReadonlySet<string>;
  /** Permission checks are off: a brace list that cannot be written out is judged by its parts. */
  checksOff?: boolean;
  realpath?: (value: string) => string;
  isDirectory?: (target: string) => boolean;
  isFile?: (target: string) => boolean;
  isGitRepository?: (folder: string) => boolean | null;
  isGitDirectory?: (directory: string) => boolean;
  folder?: FolderAnswers;
  homedir?: string;
}): PolicyDecision {
  const parsed = parseCommand(command);
  const rootReal = realpath(root);
  const unquotedWildcards = new Set(
    parsed.parts.flatMap((part) =>
      part.tokens.filter((_, index) => part.expands?.[index] === true),
    ),
  );
  const isFolderDirectory = (relative: string): boolean =>
    isDirectory(path.resolve(root, relative));
  const folders = foldersOfParts({ parts: parsed.parts, root, realpath, isDirectory });
  const movedOf = movedParts({ folders, unquotedWildcards });
  const moved = [...movedOf.values()];
  const secretName = secretNameOf({ root, rootReal, realpath, homedir });
  const secretRead = secretReadOf({ secretName, unquotedWildcards, folder });
  const secretOf = (part: CommandPart) =>
    secretAfterMove({
      part,
      moved: movedOf.get(part),
      unknown: folders.get(part) === null,
      secretRead,
    });
  const folderEffect = folderEffectOf({
    parts: parsed.parts,
    folder,
    isDirectory: isFolderDirectory,
    isFile: (relative) => isFile(path.resolve(root, relative)),
    isUnquotedWildcard: (word) => unquotedWildcards.has(word),
    isInRepository: repositoryAnswer({ rootReal, isGitRepository }),
    topIsGitDirectory: isGitDirectory(rootReal),
  });
  const context: CommandContext = {
    folderEffect,
    isDirectory: isFolderDirectory,
    isGitPath: gitPathCheck({
      root,
      rootReal,
      realpath,
      homedir,
      isGitDirectory,
      folder,
      unquotedWildcards,
    }),
    isUnquotedWildcard: (word) => unquotedWildcards.has(word),
  };
  const unknowable = parsed.hasSubstitution || parsed.hasExpansion || parsed.unclear;

  // Refusals hold in every mode, so they are decided before anything else.
  const refusal = refusalOfLine({
    parts: judgedParts({ parts: parsed.parts, movedOf }),
    line: command,
    folder,
    root,
    realpath,
    homedir,
    checksOff,
  });
  if (refusal !== null) return refusal;
  const tooLong = tooLongToRead({ command, parts: parsed.parts, moved, folder });
  if (tooLong !== null) return tooLong;

  if (parsed.parts.length === 0) {
    return {
      kind: "ask",
      summary: command,
      pattern: "* *",
      patterns: ["* *"],
      reason: "This could not be read as a command, so what it does is unknown.",
      segments: [{ command, pattern: "* *", readOnly: false }],
    };
  }

  // A part that names a file which may hold secrets never runs on its own, so
  // the shell asks for the same answer a read of that file asks for.
  const judged = (part: CommandPart): boolean =>
    runsWithoutACard({ part, context }) && folderEffect(part) === null;
  const runsOnItsOwn = (part: CommandPart): boolean =>
    !unknowable && [part, movedOf.get(part) ?? part].every(judged) && secretOf(part) === null;

  const codeLine = (part: CommandPart) => ({ code: codeLineOf({ part, line: command }) });
  const segments: CommandSegment[] = parsed.parts.map((part) => ({
    command: part.text,
    pattern: grantPatternFor({
      ...codeLine(part),
      tokens: part.tokens,
      quoted: part.quoted,
      context,
    }),
    readOnly: runsOnItsOwn(part),
  }));

  if (unknowable) {
    return {
      kind: "ask",
      summary: command,
      pattern: segments[0]!.pattern,
      patterns: segments.map((segment) => segment.pattern),
      reason: unknowableReason(parsed),
      segments,
    };
  }

  const asking = parsed.parts.filter((part) => !runsOnItsOwn(part));
  const unanswered = asking.filter(
    (part) =>
      !grantsAllow({
        ...codeLine(part),
        tokens: part.tokens,
        quoted: part.quoted,
        grants,
        context,
      }),
  );
  if (unanswered.length === 0 && isPlainCommand(command)) {
    return asking.length > 0 ? { kind: "run", answered: true } : { kind: "run" };
  }
  if (unanswered.length === 0) {
    return {
      kind: "ask",
      summary: command,
      pattern: segments[0]!.pattern,
      patterns: segments.map((segment) => segment.pattern),
      reason: PLAIN_GRAMMAR_REASON,
      segments,
    };
  }

  // The answer covers every segment the card lists, not only the first one:
  // a chain that checks and then publishes granted the check's pattern and
  // ran the rest under it.
  const patterns = [
    ...new Set(
      asking.map((part) =>
        grantPatternFor({ ...codeLine(part), tokens: part.tokens, quoted: part.quoted, context }),
      ),
    ),
  ];
  const secret = unanswered.map(secretOf).find((name) => name !== null);
  return {
    kind: "ask",
    summary: command,
    pattern: grantPatternFor({
      ...codeLine(unanswered[0]!),
      tokens: unanswered[0]!.tokens,
      quoted: unanswered[0]!.quoted,
      context,
    }),
    patterns,
    reason:
      secret === undefined || secret === null
        ? reasonFor({ parts: asking, context })
        : `${secret} may hold secrets, so it is not read for you without an answer.`,
    segments,
  };
}

/**
 * Commands whose first operand is a program or a pattern, never a file:
 * `sed -n '/HEAD branch/s/.*: //p'` names no path. Each one maps to its short
 * options that take a value, so the value is not mistaken for that operand.
 */
const SCRIPT_COMMANDS: ReadonlyMap<string, string> = new Map([
  ["sed", "l"],
  ["awk", "Fv"],
  ["gawk", "FvilE"],
  ["grep", "ABCmdD"],
  ["egrep", "ABCmdD"],
  ["fgrep", "ABCmdD"],
  ["rg", "ABCmgtTjMErd"],
]);
/** Long options that give the script as their value, so no operand is the script. */
const SCRIPT_LONG_FLAGS: ReadonlySet<string> = new Set(["--expression", "--regexp", "--source"]);
/** Long options that name a script file, or that make rg take no pattern at all. */
const NO_SCRIPT_OPERAND_LONG_FLAGS: ReadonlySet<string> = new Set([
  "--file",
  "--files",
  "--type-list",
]);

type ScriptScan = {
  text: Set<number>;
  scriptFiles: string[];
  scriptGiven: boolean;
  afterEndOfOptions: boolean;
  firstOperand: number | undefined;
};

function takesNextToken({ part, index }: { part: CommandPart; index: number }): boolean {
  return index < part.tokens.length && part.redirectTarget[index] !== true;
}

/** Records a `--flag` or `--flag=value`; answers how many following tokens it consumed. */
function scanLongFlag({
  part,
  index,
  scan,
}: {
  part: CommandPart;
  index: number;
  scan: ScriptScan;
}): number {
  const token = part.tokens[index]!;
  const equalsAt = token.indexOf("=");
  const flag = equalsAt === -1 ? token : token.slice(0, equalsAt);
  const value = equalsAt === -1 ? undefined : token.slice(equalsAt + 1);
  if (SCRIPT_LONG_FLAGS.has(flag)) {
    scan.scriptGiven = true;
    if (value !== undefined) scan.text.add(index);
    if (value !== undefined || !takesNextToken({ part, index: index + 1 })) return 0;
    scan.text.add(index + 1);
    return 1;
  }
  if (NO_SCRIPT_OPERAND_LONG_FLAGS.has(flag)) {
    scan.scriptGiven = true;
    return flag === "--file" && value === undefined ? 1 : 0;
  }
  // Whether it takes the next token is not known here, so no operand is
  // read as the script: every one of them is checked.
  if (value === undefined) scan.scriptGiven = true;
  return 0;
}

/** A `-e` in a short cluster: the next token is script text unless one is attached. */
function scanExpressionFlag({
  part,
  index,
  scan,
  attached,
}: {
  part: CommandPart;
  index: number;
  scan: ScriptScan;
  attached: string;
}): number {
  scan.scriptGiven = true;
  if (attached !== "" || !takesNextToken({ part, index: index + 1 })) return 0;
  scan.text.add(index + 1);
  return 1;
}

/** A `-f` in a short cluster: the attached text, or else the next token, is a script file. */
function scanFileFlag({ scan, attached }: { scan: ScriptScan; attached: string }): number {
  scan.scriptGiven = true;
  if (attached === "") return 1;
  scan.scriptFiles.push(attached);
  return 0;
}

/** Records a `-e`, `-f` or value option inside a short cluster; answers the tokens it consumed. */
function scanShortFlags({
  part,
  index,
  scan,
  valueOptions,
}: {
  part: CommandPart;
  index: number;
  scan: ScriptScan;
  valueOptions: string;
}): number {
  const token = part.tokens[index]!;
  for (let at = 1; at < token.length; at += 1) {
    const letter = token[at]!;
    const attached = token.slice(at + 1);
    if (letter === "e") return scanExpressionFlag({ part, index, scan, attached });
    if (letter === "f") return scanFileFlag({ scan, attached });
    if (valueOptions.includes(letter)) return attached === "" ? 1 : 0;
  }
  return 0;
}

/** Reads the token at `index` into the scan; answers how many following tokens it consumed. */
function scanScriptToken({
  part,
  index,
  scan,
  valueOptions,
}: {
  part: CommandPart;
  index: number;
  scan: ScriptScan;
  valueOptions: string;
}): number {
  const token = part.tokens[index]!;
  if (part.redirectTarget[index] === true) return 0;
  if (scan.afterEndOfOptions || !token.startsWith("-") || token === "-") {
    scan.firstOperand ??= index;
    return 0;
  }
  if (token === "--") {
    scan.afterEndOfOptions = true;
    return 0;
  }
  if (token.startsWith("--")) return scanLongFlag({ part, index, scan });
  return scanShortFlags({ part, index, scan, valueOptions });
}

/**
 * Tokens of a SCRIPT_COMMANDS part that are script text rather than paths, and
 * the `-fFILE` script files it names. Every `-e` value is text; the first
 * operand only while no option gave the script. Unsure readings stay paths.
 */
function scriptText(part: CommandPart): { text: Set<number>; scriptFiles: string[] } {
  const scan: ScriptScan = {
    text: new Set<number>(),
    scriptFiles: [],
    scriptGiven: false,
    afterEndOfOptions: false,
    firstOperand: undefined,
  };
  const valueOptions = SCRIPT_COMMANDS.get(part.tokens[0] ?? "");
  if (valueOptions === undefined) return scan;
  for (let index = 1; index < part.tokens.length; index += 1) {
    index += scanScriptToken({ part, index, scan, valueOptions });
  }
  if (!scan.scriptGiven && scan.firstOperand !== undefined) scan.text.add(scan.firstOperand);
  return scan;
}

/** The device a redirect discards output into, or reads nothing from. */
const DISCARD_DEVICE = "/dev/null";

/**
 * Every token of this part that names a file or a directory. The first
 * token (the program) is never named. See `isPathCandidate`.
 */
export function pathTokensOf(part: CommandPart): string[] {
  const name = part.tokens[0] ?? "";
  const named = new Set<string>();
  let afterEndOfOptions = false;
  const script = scriptText(part);
  for (const file of script.scriptFiles) named.add(file);
  for (let index = 0; index < part.tokens.length; index += 1) {
    if (script.text.has(index)) continue;
    const step = pathsNamedAt({ part, index, name, afterEndOfOptions });
    for (const path of step.paths) named.add(path);
    if (step.endsOptions) afterEndOfOptions = true;
  }
  return [...named];
}

/** The paths the token at `index` names, and whether it is the `--` that ends options. */
function pathsNamedAt({
  part,
  index,
  name,
  afterEndOfOptions,
}: {
  part: CommandPart;
  index: number;
  name: string;
  afterEndOfOptions: boolean;
}): { paths: string[]; endsOptions: boolean } {
  const token = part.tokens[index]!;
  const named = (...paths: string[]) => ({ paths, endsOptions: false });
  // `2>/dev/null` discards output rather than reaching a file outside the
  // folder; any other redirect target is judged as the path it names.
  if (part.redirectTarget[index] === true) return token === DISCARD_DEVICE ? named() : named(token);
  const asOption = optionPathsAt({ part, index, name, afterEndOfOptions });
  if (!afterEndOfOptions) return asOption;
  // After `--` the whole word is a file name too, on top of what it names as an option.
  const whole = wordAfterEndOfOptions({ part, index, name });
  return { paths: [...new Set([...asOption.paths, ...whole.paths])], endsOptions: true };
}

/** The paths a word names read as an option, an option value or an operand. */
function optionPathsAt({
  part,
  index,
  name,
  afterEndOfOptions,
}: {
  part: CommandPart;
  index: number;
  name: string;
  afterEndOfOptions: boolean;
}): { paths: string[]; endsOptions: boolean } {
  const token = part.tokens[index]!;
  const next = part.tokens[index + 1];
  const named = (...paths: string[]) => ({ paths, endsOptions: false });
  if ((token === "cd" || DIRECTORY_FLAGS.has(token)) && next !== undefined) return named(next);
  const valuePath = pathOfOptionValue({ part, index, name, afterEndOfOptions });
  if (valuePath !== undefined) return named(...valuePath);
  if (token === "--") return { paths: [], endsOptions: true };
  if (index === 0) return named();
  // A path attached to a short option, as in `-F/etc/passwd`, is judged as the path it names.
  const attached = /^-[A-Za-z]((?:\/|\.\.?\/|~\/).*)$/.exec(token);
  if (attached) return named(attached[1]!);
  if (isTextArgument({ name, token, quoted: part.quoted[index] === true })) return named();
  return isPathCandidate({ name, token, afterEndOfOptions }) ? named(token) : named();
}

/**
 * The path an option's value names at `index`: a git message file, or the value
 * of `--name=value`; an empty list when it names none, undefined when no value.
 */
function pathOfOptionValue({
  part,
  index,
  name,
  afterEndOfOptions,
}: {
  part: CommandPart;
  index: number;
  name: string;
  afterEndOfOptions: boolean;
}): string[] | undefined {
  const messageFile = index === 0 ? undefined : gitMessageFile({ part, index });
  if (messageFile !== undefined) return messageFile === "-" ? [] : [messageFile];
  const equals = /^(--[A-Za-z0-9-]+)=(.+)$/.exec(part.tokens[index]!);
  if (!equals) return undefined;
  const value = equals[2]!;
  const namesPath =
    DIRECTORY_FLAGS.has(equals[1]!) || isPathCandidate({ name, token: value, afterEndOfOptions });
  return namesPath ? [value] : [];
}

/** The git subcommands whose `-F` and `--file` read a message from a file. */
const GIT_MESSAGE_FILE_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "commit",
  "tag",
  "merge",
  "notes",
]);

/** A word after `--`: never an option, so it is a path unless it is text the command prints. */
function wordAfterEndOfOptions({
  part,
  index,
  name,
}: {
  part: CommandPart;
  index: number;
  name: string;
}): { paths: string[]; endsOptions: boolean } {
  const token = part.tokens[index]!;
  const text = TEXT_PRINTING_COMMANDS.has(name) && part.quoted[index] === true;
  const isPath = !text && isPathCandidate({ name, token, afterEndOfOptions: true });
  return { paths: isPath ? [token] : [], endsOptions: true };
}

/**
 * The message file `-F` or `--file` names at `index` in a git command that reads
 * one, written any way (`-F f`, `-Ff`, `--file f`, `--file=f`), or undefined.
 */
function gitMessageFile({ part, index }: { part: CommandPart; index: number }): string | undefined {
  if (part.tokens[0] !== "git") return undefined;
  const { subcommand } = readGitCommandLine(part.tokens.slice(1));
  if (subcommand === undefined || !GIT_MESSAGE_FILE_SUBCOMMANDS.has(subcommand)) return undefined;
  if (!gitOptionWordIndices(part.tokens).has(index)) return undefined;
  const token = part.tokens[index]!;
  // `-F` may end a bundle, as in `-aF message.txt`.
  if (/^-[A-Za-z]*F$/.test(token) || token === "--file") return part.tokens[index + 1];
  const joined = /^(?:-F|--file=)(.+)$/.exec(token);
  return joined?.[1];
}

/** Every message file a git command names. */
function messageFilesOf(part: CommandPart): string[] {
  return part.tokens.flatMap((_, index) => {
    const file = index === 0 ? undefined : gitMessageFile({ part, index });
    return file === undefined || file === "-" ? [] : [file];
  });
}

/**
 * The indices of the words of a git command line that are options of its
 * subcommand, as git reads them: a value an option takes is not one, and
 * nothing after `--` is.
 */
function gitOptionWordIndices(tokens: string[]): Set<number> {
  const { globals, subcommand, rest } = readGitCommandLine(tokens.slice(1));
  const read = subcommand === undefined ? undefined : gitOptionsFor({ subcommand, rest });
  const words = new Set<number>();
  if (read === undefined) return words;
  const offset = globals.length + 2;
  for (let at = 0; at < rest.length; at += 1) {
    const word = rest[at]!;
    if (word === "--") break;
    if (!word.startsWith("-") || word === "-") continue;
    words.add(offset + at);
    const option = readOptionWord({
      word,
      next: rest[at + 1],
      options: read.options,
      readOnlyCommand: false,
    });
    if (option.takesNext) at += 1;
  }
  return words;
}

/** File names a wildcard is measured against, for the secret-file rule. */
const SECRET_FILE_SAMPLES: readonly string[] = [
  ".env",
  ".env.local",
  ".envrc",
  "id_rsa",
  "id_ed25519",
  ".netrc",
  ".npmrc",
  ".pypirc",
  ".pgpass",
  ".git-credentials",
  "credentials",
  "secrets.yml",
  "token",
  "server.key",
  "key.pem",
  "keys.p12",
];

/**
 * True when what the shell expands this name to could be a secret file,
 * e.g. `.env*` and `*.pem` could each stand for one, `*.py` could not.
 */
function globCouldMatchSecret(name: string): boolean {
  if (!/[*?[]/.test(name)) return false;
  // A bracket list stands for anything here, so it can only find more names.
  const pattern = name
    .replace(/\[.*\]/, "*")
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  let expansion: RegExp;
  try {
    expansion = new RegExp(`^${pattern}$`);
  } catch {
    return true;
  }
  return SECRET_FILE_SAMPLES.some((sample) => expansion.test(sample));
}

/** The secret file a `<revision>:<path>` word names, e.g. `HEAD:.env`, or null. */
function secretGitObject(tokens: string[]): string | null {
  const paths = tokens
    .filter((token) => token.includes(":"))
    .map((token) => token.slice(token.lastIndexOf(":") + 1));
  const secret = paths.find((target) => target !== "" && isSecretPath(target));
  return secret === undefined ? null : path.basename(secret);
}

/**
 * The name of a file that may hold secrets this command part would read, or
 * null when it names none. A wildcard asks too, since what it stands for is
 * known to the shell and not here.
 */
export function secretFileRead(
  part: CommandPart,
  secretName: (word: string) => string | null = (word) =>
    isSecretPath(word) ? path.basename(word) : null,
): string | null {
  // A bare word of a command with its own vocabulary is a reference or a
  // pattern rather than a file name, so `git branch --list "langy/*"` is read
  // as the prefix of a branch and not as a wildcard over the folder.
  const name = part.tokens[0] ?? "";
  const ownVocabulary = VOCABULARY_COMMANDS.has(name);
  const object = commandWords(part)[0] === "git" ? secretGitObject(part.tokens) : null;
  if (object !== null) return object;
  // What `echo` and `printf` are given is text they print, so the only file
  // they touch is the one a redirect sends the text to.
  const candidates = TEXT_PRINTING_COMMANDS.has(name)
    ? part.tokens.filter((_, index) => part.redirectTarget[index] === true)
    : pathTokensOf(part);
  const among = secretAmong({ candidates, secretName, ownVocabulary, part });
  if (among !== null) return among;
  if (!ownVocabulary) return null;
  // An unquoted wildcard is a file pattern to the shell, git included.
  const pattern = part.tokens.find(
    (token, index) =>
      index > 0 &&
      part.quoted[index] !== true &&
      !token.startsWith("-") &&
      globCouldMatchSecret(path.basename(token)),
  );
  return pattern === undefined ? null : path.basename(pattern);
}

/** The first path word that may hold secrets, by what it reaches or what it could stand for. */
function secretAmong({
  candidates,
  secretName,
  ownVocabulary,
  part,
}: {
  candidates: string[];
  secretName: (word: string) => string | null;
  ownVocabulary: boolean;
  part: CommandPart;
}): string | null {
  const messageFiles = messageFilesOf(part);
  for (const token of candidates) {
    const secret = secretName(token);
    if (secret !== null) return secret;
    const isFileWord = !ownVocabulary || messageFiles.includes(token);
    if (isFileWord && globCouldMatchSecret(path.basename(token))) return path.basename(token);
  }
  return null;
}

/** The path this part would leave the folder through, or null. */
function boundaryEscape({
  part,
  root,
  realpath,
  homedir,
  reaches,
}: {
  part: CommandPart;
  root: string;
  realpath?: (value: string) => string;
  homedir?: string;
  reaches: (word: string, keeps: boolean) => string[];
}): string | null {
  const redirected = new Set(part.tokens.filter((_, index) => part.redirectTarget[index] === true));
  const opens = opensLinks(part);
  const reads = READ_ONLY_COMMANDS.has(commandWords(part)[0] ?? "");
  const opened = new Set([...messageFilesOf(part), ...openedWordsOf(part)]);
  for (const word of pathTokensOf(part)) {
    const opensLink = opens || redirected.has(word) || opened.has(word);
    // A command that keeps links reads the names a wildcard matches, never what they lead to.
    for (const target of reaches(word, !opensLink)) {
      const check = resolvePathInsideRoot({ target, root, realpath, homedir });
      const follows = opensLink || target !== word;
      const outside = readingOutside({ check, root, realpath, opensLink: follows });
      if (outside !== null) return outsideMessage({ target, resolved: outside, root });
      const writes = redirected.has(word) || !reads;
      if (opensLink && writes && leadsNowhereKnown(check)) return unclearLinkMessage(target);
    }
  }
  return hiddenEscape({ part, root, realpath, homedir, reaches });
}

/** The path a part leaves the folder through inside a word that is not read as a path. */
function hiddenEscape({
  part,
  root,
  realpath,
  homedir,
  reaches,
}: {
  part: CommandPart;
  root: string;
  realpath?: (value: string) => string;
  homedir?: string;
  reaches: (word: string, keeps: boolean) => string[];
}): string | null {
  return hiddenOutside({
    targets: hiddenPathsOf({ part, root }),
    root,
    realpath,
    homedir,
    reaches,
  });
}

/**
 * The first of these second readings that leads outside: one that is, or goes
 * through, a link in the folder, or a wildcard whose matches lead outside.
 */
function hiddenOutside({
  targets,
  root,
  realpath,
  homedir,
  reaches = (word) => [word],
}: {
  targets: string[];
  root: string;
  realpath?: (value: string) => string;
  homedir?: string;
  reaches?: (word: string, keeps: boolean) => string[];
}): string | null {
  for (const word of targets) {
    const linked = passesLinkInFolder({ target: word, root }) ? [word] : [];
    for (const target of [...linked, ...reaches(word, false).slice(1)]) {
      const check = resolvePathInsideRoot({ target, root, realpath, homedir });
      const outside = readingOutside({ check, root, realpath, opensLink: true });
      if (outside !== null) return outsideMessage({ target, resolved: outside, root });
    }
  }
  return null;
}

/** True when the word, read step by step from the folder, is or goes through a link in it. */
function passesLinkInFolder({ target, root }: { target: string; root: string }): boolean {
  if (target.startsWith("~")) return false;
  let place = path.isAbsolute(target) ? "/" : root;
  for (const step of target.split("/")) {
    if (step === "" || step === ".") continue;
    place = step === ".." ? path.dirname(place) : path.join(place, step);
    const inFolder = place.startsWith(`${root}/`);
    if (inFolder && linkAt(place) !== "none") return true;
  }
  return false;
}

/** Commands that handle a link as the link itself and never open or change what it names. */
const KEEPS_LINKS: ReadonlySet<string> = new Set(
  "git rm unlink mv ln readlink find test [ echo printf file".split(" "),
);

/** The options, alone, grouped or in long form, that make a link-keeping command follow links. */
const FOLLOWS_WITH: Readonly<Record<string, RegExp>> = {
  du: /^(?:-[A-Za-z]*[LDH][A-Za-z]*|--dereference.*)$/,
  tree: /^-[A-Za-z]*l[A-Za-z]*$/,
  find: /^-(?:L|H|follow|exec|execdir|ok|okdir)$/,
  ls: /^(?:-[A-Za-z]*[LH][A-Za-z]*|--dereference.*)$/,
  stat: /^(?:-[A-Za-z]*L[A-Za-z]*|--dereference)$/,
  file: /^(?:-[A-Za-z]*L[A-Za-z]*|--dereference)$/,
};

/** `chown` and `chgrp` change the link itself only with `-h`. */
const CHANGES_LINK_WITH_H: ReadonlySet<string> = new Set(["chown", "chgrp"]);

/** True when the command opens or changes the files it names, through a link too. */
function opensLinks(part: CommandPart): boolean {
  const [name = "", ...rest] = commandWords(part);
  if (name === "git") return gitComparesFiles(rest);
  if (CHANGES_LINK_WITH_H.has(name)) return !rest.some((word) => /^-[A-Za-z]*h/.test(word));
  if (!NAMES_ONLY_COMMANDS.has(name) && !KEEPS_LINKS.has(name)) return true;
  const follows = FOLLOWS_WITH[name];
  return follows !== undefined && rest.some((word) => follows.test(word));
}

/** True for `git diff --no-index`, which reads two files as any command does. */
function gitComparesFiles(args: string[]): boolean {
  const { subcommand, rest } = readGitCommandLine(args);
  return subcommand === "diff" && rest.includes("--no-index");
}

/** Git commands that open each file they are given themselves. */
const GIT_OPENS_OPERANDS: ReadonlySet<string> = new Set(
  "merge-file mailinfo interpret-trailers hash-object apply am".split(" "),
);

/** Options whose next word is a file git opens, by git command. */
const GIT_FILE_OPTIONS: Readonly<Record<string, ReadonlySet<string>>> = {
  config: new Set(["--file", "-f"]),
  commit: new Set(["-F", "--file", "-t", "--template"]),
  tag: new Set(["-F", "--file"]),
  notes: new Set(["-F", "--file"]),
  blame: new Set(["--contents"]),
  diff: new Set(["-O"]),
};

/** The words naming a file git opens itself; git reads every other word as its own. */
function gitOpenedWords(args: string[]): string[] {
  const { subcommand = "", rest } = readGitCommandLine(args);
  const options = GIT_FILE_OPTIONS[subcommand];
  const opened = rest.flatMap((word, index) =>
    word === "--pathspec-from-file" || options?.has(word) === true ? [rest[index + 1] ?? ""] : [],
  );
  const operands = rest.filter((word) => !word.startsWith("-"));
  if (GIT_OPENS_OPERANDS.has(subcommand) || gitComparesFiles(args)) opened.push(...operands);
  if (subcommand === "bundle") opened.push(operands[1] ?? "");
  return opened;
}

/** Options of commands that keep links whose value is a file they open: a list or an output. */
const OPENED_VALUES: Readonly<Record<string, ReadonlySet<string>>> = {
  du: new Set(["--files0-from", "-X", "--exclude-from"]),
  tree: new Set(["-o", "--fromfile"]),
  file: new Set(["-f", "--files-from", "-m", "--magic-file"]),
  find: new Set(["-fprint", "-fprint0", "-fprintf", "-fls", "-files0-from"]),
  mv: new Set(["-t", "--target-directory"]),
  ln: new Set(["-t", "--target-directory"]),
};

/**
 * The words a step that keeps links still opens: the value of an option that names
 * a file list or an output, and the target folder of `mv` and `ln`, which they write into.
 */
function openedWordsOf(part: CommandPart): string[] {
  const [name = "", ...rest] = commandWords(part);
  const options = OPENED_VALUES[name];
  const opened: string[] = [];
  for (const [index, word] of rest.entries()) {
    const equals = /^(--[A-Za-z0-9-]+)=(.+)$/.exec(word);
    if (equals !== null && options?.has(equals[1]!) === true) opened.push(equals[2]!);
    if (options?.has(word) === true && rest[index + 1] !== undefined) opened.push(rest[index + 1]!);
  }
  const operands = rest.filter((word) => !word.startsWith("-"));
  if ((name === "mv" || name === "ln") && operands.length > 1) opened.push(operands.at(-1)!);
  return opened;
}

/** Commands whose words are search patterns or text, never a path carried inside a word. */
const NO_HIDDEN_PATHS: ReadonlySet<string> = new Set(
  "echo printf grep egrep fgrep rg ag".split(" "),
);

/** Options whose next word a command writes to, though it is not read as a path. */
const OUTPUT_OPERANDS: Readonly<Record<string, ReadonlySet<string>>> = {
  find: new Set(["-fprint", "-fprint0", "-fprintf", "-fls"]),
  tree: new Set(["-o"]),
  git: new Set(["--output", "-o", "--output-directory"]),
};

/**
 * Words that carry a path the part may read or write without it being read as one:
 * a value stuck to a short option, the value of a `key=value` word, an output
 * operand, a git bundle file and the files a sed or awk script writes.
 */
function hiddenPathsOf({ part, root }: { part: CommandPart; root: string }): string[] {
  const start = part.tokens.findIndex((token) => !ASSIGNMENT.test(token));
  const name = start === -1 ? "" : part.tokens[start]!;
  if (NO_HIDDEN_PATHS.has(name) || part.judgedWhereMoved === true) return [];
  const found = wordsCarryingPaths({ part, start, name, root });
  return [...found, ...scriptWrites(part)]
    .filter((each) => each !== "")
    .map((target) => fromFolder({ target, part }));
}

/** The words of a part, from its command name on, that may carry a path. */
function wordsCarryingPaths({
  part,
  start,
  name,
  root,
}: {
  part: CommandPart;
  start: number;
  name: string;
  root: string;
}): string[] {
  const skipped = new Set([
    start,
    ...(name === "git" ? gitMessageIndices(part) : []),
    ...scriptText(part).text,
  ]);
  const end = part.tokens.indexOf("--");
  const base = path.resolve(root, part.movedTo ?? ".");
  const found = name === "git" ? gitOpenedWords(part.tokens.slice(start + 1)) : [];
  for (const [index, token] of part.tokens.entries()) {
    if (skipped.has(index)) continue;
    // After `--` a word is a path of its own, judged as one, never an option carrying one.
    if (end === -1 || index < end) found.push(...stuckValue({ token, base }));
    found.push(...operandOf({ part, name, index }));
  }
  return found;
}

/** The word after an option whose value the command writes to. */
function operandOf({ part, name, index }: { part: CommandPart; name: string; index: number }) {
  const output = OUTPUT_OPERANDS[name]?.has(part.tokens[index]!) === true;
  return output ? [part.tokens[index + 1] ?? ""] : [];
}

/** The longest path and the longest name a file system takes. */
const PATH_MAX = 4096;

/** A variable set for one command, `NAME=value`, before its name. */
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** A relative word read from the folder a plain `cd` moved its part to. */
const fromFolder = ({ target, part }: { target: string; part: CommandPart }): string =>
  part.movedTo === undefined || /^[~/]/.test(target) ? target : `${part.movedTo}/${target}`;

/**
 * The readings of a word that may carry a path: a `key=value` value, and each tail of a
 * short option up to one that starts like a path or with a name the folder has. Only one
 * that is, or goes through, a link in the folder is judged: plain text keeps its answer.
 */
function stuckValue({ token, base }: { token: string; base: string }): string[] {
  const readings: string[] = [];
  const equals = token.indexOf("=");
  if (equals > 0) readings.push(token.slice(equals + 1));
  if (!/^-[^-]./.test(token)) return readings;
  // A last reading of one letter is an option of its own far more often than a file name;
  // one longer than a path can be is none.
  for (let at = Math.max(2, token.length - PATH_MAX); at < token.length - 1; at += 1) {
    const reading = token.slice(at);
    readings.push(reading);
    const slash = token.indexOf("/", at);
    const first = slash === -1 ? reading : token.slice(at, slash);
    // A reading that starts like a path, or with a name the folder has, is the value.
    const named = stepAt(path.resolve(base, first)) !== "missing";
    if (named || /^[./~]/.test(reading)) break;
  }
  return readings;
}

/** The indices of a git message or search text: `-m`, `--message` and the search options. */
function gitMessageIndices(part: CommandPart): Set<number> {
  const indices = new Set<number>();
  for (const [index, token] of part.tokens.entries()) {
    if (/^-[A-Za-z]*m/.test(token) || token.startsWith("--message")) indices.add(index);
    if (GIT_SEARCH_TEXT.test(token)) indices.add(index);
    if (/^-[A-Za-z]*m$/.test(token) || token === "--message") indices.add(index + 1);
  }
  return indices;
}

/** A git option whose value is a search text or a name, never a path. */
const GIT_SEARCH_TEXT =
  /^(?:-[GSIe].|--(?:grep|grep-reflog|author|committer|ignore-matching-lines)=)/;

const SCRIPT_WRITERS: ReadonlySet<string> = new Set(["sed", "gsed", "awk", "gawk", "mawk"]);

/** The files a sed or awk script writes: sed's `w` and awk's `>` and `>>` targets. */
function scriptWrites(part: CommandPart): string[] {
  const [name = ""] = part.tokens;
  if (!SCRIPT_WRITERS.has(name)) return [];
  const texts = [...scriptText(part).text].map((index) => part.tokens[index] ?? "");
  if (name.endsWith("sed")) return texts.flatMap(sedWrites);
  return texts.flatMap((text) => [...text.matchAll(/>>?\s*"([^"]+)"/g)].map((match) => match[1]!));
}

/**
 * The files a sed script writes: a `w` or `W` where a command stands, after its
 * address, and the `w` flag of an `s` command; text inside a pattern is no command.
 */
function sedWrites(script: string): string[] {
  const reader = new SedReader(script);
  const files: string[] = [];
  while (!reader.done()) files.push(...reader.nextCommandWrites());
  return files.filter((file) => file !== "");
}

/** Reads a sed script one command at a time, for the files it writes. */
class SedReader {
  private at = 0;

  constructor(private readonly script: string) {}

  done(): boolean {
    return this.at >= this.script.length;
  }

  /** Skips an address and reads one command: a file for `w`, `W` or an `s` with the `w` flag. */
  nextCommandWrites(): string[] {
    while (/[\s;{}!,0-9$]/.test(this.script[this.at] ?? "")) this.at += 1;
    const char = this.script[this.at];
    if (char === "/" || char === "\\") {
      this.at += char === "\\" ? 1 : 0;
      this.skipDelimited();
      return [];
    }
    this.at += 1;
    if (char === "w" || char === "W") return [this.restOfLine()];
    if (char === "s" || char === "y") return this.substitutionWrites();
    if ("aicrRbtT:e".includes(char ?? "")) this.restOfLine();
    return [];
  }

  private substitutionWrites(): string[] {
    this.skipDelimited();
    this.at -= 1;
    this.skipDelimited();
    const flags = /^[A-Za-z0-9]*/.exec(this.script.slice(this.at))![0];
    this.at += flags.length;
    const written = flags.indexOf("w");
    return written === -1 ? [] : [`${flags.slice(written + 1)}${this.restOfLine()}`.trim()];
  }

  private skipDelimited(): void {
    const delimiter = this.script[this.at];
    this.at += 1;
    while (this.at < this.script.length && this.script[this.at] !== delimiter) {
      this.at += this.script[this.at] === "\\" ? 2 : 1;
    }
    this.at += 1;
  }

  private restOfLine(): string {
    const end = this.script.indexOf("\n", this.at);
    const stop = end === -1 ? this.script.length : end;
    const text = this.script.slice(this.at, stop).trim();
    this.at = stop;
    return text;
  }
}

/** The words of a line the refusals judge: brace lists written out, second readings, after `cd`. */
function judgedWordsOf({ command, root }: { command: string; root: string }): string[] {
  const parsed = parseCommand(command);
  const folders = foldersOfParts({
    parts: parsed.parts,
    root,
    realpath: defaultRealpath,
    isDirectory: defaultIsDirectory,
  });
  const movedOf = movedParts({ folders, unquotedWildcards: new Set() });
  return judgedParts({ parts: parsed.parts, movedOf }).flatMap((written) => {
    const { part } = withBracesWrittenOut(written);
    return [...pathTokensOf(part), ...hiddenPathsOf({ part, root })];
  });
}

/**
 * Where every path a call names leads now, as one text: the same text later means
 * the call still reaches the same places. Used to check a call again after its card.
 */
export function placesOf({ call, root }: { call: LocalToolCall; root: string }): string {
  const targets =
    call.tool === "local_bash"
      ? judgedWordsOf({ command: call.params.command, root })
      : [
          ("path" in call.params ? call.params.path : undefined) ??
            (call.tool === "local_langwatch_env" ? ".env" : "."),
        ];
  return targets
    .map((target) => {
      const check = resolvePathInsideRoot({ target, root });
      return `${target}>${check.resolved}>${placeOf(check)}`;
    })
    .join("\n");
}

/**
 * What the CLI does with one call: run it, ask the user, or refuse with a
 * pushback the model can act on. Skipping permission checks turns every ask
 * into a run, but never a refusal: the boundary and privilege rule hold always.
 */
export function decide({
  call,
  root,
  grants,
  skipPermissions,
  realpath,
  isDirectory,
  isFile,
  isGitRepository,
  isGitDirectory,
  folder,
  homedir,
}: PolicyInput): PolicyDecision {
  const decision =
    call.tool === "local_bash"
      ? decideBash({
          command: call.params.command,
          root,
          grants,
          realpath,
          isDirectory,
          isFile,
          // Skip mode runs whatever git answers, so git is not started for it.
          isGitRepository: skipPermissions ? () => null : isGitRepository,
          isGitDirectory,
          folder,
          homedir,
          checksOff: skipPermissions,
        })
      : decideFileTool({ call, root, realpath, isGitDirectory, homedir });

  if (skipPermissions && decision.kind !== "refuse") return { kind: "run", answered: true };
  return decision;
}
