/**
 * Reuse cached nlpgo binary by comparing source digest (not mtime, which
 * drifts in CI).
 */
import { createHash, randomUUID } from "node:crypto";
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
function collectBuildInputs(dir: string, root: string, isEmbedded = false): string[] {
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
      } else if (isEmbedded || isBuildInput(entry.name)) {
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
  embedDirs = [],
  root,
}: {
  watchDirs: string[];
  /**
   * Individual files outside any watched tree — module/workspace files at
   * the repo root. Just as much a build input: a dependency bump, `replace`
   * retarget or `go.work` edit changes what compiles with no .go file touched.
   */
  watchFiles?: string[];
  /** Trees a `//go:embed` compiles in, where every file is a build input. */
  embedDirs?: string[];
  root: string;
}): string {
  const files = [
    ...new Set([
      ...watchDirs
        .filter((dir) => fs.existsSync(dir))
        .flatMap((dir) => collectBuildInputs(dir, root)),
      ...embedDirs
        .filter((dir) => fs.existsSync(dir))
        .flatMap((dir) => collectBuildInputs(dir, root, true)),
      ...watchFiles.filter((file) => fs.existsSync(file)).map((file) => path.relative(root, file)),
    ]),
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

/** Thrown when another process held the build lock past the timeout. */
export class BuildLockTimeoutError extends Error {
  readonly code = "build_lock_timeout";
}

/** How long a lock or reap marker with no live owner on record may sit before it is abandoned. */
const UNOWNED_LOCK_GRACE_MS = 10_000;

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function isOlderThan(target: string, graceMs: number): boolean {
  try {
    return nowInstant().epochMilliseconds - fs.statSync(target).mtimeMs >= graceMs;
  } catch {
    return false;
  }
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** The lock's owner record, "" when it is missing, or null when it exists but cannot be read. */
function readOwner(lockPath: string): string | null {
  try {
    return fs.readFileSync(path.join(lockPath, "pid"), "utf8").trim();
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "" : null;
  }
}

/**
 * Whether the lock is abandoned: its owner pid is dead, or the record is
 * missing or malformed and the lock is older than the grace. A record that
 * exists but cannot be read is inconclusive and never reclaimed.
 */
function lockIsStale(lockPath: string, graceMs: number): boolean {
  const owner = readOwner(lockPath);
  if (owner === null) return false;
  const pid = Number(owner.split(":")[0]);
  if (!Number.isInteger(pid) || pid <= 0) return isOlderThan(lockPath, graceMs);
  return !processIsAlive(pid);
}

/**
 * Clears an abandoned lock under a reap marker, so two waiters never both
 * reclaim it and the second remove a lock the first has just taken. Staleness
 * is checked again once the marker is held. True when the lock was cleared.
 */
function reapIfStale(lockPath: string, graceMs: number): boolean {
  const reapPath = `${lockPath}.reap`;
  try {
    fs.mkdirSync(reapPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    if (isOlderThan(reapPath, graceMs)) fs.rmSync(reapPath, { recursive: true, force: true });
    return false;
  }
  try {
    if (!lockIsStale(lockPath, graceMs)) return false;
    fs.rmSync(lockPath, { recursive: true, force: true });
    return true;
  } finally {
    fs.rmSync(reapPath, { recursive: true, force: true });
  }
}

/** Takes the lock under `token`; false when another process holds it. */
function takeLock(lockPath: string, token: string): boolean {
  try {
    fs.mkdirSync(lockPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
  try {
    fs.writeFileSync(path.join(lockPath, "pid"), token);
  } catch (error) {
    fs.rmSync(lockPath, { recursive: true, force: true });
    throw error;
  }
  return true;
}

/** Removes the lock only while it still carries this process's token. */
function releaseLock(lockPath: string, token: string): void {
  if (readOwner(lockPath) === token) fs.rmSync(lockPath, { recursive: true, force: true });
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
  graceMs = UNOWNED_LOCK_GRACE_MS,
}: {
  lockPath: string;
  isBuilt: () => boolean;
  build: () => void;
  timeoutMs: number;
  pollMs?: number;
  graceMs?: number;
}): void {
  const token = `${process.pid}:${randomUUID()}`;
  const deadline = nowInstant().epochMilliseconds + timeoutMs;
  while (!isBuilt()) {
    let owned = false;
    try {
      owned = takeLock(lockPath, token);
      if (owned) {
        if (!isBuilt()) build();
        return;
      }
    } finally {
      if (owned) releaseLock(lockPath, token);
    }
    if (reapIfStale(lockPath, graceMs)) continue;
    if (nowInstant().epochMilliseconds > deadline) {
      throw new BuildLockTimeoutError(
        `gave up after ${timeoutMs}ms waiting for the build lock at ${lockPath}`,
      );
    }
    sleepSync(pollMs);
  }
}
