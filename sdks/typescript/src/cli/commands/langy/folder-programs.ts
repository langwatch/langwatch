/**
 * What the shared folder itself can stand in for: a program found on the PATH,
 * or a file a wildcard reaches through a link. Langy edits files there, so a
 * command that runs without a card uses neither. See ADR-129.
 */

import * as fs from "node:fs";
import * as path from "node:path";

/** What the policy asks about the folder on disk. Tests pass their own answers. */
export interface FolderAnswers {
  /** True when the PATH finds a program of this name in the folder. */
  providesProgram: (name: string) => boolean;
  /** True when the program a command of this name runs, through a link or not, is in the folder. */
  runsFromFolder: (name: string) => boolean;
  /** True when a wildcard matches a path that leaves the folder, or too many to tell. */
  wildcardLeaves: (pattern: string) => boolean;
  /** The paths in the folder a wildcard matches now, relative to it. */
  wildcardMatches: (pattern: string) => string[];
}

/** Where programs are found when every entry of the PATH is in the folder. */
const SYSTEM_PATH = ["/usr/bin", "/bin"].join(path.delimiter);

/** How many paths a wildcard is followed through before it asks instead. */
const MAX_MATCHES = 5_000;

const realpathOf = (target: string): string => {
  try {
    return fs.realpathSync(target);
  } catch {
    return path.resolve(target);
  }
};

function isInFolder({
  entry,
  root,
  folder = realpathOf(root),
}: {
  entry: string;
  root: string;
  /** The folder's real path, when the caller already has it. */
  folder?: string;
}): boolean {
  const resolved = realpathOf(path.resolve(root, entry));
  return resolved === folder || resolved.startsWith(`${folder}${path.sep}`);
}

const pathEntries = (value: string | undefined): string[] => (value ?? "").split(path.delimiter);

/** The PATH without the directories of the folder, `node_modules/.bin` included. */
export function pathOutsideFolder({
  value,
  root,
}: {
  value: string | undefined;
  root: string;
}): string {
  const kept = pathEntries(value).filter((entry) => !isInFolder({ entry, root }));
  // The value is never empty, so the shell always has a place to look.
  return kept.length === 0 ? SYSTEM_PATH : kept.join(path.delimiter);
}

/**
 * One wildcard segment as an expression: a leading dot matches only when written,
 * and a bracket list stands for anything, which can only find more matches. With
 * `bytes`, a `?` is one byte, as bash reads it in the C locale.
 */
function segmentMatcher({ segment, bytes }: { segment: string; bytes: boolean }): RegExp {
  const body = segment
    .replace(/\[.*\]/, "*")
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`^${segment.startsWith(".") ? "" : "(?!\\.)"}${body}$`, bytes ? "s" : "su");
}

const asBytes = (value: string): string => Buffer.from(value, "utf8").toString("latin1");

/** Whether a name matches a segment with a `?` read as one character or as one byte. */
function segmentMatches(segment: string): (name: string) => boolean {
  const characters = segmentMatcher({ segment, bytes: false });
  const bytes = segmentMatcher({ segment: asBytes(segment), bytes: true });
  return (name) => name === segment || characters.test(name) || bytes.test(asBytes(name));
}

/** More stars than this in one segment ask: the match takes longer with each star. */
const MAX_STARS = 3;

const entriesOf = (directory: string): string[] => {
  try {
    return fs.readdirSync(directory);
  } catch {
    return [];
  }
};

/**
 * The names a wildcard segment is tried against. A segment that starts with a
 * written dot also tries `.` and `..`, which readdir never lists and which older
 * shells match there (bash 3.2 reads `.?` as `..`).
 */
const namesFor = ({ directory, segment }: { directory: string; segment: string }): string[] =>
  segment.startsWith(".") ? [...entriesOf(directory), ".", ".."] : entriesOf(directory);

interface FollowedWildcard {
  leaves: boolean;
  found: string[];
}

/** One segment of a wildcard followed from each path found so far, or null when it must ask. */
function followSegment({
  found,
  segment,
  root,
  folder,
}: {
  found: string[];
  segment: string;
  root: string;
  folder: string;
}): string[] | null {
  const isWildcard = /[*?[]/.test(segment);
  if (!isWildcard) return found.map((directory) => path.join(directory, segment));
  const stars = segment.replace(/\[.*\]/, "*").split("*").length - 1;
  if (stars > MAX_STARS) return null;
  const matches = segmentMatches(segment);
  const next = found.flatMap((directory) =>
    namesFor({ directory, segment })
      .filter(matches)
      .map((name) => path.join(directory, name)),
  );
  // A name Node could not read as text is one it cannot open to check.
  const unclear = next.length > MAX_MATCHES || next.some((entry) => entry.includes("\uFFFD"));
  if (unclear || next.some((entry) => !isInFolder({ entry, root, folder }))) return null;
  return next;
}

/** Follows a wildcard through the folder, segment by segment, as the shell expands it. */
function followWildcard({ pattern, root }: { pattern: string; root: string }): FollowedWildcard {
  const segments = pattern.split("/").filter((segment) => segment !== "" && segment !== ".");
  let found = [path.isAbsolute(pattern) ? path.parse(pattern).root : root];
  if (segments.includes("..")) return { leaves: true, found };
  const folder = realpathOf(root);
  for (const segment of segments) {
    const next = followSegment({ found, segment, root, folder });
    if (next === null) return { leaves: true, found };
    found = next;
  }
  // A link that leads nowhere is still a name the shell expands.
  found = found.filter((entry) => isPresent(entry));
  return { leaves: found.some((entry) => !isInFolder({ entry, root, folder })), found };
}

const isPresent = (entry: string): boolean => {
  try {
    fs.lstatSync(entry);
    return true;
  } catch {
    return false;
  }
};

const isProgram = (file: string): boolean => {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
};

/** The program the PATH a command gets finds by this name, or undefined. */
const programOnPath = ({ name, root }: { name: string; root: string }): string | undefined =>
  pathEntries(pathOutsideFolder({ value: process.env.PATH, root }))
    .map((entry) => path.resolve(root, entry, name))
    .find(isProgram);

/** True when the program the PATH a command gets finds by this name is a file in the folder. */
function programFoundInFolder({ name, root }: { name: string; root: string }): boolean {
  const found = programOnPath({ name, root });
  return found !== undefined && isInFolder({ entry: found, root });
}

/**
 * The real path of the program a command of this name runs, with every link
 * read; null when there is none or it is in the folder, so the folder never
 * chooses what the CLI starts.
 */
export function programOutsideFolder({
  name,
  root,
}: {
  name: string;
  root: string;
}): string | null {
  const found = programOnPath({ name, root });
  if (found === undefined || isInFolder({ entry: found, root })) return null;
  return realpathOf(found);
}

/** The folder as it is on disk now; each wildcard is followed once for the answers. */
export function folderAnswers(root: string): FolderAnswers {
  const followed = new Map<string, FollowedWildcard>();
  const follow = (pattern: string): FollowedWildcard => {
    const known = followed.get(pattern);
    if (known !== undefined) return known;
    const result = followWildcard({ pattern, root });
    followed.set(pattern, result);
    return result;
  };
  return {
    providesProgram: (name) =>
      pathEntries(process.env.PATH)
        .filter((entry) => isInFolder({ entry, root }))
        .some((entry) => fs.existsSync(path.resolve(root, entry, name))),
    runsFromFolder: (name) => programFoundInFolder({ name, root }),
    wildcardLeaves: (pattern) => follow(pattern).leaves,
    wildcardMatches: (pattern) => follow(pattern).found.map((entry) => path.relative(root, entry)),
  };
}
