/**
 * Creating and opening a file in the shared folder without following a link
 * nobody judged: the file tools and the command log share these steps.
 */

import * as fs from "node:fs";
import * as path from "node:path";

/** Never follow a link at the last step, where the system has the flag. */
export const NO_FOLLOW = fs.constants.O_NOFOLLOW ?? 0;

/** A step on the way to a file that is not a plain folder, or a file that is not plain. */
export class NotAPlainStep extends Error {
  constructor(
    readonly step: string,
    /** A link nobody judged, or an entry of the wrong kind, such as a file where a folder goes. */
    readonly kind: "link" | "wrong kind" = "link",
  ) {
    super(`${step} is not a plain folder or file`);
  }
}

/** True when a relative path climbs out of its folder: a `..` step, not a name like `..notes`. */
export const leavesFolder = (relative: string): boolean =>
  path.isAbsolute(relative) || relative.split(path.sep)[0] === "..";

const statOf = (target: string): fs.Stats | null => {
  try {
    return fs.lstatSync(target);
  } catch {
    return null;
  }
};

/**
 * Makes the missing folders between the folder's real path and `folder`, one
 * step at a time; a step that is a link or a file stops it with NotAPlainStep.
 */
export function makeFolders({ folder, rootReal }: { folder: string; rootReal: string }): void {
  const relative = path.relative(rootReal, folder);
  if (leavesFolder(relative)) throw new NotAPlainStep(folder);
  let current = rootReal;
  for (const step of relative.split(path.sep).filter((each) => each !== "")) {
    current = path.join(current, step);
    if (statOf(current) === null) {
      try {
        fs.mkdirSync(current);
      } catch (error) {
        // Another program may have made it first; anything else is the real reason.
        if (statOf(current) === null) throw error;
      }
    }
    const stat = statOf(current);
    if (stat?.isSymbolicLink() === true) throw new NotAPlainStep(current);
    if (stat?.isDirectory() !== true) throw new NotAPlainStep(current, "wrong kind");
  }
}

/** True when every folder on the way to `place` is a plain folder and `place` is not a link. */
export function stepsArePlain({ place, rootReal }: { place: string; rootReal: string }): boolean {
  const relative = path.relative(rootReal, place);
  if (leavesFolder(relative)) return false;
  const steps = relative.split(path.sep).filter((each) => each !== "");
  let current = rootReal;
  for (const [index, step] of steps.entries()) {
    current = path.join(current, step);
    const stat = statOf(current);
    if (index === steps.length - 1) return stat === null || stat.isFile();
    if (stat?.isDirectory() !== true) return false;
  }
  return true;
}

/** Opens `place` without following a link at its last step. */
export function openPlain({ place, flags }: { place: string; flags: number }): number {
  try {
    return fs.openSync(place, flags | NO_FOLLOW, 0o666);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ELOOP") throw new NotAPlainStep(place);
    throw error;
  }
}
