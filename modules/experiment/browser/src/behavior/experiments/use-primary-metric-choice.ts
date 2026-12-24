import { useSyncExternalStore } from "react";

const STORAGE_KEY = "experiments-list-primary-metric";

type Picks = Record<string, string>;

const NO_PICKS: Picks = Object.freeze({});

/** Keeps only string values of a plain object; anything else (null, array, number) is no picks. */
function parsePicks(raw: string | null): Picks {
  if (!raw) return NO_PICKS;
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null || Array.isArray(value)) return NO_PICKS;
    return Object.fromEntries(
      Object.entries(value).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
  } catch {
    return NO_PICKS;
  }
}

const readRaw = (): string | null => {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
};

/** Changes not saved yet (quota, private mode), by key; undefined is a removed pick. */
const pending = new Map<string, string | undefined>();
let pendingVersion = 0;
let cache: { raw: string | null; version: number; picks: Picks } = {
  raw: null,
  version: 0,
  picks: NO_PICKS,
};
const listeners = new Set<() => void>();

/** What the storage holds now, with the changes it could not take laid over it. */
function withPending(stored: Picks): Picks {
  if (pending.size === 0) return stored;
  const merged = { ...stored };
  for (const [key, choice] of pending) {
    if (choice === undefined) delete merged[key];
    else merged[key] = choice;
  }
  return merged;
}

function snapshot(): Picks {
  const raw = readRaw();
  if (raw !== cache.raw || pendingVersion !== cache.version) {
    cache = { raw, version: pendingVersion, picks: withPending(parsePicks(raw)) };
  }
  return cache.picks;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

/**
 * Reads the stored blob at write time, so quick picks in different rows or tabs keep each other's.
 * A change the storage refuses is kept and laid over the blob again at the next write.
 */
function write({ key, choice }: { key: string; choice: string | undefined }) {
  pending.set(key, choice);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(withPending(parsePicks(readRaw()))));
    pending.clear();
  } catch {
    // kept in `pending`: the pick still holds for this session
  }
  pendingVersion += 1;
  for (const listener of listeners) listener();
}

/**
 * The evaluator a person picked to lead each experiment's row, kept in this browser only
 * (nothing on the server stores it), keyed by project and experiment. Whatever the storage holds
 * is validated; when it cannot be written the pick still holds for the session.
 */
export function usePrimaryMetricChoice({
  projectId,
  experimentId,
}: {
  projectId: string;
  experimentId: string;
}) {
  const picks = useSyncExternalStore(subscribe, snapshot, () => NO_PICKS);
  const key = `${projectId}/${experimentId}`;
  const chosenKey = picks[key];

  const choose = (metricKey: string | undefined) => {
    write({ key, choice: metricKey });
  };

  return { chosenKey, choose };
}
