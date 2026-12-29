/**
 * Reads over several servers while a group of organizations moves between them.
 * Spec: specs/private-dataplane/clickhouse-placement-moves.feature
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OrganizationMoves, type OrganizationMoveState } from "../organizationMoves.ts";
import { readBetweenMoves } from "../readBetweenMoves.ts";

const PLACEMENT = "placement_free1";
const MOVE_DATABASE = "langwatch_move_free1_1";

const state = (changes: Partial<OrganizationMoveState>): OrganizationMoveState => ({
  organizationId: PLACEMENT,
  members: ["org_1"],
  number: 1,
  phase: "open",
  writeDatabase: null,
  writeRole: null,
  recordedLabel: null,
  ...changes,
});

function processOf({ placements }: { placements: readonly string[] }) {
  const moves = OrganizationMoves.create({
    staged: [],
    placements,
    routes: new Map(),
    whileHeld: "wait",
  });
  return { moves, client: { moveMark: () => moves.mark() } };
}

describe("given a process with a route to a placement", () => {
  let moves: OrganizationMoves;
  let client: { moveMark: () => string | null };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    ({ moves, client } = processOf({ placements: [PLACEMENT] }));
    moves.follow({ states: [state({})] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** @scenario "A read over every server runs again when a group switched during it" */
  it("reads again after a switch, and answers the second read", async () => {
    let times = 0;
    const read = async () => {
      times += 1;
      if (times === 1) moves.follow({ states: [state({ number: 4 })] });
      return times;
    };

    expect(await readBetweenMoves({ client, read })).toEqual({ answer: 2 });
  });

  /** @scenario "A read over every server waits while a move is prepared" */
  it.each([
    ["prepared", state({ number: 2, writeDatabase: MOVE_DATABASE })],
    ["held", state({ number: 2, phase: "held", writeDatabase: MOVE_DATABASE })],
    ["switched back, with a role still to name", state({ number: 2, writeRole: "role_return" })],
  ])("waits while the group is %s", async (_name, moving) => {
    moves.follow({ states: [moving] });
    const read = vi.fn(async () => "rows");
    const reading = readBetweenMoves({ client, read });
    await vi.advanceTimersByTimeAsync(30_000);
    const readsWhileMoving = read.mock.calls.length;
    moves.follow({ states: [state({ number: 3 })] });
    await vi.advanceTimersByTimeAsync(1_000);

    expect(readsWhileMoving).toBe(0);
    expect(await reading).toEqual({ answer: "rows" });
  });

  /** @scenario "A read over every server waits while a move is prepared" */
  it("gives up after 5 minutes", async () => {
    moves.follow({ states: [state({ number: 2, writeDatabase: MOVE_DATABASE })] });
    const reading = readBetweenMoves({ client, read: async () => "rows" });
    await vi.advanceTimersByTimeAsync(5 * 60_000);

    expect(await reading).toBeUndefined();
  });
});

describe("given a process with no route that moves", () => {
  /** @scenario "A read over every server waits while a move is prepared" */
  it("reads at once, whether or not its client names a mark", async () => {
    const { client } = processOf({ placements: [] });
    const read = async () => "rows";

    expect(await readBetweenMoves({ client, read })).toEqual({ answer: "rows" });
    expect(await readBetweenMoves({ client: {}, read })).toEqual({ answer: "rows" });
  });
});
