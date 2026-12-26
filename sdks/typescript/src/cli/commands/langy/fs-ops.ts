/**
 * The file tools, in Node, so the shared folder needs no host tool at all.
 * Every path goes through the folder boundary here as well as in `policy.ts`.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import {
  isAppendEdit,
  type LocalEditParams,
  type LocalFindParams,
  type LocalGrepParams,
  type LocalLangwatchEnvParams,
  type LocalLsParams,
  type LocalReadParams,
  type LocalWriteParams,
} from "../../../agent/local-control-protocol";
import { LocalCallFailure } from "./errors";
import { makeFolders, NO_FOLLOW, NotAPlainStep, openPlain, stepsArePlain } from "./folder-files";
import {
  isSecretPath,
  leadsNowhereKnown,
  placeOf,
  readingOutside,
  resolvePathInsideRoot,
  unclearLinkMessage,
} from "./policy";

/** Directories skipped when the folder has no `.gitignore` to read. */
const ALWAYS_SKIPPED = new Set([".git", "node_modules"]);

/** How many bytes of one file the search reads before it gives up on it. */
const MAX_SEARCHED_FILE_BYTES = 2 * 1024 * 1024;

const DEFAULT_GREP_LIMIT = 200;
const DEFAULT_FIND_LIMIT = 500;
const DEFAULT_LS_LIMIT = 500;
const DEFAULT_READ_LINES = 2_000;

/**
 * The absolute path of a target inside the folder. Refuses anything that
 * resolves outside, naming the folder that is allowed.
 */
export function insideRoot({ target, root }: { target: string; root: string }): string {
  const check = resolvePathInsideRoot({ target, root });
  const outside = readingOutside({ check, root, opensLink: true });
  if (outside !== null) {
    throw new LocalCallFailure({
      code: "path_refused",
      message: `Only paths inside ${root} are allowed. "${target}" resolves to ${outside}, which is outside it.`,
    });
  }
  return placeOf(check);
}

/** Where a write to the path lands, judged: inside the folder, through no link of unknown end. */
export function writePlace({ target, root }: { target: string; root: string }): string {
  const check = resolvePathInsideRoot({ target, root });
  if (leadsNowhereKnown(check)) {
    throw new LocalCallFailure({ code: "path_refused", message: unclearLinkMessage(target) });
  }
  return insideRoot({ target, root });
}

const changedSince = ({ target, now }: { target: string; now: string }): LocalCallFailure =>
  new LocalCallFailure({
    code: "path_refused",
    message: `"${target}" changed since it was decided: it now leads to ${now}, so nothing was written.`,
  });

/** The place to write to: the one decided on, refused when the path now leads elsewhere. */
function placeToWrite({
  target,
  root,
  decided,
}: {
  target: string;
  root: string;
  decided?: string;
}): string {
  const place = writePlace({ target, root });
  if (decided !== undefined && place !== decided) throw changedSince({ target, now: place });
  return place;
}

/**
 * Writes to a place already judged. Missing folders are made one step at a time
 * and a step that is not a plain folder stops it; then every step is resolved
 * and checked again, and the file is opened without following a link.
 */
export function writeInside({
  place,
  root,
  content,
}: {
  place: string;
  root: string;
  content: string;
}): void {
  const rootReal = fs.realpathSync.native(root);
  let fd: number;
  try {
    makeFolders({ folder: path.dirname(place), rootReal });
    if (isFolder(place)) throw wrongKind({ step: place });
    const now = writePlace({ target: place, root });
    if (now !== place || !stepsArePlain({ place, rootReal })) {
      throw changedSince({ target: place, now });
    }
    fd = openPlain({ place, flags: WRITE_FLAGS });
  } catch (error) {
    if (!(error instanceof NotAPlainStep)) throw error;
    if (error.kind === "wrong kind") throw wrongKind({ step: error.step });
    throw changedSince({ target: place, now: error.step });
  }
  try {
    fs.writeFileSync(fd, content, "utf8");
  } finally {
    fs.closeSync(fd);
  }
}

const WRITE_FLAGS = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC;

const isFolder = (place: string): boolean => {
  try {
    return fs.lstatSync(place).isDirectory();
  } catch {
    return false;
  }
};

/** A folder where the file goes, or a file where a folder on the way goes. */
const wrongKind = ({ step }: { step: string }): LocalCallFailure =>
  new LocalCallFailure({
    code: "exec_failed",
    message: `${step} is ${isFolder(step) ? "a folder" : "not a folder"}, so nothing was written there.`,
  });

/** The text of a place, or null when it is not there; a link at its last step is not followed. */
function currentText(place: string): string | null {
  let fd: number;
  try {
    fd = fs.openSync(place, fs.constants.O_RDONLY | NO_FOLLOW);
  } catch {
    return null;
  }
  try {
    return fs.readFileSync(fd, "utf8");
  } catch {
    // A folder opens but cannot be read as text: there is no such file.
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

const notFound = ({ target }: { target: string }): LocalCallFailure =>
  new LocalCallFailure({
    code: "not_found",
    message: `There is no ${target} in the shared folder.`,
  });

/** The file as numbered lines, the way the model reads a file everywhere else. */
export function readFile({ params, root }: { params: LocalReadParams; root: string }): string {
  const target = insideRoot({ target: params.path, root });
  let content: string;
  try {
    content = fs.readFileSync(target, "utf8");
  } catch {
    throw notFound({ target: params.path });
  }
  const lines = content.split("\n");
  const from = Math.max(1, params.offset ?? 1);
  const count = params.limit ?? DEFAULT_READ_LINES;
  const slice = lines.slice(from - 1, from - 1 + count);
  const numbered = slice.map((line, index) => `${from + index}\t${line}`).join("\n");
  const rest = lines.length - (from - 1 + slice.length);
  return rest > 0
    ? `${numbered}\n[${rest} more line${rest === 1 ? "" : "s"}. Read again with offset ${from + slice.length}.]`
    : numbered;
}

/**
 * Writes the file, creating the directories it needs. The boundary is checked
 * again on the resolved path right before the write.
 */
export function writeFile({
  params,
  root,
  decided,
}: {
  params: LocalWriteParams;
  root: string;
  /** The place the path led to when the call was decided. */
  decided?: string;
}): string {
  const target = placeToWrite({ target: params.path, root, ...(decided ? { decided } : {}) });
  writeInside({ place: target, root, content: params.content });
  const lines = params.content === "" ? 0 : params.content.split("\n").length;
  return `Wrote ${path.relative(root, target)} (${lines} line${lines === 1 ? "" : "s"}).`;
}

/**
 * Applies the edits in order. Each `oldText` must appear exactly once, so an edit is never applied
 * to the wrong place; anything else is an error the model can act on. An append goes at the end of
 * the file, on its own line, and creates the file when there is none.
 */
export function editFile({
  params,
  root,
  decided,
}: {
  params: LocalEditParams;
  root: string;
  decided?: string;
}): string {
  const target = placeToWrite({ target: params.path, root, ...(decided ? { decided } : {}) });
  let content = currentText(target);
  if (content === null) {
    if (!params.edits.every(isAppendEdit)) {
      throw notFound({ target: params.path });
    }
    content = "";
  }
  for (const [index, edit] of params.edits.entries()) {
    if (isAppendEdit(edit)) {
      content = appendText({ content, text: edit.append });
      continue;
    }
    const occurrences = content.split(edit.oldText).length - 1;
    if (occurrences === 0) {
      throw new LocalCallFailure({
        code: "not_found",
        message: `Edit ${index + 1} of ${params.edits.length} did not apply: its old text is not in ${params.path}. Read the file again and repeat the text exactly, whitespace included.`,
      });
    }
    if (occurrences > 1) {
      throw new LocalCallFailure({
        code: "not_found",
        message: `Edit ${index + 1} of ${params.edits.length} did not apply: its old text is in ${params.path} ${occurrences} times. Give more of the surrounding lines so the text appears once.`,
      });
    }
    content = content.replace(edit.oldText, edit.newText);
  }
  writeInside({ place: target, root, content });
  return `Applied ${params.edits.length} edit${params.edits.length === 1 ? "" : "s"} to ${path.relative(root, target)}.`;
}

/** The content with `text` added as its last line(s), never mid-line. */
function appendText({ content, text }: { content: string; text: string }): string {
  const joined = content === "" || content.endsWith("\n") ? content : `${content}\n`;
  return text.endsWith("\n") ? `${joined}${text}` : `${joined}${text}\n`;
}

/** The variables the app reads to send traces to this project. */
const LANGWATCH_ENV_VARIABLES = ["LANGWATCH_API_KEY", "LANGWATCH_ENDPOINT"] as const;

/**
 * Sets LANGWATCH_API_KEY and LANGWATCH_ENDPOINT in the env file, replacing the lines that already
 * set them and appending the others, so every other line stays as it was. Creates the file when
 * there is none. Answers with the variable names only: the key is written, never reported.
 */
export function writeLangwatchEnv({
  params,
  root,
  apiKey,
  endpoint,
  projectName,
  decided,
}: {
  params: LocalLangwatchEnvParams;
  root: string;
  apiKey: string;
  endpoint: string;
  projectName: string;
  decided?: string;
}): string {
  const relative = params.path ?? ".env";
  const target = placeToWrite({ target: relative, root, ...(decided ? { decided } : {}) });
  const content = currentText(target) ?? "";
  const values: Record<(typeof LANGWATCH_ENV_VARIABLES)[number], string> = {
    LANGWATCH_API_KEY: apiKey,
    LANGWATCH_ENDPOINT: endpoint,
  };
  const seen = new Set<string>();
  const lines = content === "" ? [] : content.split("\n");
  const kept = lines.map((line) => {
    const match = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=/.exec(line);
    const name = match?.[1];
    if (name === undefined || !(name in values) || seen.has(name)) return line;
    seen.add(name);
    return `${name}=${values[name as keyof typeof values]}`;
  });
  if (kept.length > 0 && kept[kept.length - 1] === "") kept.pop();
  for (const name of LANGWATCH_ENV_VARIABLES) {
    if (!seen.has(name)) kept.push(`${name}=${values[name]}`);
  }
  writeInside({ place: target, root, content: `${kept.join("\n")}\n` });
  return `Set LANGWATCH_API_KEY and LANGWATCH_ENDPOINT in ${path.relative(root, target)} for project ${projectName}.`;
}

/** The names in one directory, directories first, marked with a trailing slash. */
export function listDirectory({ params, root }: { params: LocalLsParams; root: string }): string {
  const target = insideRoot({ target: params.path ?? ".", root });
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(target, { withFileTypes: true });
  } catch {
    throw notFound({ target: params.path ?? "." });
  }
  const limit = params.limit ?? DEFAULT_LS_LIMIT;
  const named = entries
    .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name))
    .toSorted((left, right) => {
      const byKind = Number(right.endsWith("/")) - Number(left.endsWith("/"));
      return byKind === 0 ? left.localeCompare(right) : byKind;
    });
  const shown = named.slice(0, limit);
  const rest = named.length - shown.length;
  const header = path.relative(root, target) || ".";
  return [`${header}:`, ...shown, ...(rest > 0 ? [`[${rest} more entries]`] : [])].join("\n");
}

// ---------------------------------------------------------------------------
// Walking the folder
// ---------------------------------------------------------------------------

/** One `.gitignore` rule, as a matcher over a path relative to the folder. */
interface IgnoreRule {
  test: RegExp;
  negated: boolean;
  directoryOnly: boolean;
}

const globFragmentAt = (pattern: string, index: number): { source: string; nextIndex: number } => {
  const char = pattern[index]!;
  if (char === "*") {
    if (pattern[index + 1] === "*") {
      const crossesDirectories = pattern[index + 2] === "/";
      return {
        source: crossesDirectories ? "(?:.*/)?" : ".*",
        nextIndex: index + (crossesDirectories ? 3 : 2),
      };
    }
    return { source: "[^/]*", nextIndex: index + 1 };
  }
  if (char === "?") {
    return { source: "[^/]", nextIndex: index + 1 };
  }
  return {
    source: char.replace(/[.+^${}()|[\]\\]/g, "\\$&"),
    nextIndex: index + 1,
  };
};

/** A glob as a regular expression: `*`, `**` and `?` and nothing else. */
export function globToRegExp(pattern: string): RegExp {
  let source = "";
  let index = 0;
  while (index < pattern.length) {
    const fragment = globFragmentAt(pattern, index);
    source += fragment.source;
    index = fragment.nextIndex;
  }
  return new RegExp(`^${source}$`);
}

const ruleFrom = (line: string): IgnoreRule | null => {
  let pattern = line.trim();
  if (pattern === "" || pattern.startsWith("#")) return null;
  const negated = pattern.startsWith("!");
  if (negated) pattern = pattern.slice(1);
  const directoryOnly = pattern.endsWith("/");
  if (directoryOnly) pattern = pattern.slice(0, -1);
  const anchored = pattern.startsWith("/");
  if (anchored) pattern = pattern.slice(1);
  const body = globToRegExp(pattern).source.replace(/^\^|\$$/g, "");
  const test = anchored ? new RegExp(`^${body}(?:/|$)`) : new RegExp(`(?:^|/)${body}(?:/|$)`);
  return { test, negated, directoryOnly };
};

/** The folder's own ignore rules, or the two defaults when it has none. */
export function loadIgnoreRules(root: string): IgnoreRule[] {
  const file = path.join(root, ".gitignore");
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return [];
  }
  return text
    .split("\n")
    .map(ruleFrom)
    .filter((rule): rule is IgnoreRule => rule !== null);
}

const isIgnored = ({
  relative,
  isDirectory,
  rules,
}: {
  relative: string;
  isDirectory: boolean;
  rules: IgnoreRule[];
}): boolean => {
  const candidate = isDirectory ? `${relative}/` : relative;
  let ignored = false;
  for (const rule of rules) {
    if (rule.directoryOnly && !isDirectory) continue;
    if (!rule.test.test(candidate)) continue;
    ignored = !rule.negated;
  }
  return ignored;
};

function* walkEntries({
  entries,
  from,
  root,
  rules,
}: {
  entries: fs.Dirent[];
  from: string;
  root: string;
  rules: IgnoreRule[];
}): Generator<string> {
  for (const entry of entries) {
    if (ALWAYS_SKIPPED.has(entry.name)) continue;
    const absolute = path.join(from, entry.name);
    const relative = path.relative(root, absolute);
    const isDirectory = entry.isDirectory();
    if (isIgnored({ relative, isDirectory, rules })) continue;
    if (entry.isSymbolicLink()) {
      // A link is followed only when it stays inside the folder.
      const check = resolvePathInsideRoot({ target: absolute, root });
      if (!check.inside) continue;
    }
    if (isDirectory) {
      yield* walkFiles({ from: absolute, root, rules });
      continue;
    }
    if (entry.isFile()) yield relative;
  }
}

/**
 * Every file under `from`, relative to the folder. `.git` and `node_modules`
 * are always skipped; the folder's `.gitignore` is honored on top of that.
 */
export function* walkFiles({
  from,
  root,
  rules,
}: {
  from: string;
  root: string;
  rules: IgnoreRule[];
}): Generator<string> {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(from, { withFileTypes: true });
  } catch {
    return;
  }
  yield* walkEntries({ entries, from, root, rules });
}

const escapeLiteral = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The file's lines, or none when it is too large, unreadable or binary. */
const searchableLines = (absolute: string): string[] => {
  let content: string;
  try {
    if (fs.statSync(absolute).size > MAX_SEARCHED_FILE_BYTES) return [];
    content = fs.readFileSync(absolute, "utf8");
  } catch {
    return [];
  }
  // A null byte means a binary file: searching it produces noise.
  if (content.includes("\u0000")) return [];
  return content.split("\n");
};

const appendMatchingLines = ({
  relative,
  lines,
  matcher,
  context,
  limit,
  found,
}: {
  relative: string;
  lines: string[];
  matcher: RegExp;
  context: number;
  limit: number;
  found: string[];
}): void => {
  for (const [index, line] of lines.entries()) {
    if (found.length >= limit) break;
    if (!matcher.test(line)) continue;
    const first = Math.max(0, index - context);
    const last = Math.min(lines.length - 1, index + context);
    for (let cursor = first; cursor <= last; cursor += 1) {
      const marker = cursor === index ? ":" : "-";
      found.push(`${relative}${marker}${cursor + 1}${marker}${lines[cursor]}`);
    }
  }
};

/**
 * The line matcher for a search. A pattern that does not compile as a regular
 * expression (`create_prompt(`) is searched as plain text, and the note says so.
 */
export function grepMatcher(params: Pick<LocalGrepParams, "pattern" | "literal" | "ignoreCase">): {
  matcher: RegExp;
  fallbackNote: string | null;
} {
  const flags = params.ignoreCase ? "i" : "";
  if (params.literal)
    return { matcher: new RegExp(escapeLiteral(params.pattern), flags), fallbackNote: null };
  try {
    return { matcher: new RegExp(params.pattern, flags), fallbackNote: null };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return {
      matcher: new RegExp(escapeLiteral(params.pattern), flags),
      fallbackNote: `[the pattern is not a valid regular expression (${reason}), so it was searched as plain text; pass literal: true to search text on purpose]`,
    };
  }
}

/** The line that names the files a search left out, up to ten, empty when none. */
function leftOutNote(leftOut: string[]): string {
  if (leftOut.length === 0) return "";
  const files =
    leftOut.length === 1
      ? "1 file that may hold secrets was"
      : `${leftOut.length} files that may hold secrets were`;
  const more = leftOut.length > 10 ? ` and ${leftOut.length - 10} more` : "";
  return `\n[${files} left out: ${leftOut.slice(0, 10).join(", ")}${more}; reading one asks first]`;
}

/** Text search over the folder, with the matching lines and their numbers. */
export function grep({ params, root }: { params: LocalGrepParams; root: string }): string {
  const from = insideRoot({ target: params.path ?? ".", root });
  const { matcher, fallbackNote } = grepMatcher(params);
  const glob = params.glob === undefined ? null : globToRegExp(params.glob);
  const limit = params.limit ?? DEFAULT_GREP_LIMIT;
  const context = params.context ?? 0;
  const rules = loadIgnoreRules(root);
  const found: string[] = [];
  const leftOut: string[] = [];

  for (const relative of walkFiles({ from, root, rules })) {
    if (found.length >= limit) break;
    if (glob && !glob.test(relative)) continue;
    // Links are not walked and the start is its real path, so the name is the file read.
    if (isSecretPath(relative)) {
      leftOut.push(relative);
      continue;
    }
    const lines = searchableLines(path.join(root, relative));
    appendMatchingLines({ relative, lines, matcher, context, limit, found });
  }
  const prefix = fallbackNote ? `${fallbackNote}\n` : "";
  const suffix = leftOutNote(leftOut);
  if (found.length === 0) return `${prefix}No line matches ${params.pattern}.${suffix}`;
  return found.length >= limit
    ? `${prefix}${found.join("\n")}\n[stopped at ${limit} matches]${suffix}`
    : `${prefix}${found.join("\n")}${suffix}`;
}

/** File names under the folder that match a glob. */
export function findFiles({ params, root }: { params: LocalFindParams; root: string }): string {
  const from = insideRoot({ target: params.path ?? ".", root });
  const matcher = globToRegExp(params.pattern);
  const limit = params.limit ?? DEFAULT_FIND_LIMIT;
  const rules = loadIgnoreRules(root);
  const found: string[] = [];
  for (const relative of walkFiles({ from, root, rules })) {
    if (found.length >= limit) break;
    if (matcher.test(relative)) {
      found.push(relative);
    } else {
      const base = path.basename(relative);
      if (matcher.test(base)) {
        found.push(relative);
      }
    }
  }
  if (found.length === 0) return `No file matches ${params.pattern}.`;
  return found.length >= limit
    ? `${found.join("\n")}\n[stopped at ${limit} files]`
    : found.join("\n");
}
