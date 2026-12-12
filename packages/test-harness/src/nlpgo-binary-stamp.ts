/**
 * Reuse cached nlpgo binary by comparing source digest (not mtime, which
 * drifts in CI).
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { nowInstant } from "@langwatch/time";

/** Files whose bytes the Go build reads. Anything else cannot change output. */
function isBuildInput(name: string): boolean {
  return (
    name.endsWith(".go") ||
    name === "go.mod" ||
    name === "go.sum" ||
    name === "go.work" ||
    name === "go.work.sum"
  );
}

/**
 * Every build-input file under `dir`, as paths relative to `root` — a
 * property of the tree, not of where it's checked out, so a worktree, a
 * runner and a developer's clone reach the same digest for the same sources.
 */
function collectBuildInputs(dir: string, root: string): string[] {
  const found: string[] = [];
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name.startsWith(".")) {
          continue;
        }
        stack.push(full);
      } else if (isBuildInput(entry.name)) {
        found.push(path.relative(root, full));
      }
    }
  }
  return found;
}

/**
 * A digest of every Go build input under `watchDirs`. Both path and content
 * go into the hash, so adding, removing or renaming a file moves it even
 * when the surviving bytes match. Sorted first, since iteration order varies.
 */
export function digestGoSources({
  watchDirs,
  watchFiles = [],
  root,
}: {
  watchDirs: string[];
  /**
   * Individual files outside any watched tree — module/workspace files at
   * the repo root. Just as much a build input: a dependency bump, `replace`
   * retarget or `go.work` edit changes what compiles with no .go file touched.
   */
  watchFiles?: string[];
  root: string;
}): string {
  const files = [
    ...watchDirs
      .filter((dir) => fs.existsSync(dir))
      .flatMap((dir) => collectBuildInputs(dir, root)),
    ...watchFiles.filter((file) => fs.existsSync(file)).map((file) => path.relative(root, file)),
  ].toSorted();

  const digest = createHash("sha256");
  for (const relative of files) {
    digest.update(relative);
    digest.update("\0");
    try {
      digest.update(fs.readFileSync(path.join(root, relative)));
    } catch {
      // A file that vanished between listing and reading is a changed tree.
      // Fold the fact in rather than throwing: the caller's fallback is a
      // rebuild, which is exactly the right answer for a tree in motion.
      digest.update("<unreadable>");
    }
    digest.update("\0");
  }
  return digest.digest("hex");
}

/** The digest recorded beside a binary, or null when there is no usable stamp. */
export function readStamp(stampPath: string): string | null {
  try {
    const recorded = fs.readFileSync(stampPath, "utf8").trim();
    return recorded.length > 0 ? recorded : null;
  } catch {
    return null;
  }
}

/** Record the digest a freshly built binary was compiled from. */
export function writeStamp(stampPath: string, digest: string): void {
  fs.writeFileSync(stampPath, `${digest}\n`);
}

/**
 * Whether the cached binary can be used as-is. Both halves must be present
 * and agree — a stamp with no binary is a half-restored cache, a binary
 * with no stamp predates this mechanism; neither proves a source match.
 */
export function cachedBinaryIsUsable({
  binaryPath,
  stampPath,
  currentDigest,
}: {
  binaryPath: string;
  stampPath: string;
  currentDigest: string;
}): boolean {
  if (!fs.existsSync(binaryPath)) return false;
  return readStamp(stampPath) === currentDigest;
}

/** How long a lock without an owner pid may sit before it counts as abandoned. */
const UNOWNED_LOCK_GRACE_MS = 10_000;

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Whether the process that took the lock at `lockPath` is still running. */
function lockOwnerIsAlive(lockPath: string): boolean {
  let pid: number;
  try {
    pid = Number(fs.readFileSync(path.join(lockPath, "pid"), "utf8"));
  } catch {
    // Taken but its pid not yet written, or never written by an owner that died.
    try {
      return nowInstant().epochMilliseconds - fs.statSync(lockPath).mtimeMs < UNOWNED_LOCK_GRACE_MS;
    } catch {
      return false;
    }
  }
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Takes the lock, or reports it held by a live process; a dead owner's lock is cleared. */
function tryTakeLock(lockPath: string): "taken" | "held" | "cleared" {
  try {
    fs.mkdirSync(lockPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    if (lockOwnerIsAlive(lockPath)) return "held";
    fs.rmSync(lockPath, { recursive: true, force: true });
    return "cleared";
  }
  fs.writeFileSync(path.join(lockPath, "pid"), String(process.pid));
  return "taken";
}

/**
 * Runs `build` unless `isBuilt` holds, one process at a time: vitest workers
 * start test files together, and each compiling the binary cost a cold Go
 * build apiece. A waiter re-checks `isBuilt` and reuses the winner's output.
 */
export function buildOnce({
  lockPath,
  isBuilt,
  build,
  timeoutMs,
  pollMs = 500,
}: {
  lockPath: string;
  isBuilt: () => boolean;
  build: () => void;
  timeoutMs: number;
  pollMs?: number;
}): void {
  const deadline = nowInstant().epochMilliseconds + timeoutMs;
  while (!isBuilt()) {
    const lock = tryTakeLock(lockPath);
    if (lock === "taken") {
      try {
        if (!isBuilt()) build();
      } finally {
        fs.rmSync(lockPath, { recursive: true, force: true });
      }
      return;
    }
    if (lock === "held") {
      if (nowInstant().epochMilliseconds > deadline) {
        throw new Error(`gave up after ${timeoutMs}ms waiting for the build lock at ${lockPath}`);
      }
      sleepSync(pollMs);
    }
  }
}
