/**
 * What a process does with writes while a group of organizations moves to a placement or back.
 * Spec: specs/private-dataplane/clickhouse-placement-moves.feature
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { moveNameOf } from "../organizationMoveFence.ts";
import {
  MOVE_RECORD_TRUSTED_MS,
  OrganizationMoves,
  type OrganizationMoveState,
} from "../organizationMoves.ts";
import type { InsertRequest } from "../query.ts";

const PLACEMENT = "placement_free1";
const ANOTHER = "placement_free2";
const DATABASE = moveNameOf({ label: "free1", number: 1 });
const ROLE = `${DATABASE}_role`;
const RETURN = `${ROLE}_return`;

/** `org_1` is the member of the group; the servers are those Postgres would record. */
const servers = new Map([
  ["org_1", PLACEMENT],
  ["org_neighbour", PLACEMENT],
  ["org_elsewhere", ANOTHER],
  ["org_shared", "shared"],
]);

function movesOf({ placements = [PLACEMENT] }: { placements?: readonly string[] } = {}) {
  const forgetRecorded = vi.fn();
  const moves = OrganizationMoves.create({
    staged: [],
    placements,
    forgetRecorded,
    routes: new Map([
      [PLACEMENT, "https://u:p@managed:8443/free1"],
      [ANOTHER, "https://u:p@managed:8443/free2"],
      ["org_private", "https://u:p@own:8443/own"],
    ]),
    whileHeld: "wait",
  });
  return { moves, forgetRecorded };
}

function state(changes: Partial<OrganizationMoveState> = {}): OrganizationMoveState {
  return {
    organizationId: PLACEMENT,
    members: ["org_1"],
    number: 1,
    phase: "open",
    writeDatabase: null,
    writeRole: null,
    returnRole: null,
    recordedLabel: null,
    ...changes,
  };
}

const out = state({ writeDatabase: DATABASE });
const back = state({ writeRole: ROLE, returnRole: RETURN });

const insertOf = (organizationId: string): InsertRequest => ({
  tenantId: `project_${organizationId}`,
  organizationId,
  table: "stored_spans",
  rows: [{ TenantId: `project_${organizationId}` }],
});

describe("given a process with a route to a placement", () => {
  let moves: OrganizationMoves;
  let forgetRecorded: ReturnType<typeof vi.fn>;
  let sent: InsertRequest[];

  const insert = (organizationId: string, run?: () => Promise<void>) =>
    moves.write({
      request: insertOf(organizationId),
      organizationOf: async (tenantId) => tenantId,
      targetOf: async (id) => servers.get(id) ?? "shared",
      run: async (request: InsertRequest) => {
        sent.push(request);
        await run?.();
      },
    });
  const waysSent = () =>
    sent.map(({ organizationId, writeDatabase, writeRole }) => [
      organizationId,
      writeDatabase ?? writeRole ?? "direct",
    ]);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
    ({ moves, forgetRecorded } = movesOf());
    sent = [];
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** @scenario "Only the writes of a group's members go through its move" */
  it("sends a member's insert through the move and every other one as it is", async () => {
    moves.follow({ states: [out] });

    for (const id of ["org_1", "org_shared", "org_neighbour", "org_private"]) await insert(id);

    expect(waysSent()).toEqual([
      ["org_1", DATABASE],
      ["org_shared", "direct"],
      ["org_neighbour", "direct"],
      ["org_private", "direct"],
    ]);
    expect(sent.map(({ settings }) => settings)).toEqual([
      { wait_for_async_insert: 1 },
      undefined,
      undefined,
      undefined,
    ]);
  });

  /** @scenario "A process that cannot read the record refuses reads that a move can have changed" */
  it("refuses a read once the record is older than 5 minutes, and takes it when it is read", async () => {
    const read = (organizationId: string) =>
      moves
        .assertReadable({
          request: { tenantId: `project_${organizationId}`, organizationId },
          organizationOf: async (tenantId) => tenantId,
        })
        .then(
          () => "read",
          (error: Error) => error.name,
        );
    const reads = () => Promise.all(["org_1", "org_shared", "org_private"].map(read));
    moves.follow({ states: [state({ number: 1 })] });
    vi.advanceTimersByTime(5 * 60_000);
    const trusted = await reads();
    vi.advanceTimersByTime(1);
    const late = await reads();
    moves.follow({ states: [state({ number: 2 })] });

    expect(trusted).toEqual(["read", "read", "read"]);
    expect(late).toEqual(["OrganizationMoveUnknownError", "OrganizationMoveUnknownError", "read"]);
    expect(await reads()).toEqual(["read", "read", "read"]);
  });

  /** @scenario "A process that cannot read the record refuses reads that a move can have changed" */
  it("keeps a read that comes before the first look at the record until that ends", async () => {
    const waiting = moves.assertReadable({
      request: { tenantId: "project_1", organizationId: "org_1" },
      organizationOf: async (tenantId) => tenantId,
    });
    await vi.advanceTimersByTimeAsync(1_000);
    moves.follow({ states: [state({ number: 1 })] });

    await expect(waiting).resolves.toBeUndefined();
  });

  /** @scenario "Only the writes of a group's members wait for the hold" */
  it("keeps a member's insert until the group switched, and no other one", async () => {
    moves.follow({ states: [state({ ...out, number: 2, phase: "held" })] });
    const written = insert("org_1");
    await insert("org_shared");
    const whileHeld = waysSent();
    moves.follow({ states: [state({ number: 3 })] });
    await written;

    expect(whileHeld).toEqual([["org_shared", "direct"]]);
    expect(waysSent()).toEqual([
      ["org_shared", "direct"],
      ["org_1", "direct"],
    ]);
  });

  /** @scenario "A process says how many writes of the members began before the move" */
  it("reports the earlier writes of the members alone", async () => {
    moves.follow({ states: [state({ number: 1, members: ["org_of_an_earlier_group"] })] });
    const end: (() => void)[] = [];
    const running = ["org_1", "org_shared"].map((id) =>
      insert(id, () => new Promise((resolve) => end.push(resolve))),
    );
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    const before = moves.reports();
    moves.follow({ states: [state({ ...out, number: 2 })] });
    const prepared = moves.reports();
    for (const each of end) each();
    await Promise.all(running);

    expect(before).toEqual([{ organizationId: PLACEMENT, number: 1, earlierWrites: 0 }]);
    expect(prepared).toEqual([{ organizationId: PLACEMENT, number: 2, earlierWrites: 1 }]);
    expect(moves.reports()).toEqual([{ organizationId: PLACEMENT, number: 2, earlierWrites: 0 }]);
  });

  /** @scenario "The others on a placement keep writing while a group leaves it" */
  it("names the role that stays for the others, prepared, held and once switched", async () => {
    moves.follow({ states: [back] });
    for (const id of ["org_1", "org_neighbour", "org_shared"]) await insert(id);
    moves.follow({ states: [state({ ...back, number: 2, phase: "held" })] });
    const written = insert("org_1");
    await insert("org_neighbour");
    const untilTheSwitch = waysSent();
    servers.set("org_1", "shared");
    moves.follow({ states: [state({ number: 3, writeRole: RETURN })] });
    await written;
    await insert("org_neighbour");
    servers.set("org_1", PLACEMENT);

    expect(untilTheSwitch).toEqual([
      ["org_1", ROLE],
      ["org_neighbour", RETURN],
      ["org_shared", "direct"],
      ["org_neighbour", RETURN],
    ]);
    expect(waysSent().slice(4)).toEqual([
      ["org_1", "direct"],
      ["org_neighbour", RETURN],
    ]);
  });

  /** @scenario "The others on a placement keep writing while a group leaves it" */
  it("sends a refused insert of another organization again once its role is known", async () => {
    moves.follow({ states: [state({ number: 1 })] });
    let isPrepared = false;
    const denied = Object.assign(new Error("Not enough privileges"), { code: "497" });
    const written = insert("org_neighbour", async () => {
      if (!isPrepared) throw denied;
    });
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    isPrepared = true;
    moves.follow({ states: [state({ ...back, number: 2 })] });
    await written;

    expect(waysSent()).toEqual([
      ["org_neighbour", "direct"],
      ["org_neighbour", RETURN],
    ]);
  });

  /** @scenario "A write that a placement refuses waits for the record of that placement" */
  it("sends a refused insert again once a group leaves the second placement", async () => {
    ({ moves } = movesOf({ placements: [PLACEMENT, ANOTHER] }));
    const rest = state({ number: 1 });
    const ofAnother = { ...rest, organizationId: ANOTHER, members: ["org_leaves"] };
    moves.follow({ states: [rest, ofAnother] });
    const prepared = { ...ofAnother, number: 2, writeRole: ROLE, returnRole: RETURN };
    let isPrepared = false;
    const denied = Object.assign(new Error("Not enough privileges"), { code: "497" });
    const written = insert("org_elsewhere", async () => {
      if (!isPrepared) throw denied;
    });
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    isPrepared = true;
    moves.follow({ states: [rest, prepared] });
    await written;

    expect(waysSent()).toEqual([
      ["org_elsewhere", "direct"],
      ["org_elsewhere", RETURN],
    ]);
  });

  /** @scenario "A process that cannot read the record holds what a group could take" */
  it("holds each write once the record is too old, but not of one with its own server", async () => {
    const early = insert("org_shared");
    expect(sent).toHaveLength(0);
    moves.follow({ states: [state()] });
    await early;
    vi.advanceTimersByTime(MOVE_RECORD_TRUSTED_MS + 1);
    const written = insert("org_shared");
    await insert("org_private");
    const whileUnread = waysSent();
    moves.follow({ states: [state()] });
    await written;

    expect(whileUnread).toEqual([
      ["org_shared", "direct"],
      ["org_private", "direct"],
    ]);
    expect(waysSent().at(-1)).toEqual(["org_shared", "direct"]);
  });

  /** @scenario "A process asks again where organizations are at each change of a group's move" */
  it("forgets where organizations are before a held write runs, once for each change", async () => {
    moves.follow({ states: [state({ number: 2, phase: "held" })] });
    const written = insert("org_1", async () => {
      expect(forgetRecorded).toHaveBeenCalledTimes(2);
    });
    moves.follow({ states: [state({ number: 3 })] });
    moves.follow({ states: [state({ number: 3 })] });
    await written;

    expect(forgetRecorded).toHaveBeenCalledTimes(2);
  });
});
