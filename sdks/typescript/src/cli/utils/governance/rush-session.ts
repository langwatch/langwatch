/**
 * The rush session an agent runs in. rush exports its short id as `RUSH_SESSION`;
 * `<rush home>/sessions/<id>/config.json` holds the session's name, the agent's own
 * session id, and `meta.spawnedBy`, the short id of the session that started it.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** What a rush session says about the agent session a hook runs for. */
export type RushSession = {
  /** The session's name in rush, or null when it has none. */
  name: string | null;
  /** The agent session id of the rush session that started this one. */
  spawnedBy: string | null;
};

/** rush's short session ids: hex, as rush prints them. */
const RUSH_ID = /^[0-9a-f]{4,64}$/i;

/** `RUSH_HOME` when set, else `~/.config/rush`. */
export function defaultRushHome(env: NodeJS.ProcessEnv): string {
  const configured = env.RUSH_HOME?.trim();
  if (configured) return configured;
  return join(homedir(), ".config", "rush");
}

type RushConfig = {
  sessionId: string | null;
  name: string | null;
  spawnedBy: string | null;
};

function readRushConfig({ home, rushId }: { home: string; rushId: string }): RushConfig | null {
  if (!RUSH_ID.test(rushId)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(join(home, "sessions", rushId, "config.json"), "utf8"));
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null) return null;
  const config = raw as Record<string, unknown>;
  const meta =
    typeof config.meta === "object" && config.meta !== null
      ? (config.meta as Record<string, unknown>)
      : {};
  const text = (value: unknown): string | null =>
    typeof value === "string" && value.trim() !== "" ? value.trim() : null;
  return {
    sessionId: text(config.sessionId),
    name: text(config.name),
    spawnedBy: text(meta.spawnedBy),
  };
}

/**
 * The rush session `env.RUSH_SESSION` names, only when it is this very agent
 * session: a claude a tool or the agent started from inside a rush session
 * inherits `RUSH_SESSION` but runs under its own session id, and gets nothing.
 */
export function readRushSession({
  sessionId,
  env,
  home = defaultRushHome(env),
}: {
  sessionId: string;
  env: NodeJS.ProcessEnv;
  home?: string;
}): RushSession | null {
  const rushId = env.RUSH_SESSION?.trim();
  if (!rushId) return null;
  const own = readRushConfig({ home, rushId });
  if (own?.sessionId !== sessionId) return null;
  const parent = own.spawnedBy ? readRushConfig({ home, rushId: own.spawnedBy }) : null;
  const spawnedBy = parent?.sessionId && parent.sessionId !== sessionId ? parent.sessionId : null;
  return { name: own.name, spawnedBy };
}
