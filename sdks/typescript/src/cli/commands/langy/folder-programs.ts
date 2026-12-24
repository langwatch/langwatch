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

function isInFolder({ entry, root }: { entry: string; root: string }): boolean {
  const folder = realpathOf(root);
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
 * and a bracket list stands for anything, which can only find more matches.
 */
function segmentMatcher(segment: string): RegExp {
  const body = segment
    .replace(/\[.*\]/, "*")
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`^${segment.startsWith(".") ? "" : "(?!\\.)"}${body}$`, "s");
}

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

/** Follows a wildcard through the folder, segment by segment, as the shell expands it. */
function followWildcard({ pattern, root }: { pattern: string; root: string }): FollowedWildcard {
  const segments = pattern.split("/").filter((segment) => segment !== "" && segment !== ".");
  let found = [path.isAbsolute(pattern) ? path.parse(pattern).root : root];
  if (segments.includes("..")) return { leaves: true, found };
  for (const segment of segments) {
    const isWildcard = /[*?[]/.test(segment);
    const matcher = segmentMatcher(segment);
    found = found.flatMap((directory) =>
      isWildcard
        ? namesFor({ directory, segment })
            .filter((name) => name === segment || matcher.test(name))
            .map((name) => path.join(directory, name))
        : [path.join(directory, segment)],
    );
    if (found.length > MAX_MATCHES) return { leaves: true, found };
    if (isWildcard && found.some((entry) => !isInFolder({ entry, root }))) {
      return { leaves: true, found };
    }
  }
  found = found.filter((entry) => fs.existsSync(entry));
  return { leaves: found.some((entry) => !isInFolder({ entry, root })), found };
}

/** The folder as it is on disk now. */
export const folderAnswers = (root: string): FolderAnswers => ({
  providesProgram: (name) =>
    pathEntries(process.env.PATH)
      .filter((entry) => isInFolder({ entry, root }))
      .some((entry) => fs.existsSync(path.resolve(root, entry, name))),
  wildcardLeaves: (pattern) => followWildcard({ pattern, root }).leaves,
  wildcardMatches: (pattern) =>
    followWildcard({ pattern, root }).found.map((entry) => path.relative(root, entry)),
});
