/**
 * The name Claude Code holds for a session, from
 * `<config dir>/sessions/<pid>.json`: no hook fires on `/rename`, so
 * reading it from the Stop hook lets a rename reach the platform in one turn.
 */

/**
 * Best-effort: an unreadable, malformed or unmatched file reads as "no
 * name", never an error. Several files claiming one session id: newest wins.
 * Spec: specs/ai-governance/cli-wrappers/session-context-hook.feature
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** More files than any real registry holds; a bound, not a quota. */
const MAX_REGISTRY_FILES = 256;

/** A registry entry is a few hundred bytes; past this it is not one. */
const MAX_REGISTRY_FILE_BYTES = 16 * 1024;

/**
 * Where claude keeps the registry. Honours `CLAUDE_CONFIG_DIR` the same way
 * claude itself does, so a relocated config home is still found.
 */
export function defaultClaudeSessionRegistryDir(env: NodeJS.ProcessEnv = process.env): string {
  const configDir = env.CLAUDE_CONFIG_DIR?.trim();
  if (configDir) return join(configDir, "sessions");
  return join(homedir(), ".claude", "sessions");
}

/**
 * The name source Claude Code gives the placeholder it makes up for an
 * unnamed session: the folder's name and a random suffix (`langwatch-81`).
 * Claude Code itself never shows it as a name, so neither does the hook.
 */
const DERIVED_NAME_SOURCE = "derived";

/**
 * The current name of one session, or null when the registry does not know
 * it or only holds the made-up placeholder. Never throws.
 */
export function readClaudeSessionName({
  sessionId,
  registryDir,
}: {
  sessionId: string;
  registryDir: string;
}): string | null {
  return readClaudeSessionNameEntry({ sessionId, registryDir })?.name ?? null;
}

/**
 * The name source Claude Code gives the title it generates for a session on
 * its own (`Kanban Code`). A name a launcher such as rush gave the session
 * outranks it; a name the person typed (`--name`, `/rename`) does not.
 */
export const GENERATED_NAME_SOURCE = "auto";

/**
 * The current name of one session and where claude says it came from, or
 * null when the registry does not know it or only holds the placeholder.
 */
export function readClaudeSessionNameEntry({
  sessionId,
  registryDir,
}: {
  sessionId: string;
  registryDir: string;
}): { name: string; nameSource: string | null } | null {
  let entry: { name: string; nameSource: string | null } | null = null;
  let newest = -1;
  for (const record of sessionRecords({ sessionId, registryDir })) {
    if (typeof record.name !== "string") continue;
    if (record.nameSource === DERIVED_NAME_SOURCE) continue;
    const updatedAt = updatedAtOf(record);
    if (updatedAt < newest) continue;
    newest = updatedAt;
    entry = {
      name: record.name,
      nameSource: typeof record.nameSource === "string" ? record.nameSource : null,
    };
  }
  return entry;
}

/**
 * The placeholder claude made up for the session, or null when the session
 * has a real name or the registry does not know it. The hook sends it so the
 * platform can drop it from a row an older hook already named with it.
 */
export function readClaudePlaceholderName({
  sessionId,
  registryDir,
}: {
  sessionId: string;
  registryDir: string;
}): string | null {
  if (readClaudeSessionName({ sessionId, registryDir }) !== null) return null;
  let name: string | null = null;
  let newest = -1;
  for (const record of sessionRecords({ sessionId, registryDir })) {
    if (typeof record.name !== "string" || record.nameSource !== DERIVED_NAME_SOURCE) continue;
    const updatedAt = updatedAtOf(record);
    if (updatedAt < newest) continue;
    newest = updatedAt;
    name = record.name;
  }
  return name;
}

/**
 * The process id of the claude running the session, from the most recently
 * updated registry entry, or null when the registry does not know it. Never
 * throws.
 */
export function readClaudeSessionPid({
  sessionId,
  registryDir,
}: {
  sessionId: string;
  registryDir: string;
}): number | null {
  let pid: number | null = null;
  let newest = -1;
  for (const record of sessionRecords({ sessionId, registryDir })) {
    if (typeof record.pid !== "number" || !Number.isInteger(record.pid) || record.pid <= 1) {
      continue;
    }
    const updatedAt = updatedAtOf(record);
    if (updatedAt < newest) continue;
    newest = updatedAt;
    pid = record.pid;
  }
  return pid;
}

/** Every registry record that claims the session. */
function sessionRecords({
  sessionId,
  registryDir,
}: {
  sessionId: string;
  registryDir: string;
}): Record<string, unknown>[] {
  let entries: string[];
  try {
    entries = readdirSync(registryDir);
  } catch {
    return [];
  }
  const records: Record<string, unknown>[] = [];
  for (const entry of entries.slice(0, MAX_REGISTRY_FILES)) {
    if (!entry.endsWith(".json")) continue;
    for (const record of findRegistryRecord(join(registryDir, entry))) {
      if (record.sessionId === sessionId) records.push(record);
    }
  }
  return records;
}

/** A record's last update, in claude's milliseconds; a record without one sorts first. */
function updatedAtOf(record: Record<string, unknown>): number {
  return typeof record.updatedAt === "number" ? record.updatedAt : 0;
}

/** The record one registry file holds, or none when it is oversized, torn or not an object. */
function findRegistryRecord(file: string): Record<string, unknown>[] {
  try {
    if (statSync(file).size > MAX_REGISTRY_FILE_BYTES) return [];
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (typeof parsed !== "object" || parsed === null) return [];
    return [parsed as Record<string, unknown>];
  } catch {
    // A file claude was mid-write on, or one that is not a registry
    // entry at all. Either way it names nothing.
    return [];
  }
}
