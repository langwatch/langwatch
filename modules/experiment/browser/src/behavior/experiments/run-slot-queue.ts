/**
 * A few slots handed out in the order rows ask: the list asks for every visible row's runs, and
 * only `limit` of those calls are in flight at once. A row gives its slot back when its call ends.
 */
export type RunSlotQueue = {
  request: (args: { id: string; urgent?: boolean }) => void;
  release: (id: string) => void;
  granted: (id: string) => boolean;
  queued: (id: string) => boolean;
  subscribe: (listener: () => void) => () => void;
};

type SlotState = { active: Set<string>; waiting: string[]; limit: number };

function promote({ state }: { state: SlotState }) {
  while (state.active.size < state.limit && state.waiting.length > 0) {
    state.active.add(state.waiting.shift()!);
  }
}

function enqueue({ state, id, urgent }: { state: SlotState; id: string; urgent: boolean }) {
  if (state.active.has(id)) return false;
  const queued = state.waiting.indexOf(id);
  // An opened row moves to the head of the line; it never goes past the limit.
  if (queued >= 0 && !(urgent && queued > 0)) return false;
  if (queued >= 0) state.waiting.splice(queued, 1);
  if (urgent) state.waiting.unshift(id);
  else state.waiting.push(id);
  promote({ state });
  return true;
}

function dequeue({ state, id }: { state: SlotState; id: string }) {
  const queued = state.waiting.indexOf(id);
  if (queued >= 0) state.waiting.splice(queued, 1);
  const wasActive = state.active.delete(id);
  if (!wasActive && queued < 0) return false;
  promote({ state });
  return true;
}

export function createRunSlotQueue(limit: number): RunSlotQueue {
  const state: SlotState = { active: new Set(), waiting: [], limit };
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  return {
    request: ({ id, urgent = false }) => {
      if (enqueue({ state, id, urgent })) notify();
    },
    release: (id) => {
      if (dequeue({ state, id })) notify();
    },
    granted: (id) => state.active.has(id),
    queued: (id) => state.waiting.includes(id),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** How many rows' runs the list asks for at the same time. */
export const RUNS_IN_FLIGHT = 4;
