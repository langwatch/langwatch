/**
 * Moves organizations between the shared ClickHouse server and a placement, a group at a time,
 * while the platform runs. Spec: specs/private-dataplane/clickhouse-placement-moves.feature
 */
import { randomUUID } from "node:crypto";
import process from "node:process";

import {
  parseRetiredRoutingTable,
  parseRoutingTable,
  parseStagedRoutingTable,
} from "@langwatch/clickhouse-client";
import {
  alignShapes,
  CopyBeginning,
  countedByRole,
  describeEstimate,
  fenceLabelOf,
  type LeftBehind,
  type MoveStep,
  type MoveTiming,
  OrganizationMove,
  type OrganizationMoveEndpoints,
  resolvePlacementMoveEndpoints,
} from "@langwatch/clickhouse-migrations";
import {
  countPlacementDecisions,
  membersOfEachSwitch,
  organizationsThatMayMove,
  organizationsThatMovedTo,
  organizationsWithoutSwitch,
  type RefusedOrganization,
  refusedToMove,
} from "@langwatch/process-stores/placement-group";
import {
  PlacementGroupChangedError,
  PlacementMoveLedger,
} from "@langwatch/process-stores/placement-move-ledger";
import { ledgerTables } from "@langwatch/upgrade";

import { databaseOf, sharedPasswordOf } from "./clickhouse-copy-organization.ts";
import {
  type MoveGroupArguments,
  parseMoveGroupArguments,
} from "./clickhouse-move-group.arguments.ts";
import {
  MissingRowsError,
  type MoveOrganizationInput,
  runMove,
} from "./clickhouse-move-organization.ts";
import { type OpenSides, openMoveDriver, withMoveSides } from "./clickhouse-move-servers.ts";

const say = (line: string) => void process.stdout.write(`${line}\n`);

/** A process says each 15 s that it serves. */
const SERVES_NOW_MS = 60_000;

/** Why one that a variable names a server for, or that this run gave up, is in no group. */
const ROUTED = "a variable names a server of its own, or its move failed in this run";

interface GroupTask {
  readonly input: MoveOrganizationInput;
  readonly parsed: MoveGroupArguments;
  readonly timing: Partial<MoveTiming>;
  readonly afterStep: ((input: GroupStep) => Promise<void>) | undefined;
  /** This run of the task, by which a check finds every organization that it switched. */
  readonly runId: string;
}

/** A task that writes, and the signal that the upgrade lease it runs under was lost. */
interface LeasedTask {
  readonly task: GroupTask;
  readonly signal: AbortSignal;
}

/** One step of one group's move, as it ends. */
export interface GroupStep {
  readonly step: MoveStep;
  readonly members: readonly string[];
}

/** The two servers and the ledger of one group. */
interface Group {
  readonly members: readonly string[];
  readonly endpoints: OrganizationMoveEndpoints;
  readonly ledger: PlacementMoveLedger;
  readonly open: OpenSides;
}

type Outcome =
  | { readonly state: "moved" }
  /** Nothing was switched: every member is where it was. */
  | { readonly state: "stayed"; readonly reason: string }
  /** The members switched, and rows of the old server are left to bring over. */
  | { readonly state: "unfinished"; readonly reason: string };

/** Some organizations stayed, or moved with work left. Every other one of the run has moved. */
export class PlacementMoveError extends Error {
  readonly code = "placement_move_incomplete";

  constructor(lines: readonly string[]) {
    super(lines.join("\n"));
    this.name = "PlacementMoveError";
  }
}

/** A way back closed the placement for its own writers, and it did not open again. */
export class PlacementStillClosedError extends Error {
  readonly code = "placement_still_closed";

  constructor({ placementId, reason }: { placementId: string; reason: string }) {
    super(
      `${placementId} is still closed for its own writers after a way back: undo again once it answers. ${reason}`,
    );
    this.name = "PlacementStillClosedError";
  }
}

/** The task, with the timing and the steps a test may change. */
export async function clickhouseMoveGroup({
  input,
  args,
  timing = {},
  afterStep,
}: {
  input: MoveOrganizationInput;
  args: readonly string[];
  timing?: Partial<MoveTiming>;
  afterStep?: (input: GroupStep) => Promise<void>;
}): Promise<void> {
  const parsed = parseMoveGroupArguments(args);
  const { hold } = leasedDatabaseOf(input);
  const task = { input, parsed, timing, afterStep, runId: randomUUID() };
  // A plan and a check write nothing, so they run beside a deploy.
  if (parsed.action === "plan") await planGroup(task);
  else if (parsed.action === "check") await checkGroups(task);
  else if (parsed.action === "prepare")
    await hold(({ signal }) => preparePlacement({ task, signal }));
  else if (parsed.action === "undo") await hold(({ signal }) => undoGroup({ task, signal }));
  else await runGroups(task);
}

function leasedDatabaseOf(input: MoveOrganizationInput) {
  const { database } = input.connections;
  if (!database) throw new Error("This task needs DATABASE_URL to read and record the move");
  return database;
}

/** Runs `use` with the servers of a placement and the ledger of one group. */
async function withGroup({
  task,
  members,
  use,
}: {
  task: GroupTask;
  members: readonly string[];
  use: (group: Group) => Promise<void>;
}): Promise<void> {
  const { input, parsed } = task;
  const { placementId, direction } = parsed;
  const environment = { ...input.environment };
  const sharedPassword = await sharedPasswordOf({ environment });
  const endpoints = resolvePlacementMoveEndpoints({
    source: environment,
    placementId,
    direction,
    sharedPassword,
  });
  const ledger = await ledgerOf({ task, members });
  await withMoveSides({
    endpoints,
    fenceLabel: fenceLabelOf({ label: placementId, organizationId: placementId }),
    sharedPassword,
    environment,
    limits: parsed,
    hasOthers: true,
    use: (open) => use({ members, endpoints, ledger, open }),
  });
}

/**
 * What a placement needs before the first sign-up starts there: a table that holds a row can no
 * longer be given the shared server's shape, and then no organization could move.
 */
async function preparePlacement({ task, signal }: LeasedTask): Promise<void> {
  await withGroup({
    task,
    members: [],
    use: async (group) => {
      await alignTables({ group, signal });
      say("The placement is prepared: its tables are as on the shared server, sign-ups may start");
    },
  });
}

async function alignTables({
  group: { ledger, open },
  signal,
}: {
  group: Group;
  signal: AbortSignal | undefined;
}): Promise<void> {
  const [source, target] = [(await open.shared()).server, (await open.staged()).server];
  await alignShapes({ source, target, say, signal });
  signal?.throwIfAborted();
  await ledger.recordPrepared();
}

/** Opens both servers for every write, the shared one first, and drops what a move made there. */
async function undoGroup({ task, signal }: LeasedTask): Promise<void> {
  await withGroup({
    task,
    members: [],
    use: async (group) => {
      const note = "Undone by the operator";
      const isOpen = await openWithoutPlacement({ group, note, signal });
      if (isOpen) say("Every organization is written where it is served now");
      signal.throwIfAborted();
      try {
        await openForAll({ group, note, signal });
        if (!isOpen) say("Every organization is written where it is served now");
        signal.throwIfAborted();
        await OrganizationMove.dropWays({ fence: (await group.open.staged()).fence });
      } catch (error) {
        signal.throwIfAborted();
        const { placementId } = task.parsed;
        const reason = messageOf(error);
        if (await group.ledger.isPlacementClosed()) {
          throw new PlacementStillClosedError({ placementId, reason });
        }
        say(`${placementId} may keep leftovers of the move, undo again once it answers: ${reason}`);
      }
      signal.throwIfAborted();
      await OrganizationMove.dropWays({ fence: (await group.open.shared()).fence });
    },
  });
}

async function planGroup(task: GroupTask): Promise<void> {
  const { parsed } = task;
  const [repeated] = await switchesToRepeat(task);
  const members = repeated ?? (await nextGroup({ task, except: [] })).members;
  if (members.length === 0) {
    say("No organization is left to move");
    return;
  }
  say(`The next group has ${members.length} organizations: ${members.join(", ")}`);
  await withGroup({
    task,
    members,
    use: async (group) => {
      const serving = await group.ledger.followers({ number: 0, goneAfterMs: SERVES_NOW_MS });
      say(`Processes on the serving list: ${countedByRole(serving)}. As many pods have to run`);
      say(describeEstimate(await (await driverOf({ task, group, isPlan: true })).estimate()));
    },
  });
  say(`dry run: nothing was written; ${parsed.groups} groups would run`);
}

/**
 * Looks for rows that reached the server a group left after its move ended, which a process that
 * followed no move can have written. Without names it looks at all that switched in the last run.
 */
async function checkGroups(task: GroupTask): Promise<void> {
  const { organizationIds: named, placementId } = task.parsed;
  const asked =
    named.length > 0 ? named : await (await ledgerOf({ task, members: [] })).switchedInLastRun();
  if (asked.length === 0) throw new Error("No group has moved yet: there is nothing to check");
  const { client } = leasedDatabaseOf(task.input);
  await assertSwitchesRecorded({ client, placementId, organizationIds: asked });
  const missing = new Map<string, number>();
  const unchecked = new Set<string>();
  for (const members of await membersOfEachSwitch({
    client,
    placementId,
    organizationIds: asked,
  })) {
    const found = await checkSwitch({ task, members });
    for (const { table, rows } of found.missing) {
      missing.set(table, (missing.get(table) ?? 0) + rows);
    }
    for (const table of found.unchecked) unchecked.add(table);
  }
  if (unchecked.size > 0) {
    say(`Could not tell whether rows were deleted or are missing: ${[...unchecked].join(", ")}`);
  }
  if (missing.size > 0) {
    say("Find the process that wrote to the server that was left before you move them again");
    throw new MissingRowsError([...missing].map(([table, rows]) => ({ table, rows })));
  }
  say(
    unchecked.size === 0
      ? "No row is on the server they left that the new one lacks"
      : "The check is not complete: look at those tables by hand. No other table lacks a row",
  );
}

/** Both servers of the organizations of one switch, whichever way they moved. */
async function checkSwitch({
  task,
  members,
}: {
  task: GroupTask;
  members: readonly string[];
}): Promise<LeftBehind> {
  const { placementId } = task.parsed;
  const { recordedLabel } = await (await ledgerOf({ task, members })).read();
  const direction = recordedLabel === placementId ? "out" : "back";
  const way = direction === "out" ? "to" : "back from";
  const checked: GroupTask = { ...task, parsed: { ...task.parsed, direction } };
  let found: LeftBehind | undefined;
  await withGroup({
    task: checked,
    members,
    use: async (group) => {
      found = await (await driverOf({ task: checked, group, isPlan: true })).check();
    },
  });
  if (found === undefined) throw new Error("The check ended without an answer");
  const { switchedAt, missing } = found;
  const rows = missing.map((each) => `${each.table} ${each.rows}`).join(", ");
  say(
    `${members.length} organizations moved ${way} ${placementId} at ${switchedAt.toString()}: ` +
      `${rows === "" ? "no row is missing" : `missing ${rows}`}. They are ${members.join(", ")}`,
  );
  return found;
}

async function ledgerOf({
  task: { input, parsed, runId: run },
  members,
}: {
  task: GroupTask;
  members: readonly string[];
}): Promise<PlacementMoveLedger> {
  const { client: prisma, sql } = leasedDatabaseOf(input);
  const { roster: rosterTable } = await ledgerTables({ postgres: sql });
  const { placementId } = parsed;
  return PlacementMoveLedger.forGroup({ prisma, placementId, members, rosterTable, run });
}

/** What a run of the task has done, and the parts of a failed group it still has to try. */
interface GroupRun {
  moved: number;
  begun: number;
  readonly stayed: Map<string, string>;
  readonly unfinished: Map<string, string>;
  readonly parts: (readonly string[])[];
  /** Every organization that is on its new server, in the order they switched. */
  readonly switched: string[];
  /** The group that an earlier run copied and this one goes on with, until another begins. */
  continued: readonly string[];
  /** Whether what an operator named has moved before: only late rows are left to bring over. */
  readonly isRepeat: boolean;
}

/** Moves each group, and a group that failed in halves, until one organization alone fails. */
async function runGroups(task: GroupTask): Promise<void> {
  const parts = await switchesToRepeat(task);
  const run: GroupRun = {
    moved: 0,
    begun: 0,
    stayed: new Map(),
    unfinished: new Map(),
    parts: [...parts],
    switched: [],
    continued: [],
    isRepeat: parts.length > 0,
  };
  let isOver = false;
  while (!isOver && !mustStop({ task, run })) {
    isOver = await moveNext({ task, run });
  }
  endRun({ task, run });
}

/**
 * Too many failed, or a group ended with rows missing: a process may still write to the server
 * that was left, and it has to be found before others move. Late rows of others are no such move.
 */
function mustStop({ task, run }: { task: GroupTask; run: GroupRun }): boolean {
  if (run.stayed.size >= task.parsed.mostFailures) return true;
  return run.unfinished.size > 0 && !run.isRepeat;
}

/**
 * What an operator names again where it was to go, by switch: only its late rows are left. The app
 * may have deleted a row in an earlier stay there and stored it since, so a delete is repeated by
 * the switch of the organization itself and never by that of another.
 */
async function switchesToRepeat(task: GroupTask): Promise<readonly (readonly string[])[]> {
  const { placementId, direction, organizationIds } = task.parsed;
  if (organizationIds.length === 0) return [];
  const { client } = leasedDatabaseOf(task.input);
  const there = await client.organization.count({
    where: {
      id: { in: [...organizationIds] },
      privateClickHouseLabel: direction === "out" ? placementId : null,
    },
  });
  if (there !== organizationIds.length) return [];
  await assertSwitchesRecorded({ client, placementId, organizationIds });
  return membersOfEachSwitch({ client, placementId, organizationIds });
}

/** Says what a run did, and fails where an organization stayed or needs another run. */
function endRun({ task, run }: { task: GroupTask; run: GroupRun }): void {
  const { stayed, unfinished, parts, switched } = run;
  say(`Moved ${run.moved} organizations`);
  if (switched.length > 0) {
    say(
      `Check them in 30 minutes: pnpm task clickhouse-move-group ` +
        `--placement ${task.parsed.placementId} --check --orgs=${switched.join(",")}`,
    );
  }
  if (stayed.size > 0) say("Rows copied for those that stayed are left where they were copied to");
  const lines = [
    ...describeAll({ what: "stayed where it was", reasons: stayed }),
    ...describeAll({
      what: "moved, and needs another run that names it to bring late rows over",
      reasons: unfinished,
    }),
    ...(parts.length === 0 ? [] : [`${parts.flat().length} organizations were not tried again`]),
  ];
  if (lines.length > 0) throw new PlacementMoveError(lines);
}

/** Moves the next part of a failed group, or the next group; true once there is none left. */
async function moveNext({ task, run }: { task: GroupTask; run: GroupRun }): Promise<boolean> {
  const part = run.parts.shift();
  if (part === undefined && !mayBeginGroup({ task, run })) return true;
  let members: readonly string[] = [];
  let outcome: Outcome = { state: "moved" };
  // The lease is taken for each group, so a deploy runs between two of them.
  await leasedDatabaseOf(task.input).hold(async ({ signal }) => {
    members =
      part === undefined ? await beginGroup({ task, run }) : await partOf({ task, run, part });
    if (members.length > 0) outcome = await moveGroup({ task, members, signal });
  });
  record({ run, members, outcome });
  return members.length === 0 && part === undefined;
}

function mayBeginGroup({ task: { parsed }, run }: { task: GroupTask; run: GroupRun }): boolean {
  // What an operator named is one group.
  const groups = parsed.organizationIds.length > 0 ? 1 : parsed.groups;
  // One that an earlier run left copied and that stays again takes the place of no other group.
  const { continued, stayed } = run;
  if (continued.length > 0 && continued.every((id) => stayed.has(id))) run.begun -= 1;
  run.continued = [];
  return !run.isRepeat && run.begun < groups;
}

async function beginGroup({
  task,
  run,
}: {
  task: GroupTask;
  run: GroupRun;
}): Promise<readonly string[]> {
  run.begun += 1;
  const except = [...run.stayed.keys(), ...run.unfinished.keys()];
  const { members, isContinued } = await nextGroup({ task, except });
  if (isContinued) run.continued = members;
  return members;
}

function record({
  run,
  members,
  outcome,
}: {
  run: GroupRun;
  members: readonly string[];
  outcome: Outcome;
}): void {
  if (outcome.state !== "stayed") run.switched.push(...members);
  if (outcome.state === "moved") {
    run.moved += members.length;
    return;
  }
  if (outcome.state === "stayed" && members.length > 1) {
    run.parts.unshift(...halvesOf(members));
    return;
  }
  const reasons = outcome.state === "stayed" ? run.stayed : run.unfinished;
  for (const id of members) reasons.set(id, outcome.reason);
}

function halvesOf(members: readonly string[]): (readonly string[])[] {
  const half = Math.ceil(members.length / 2);
  return [members.slice(0, half), members.slice(half)];
}

function describeAll({
  what,
  reasons,
}: {
  what: string;
  reasons: ReadonlyMap<string, string>;
}): string[] {
  return [...reasons].map(([id, reason]) => `${id} ${what}: ${reason}`);
}

interface NextGroup {
  readonly members: readonly string[];
  /** Whether an earlier run copied it and did not switch it. */
  readonly isContinued: boolean;
}

/**
 * The organizations to move now, read from Postgres right before they move. Out of the shared
 * server none that may not leave is ever in it; one the operator named by hand is refused.
 */
async function nextGroup({
  task,
  except,
}: {
  task: GroupTask;
  except: readonly string[];
}): Promise<NextGroup> {
  const { input, parsed } = task;
  const { placementId, direction, organizationIds, groupSize: limit } = parsed;
  const { client } = leasedDatabaseOf(input);
  if (direction === "back") {
    const members =
      organizationIds.length > 0
        ? organizationIds.filter((id) => !except.includes(id))
        : await organizationsThatMovedTo({ client, placementId, limit, except });
    return { members, isContinued: false };
  }
  if ((await countPlacementDecisions({ client })).held === 0) {
    throw new Error(
      "The list of organizations that stay is empty: fill it with clickhouse-placement-list first",
    );
  }
  const elsewhere = [...routedOrganizations(input.environment), ...except];
  if (organizationIds.length > 0) {
    const organizations = await refusedOf({ client, organizationIds, elsewhere });
    if (organizations.length > 0) throw PlacementGroupChangedError.refused({ organizations });
    return { members: organizationIds, isContinued: false };
  }
  // A group whose copy ended in a run that then died goes on first: its rows are there already.
  const copied = await copiedBefore(task);
  const refused = await refusedOf({ client, organizationIds: copied, elsewhere });
  const begun = without({ organizationIds: copied, refused });
  if (begun.length > 0) return { members: begun, isContinued: true };
  const members = await organizationsThatMayMove({ client, limit, except: elsewhere });
  return { members, isContinued: false };
}

/** Those that may not leave the shared server now, by Postgres or by a variable of this process. */
async function refusedOf({
  client,
  organizationIds,
  elsewhere,
}: {
  client: ReturnType<typeof leasedDatabaseOf>["client"];
  organizationIds: readonly string[];
  elsewhere: readonly string[];
}): Promise<readonly RefusedOrganization[]> {
  const routed = new Set(elsewhere);
  return [
    ...(await refusedToMove({ client, organizationIds })),
    ...organizationIds.filter((id) => routed.has(id)).map((id) => ({ id, reason: ROUTED })),
  ];
}

/** One without the time of its switch would hide the late rows of the others, so it is refused. */
async function assertSwitchesRecorded({
  client,
  placementId,
  organizationIds,
}: {
  client: ReturnType<typeof leasedDatabaseOf>["client"];
  placementId: string;
  organizationIds: readonly string[];
}): Promise<void> {
  const unknown = await organizationsWithoutSwitch({ client, placementId, organizationIds });
  if (unknown.length === 0) return;
  throw new PlacementGroupChangedError({
    reason: "no switch of these organizations is recorded",
    organizationIds: unknown,
  });
}

function without({
  organizationIds,
  refused,
}: {
  organizationIds: readonly string[];
  refused: readonly RefusedOrganization[];
}): readonly string[] {
  const ids = new Set(refused.map(({ id }) => id));
  return organizationIds.filter((id) => !ids.has(id));
}

/** A part of a group that failed, less those that may no longer move: the run names them. */
async function partOf({
  task: { input, parsed },
  run,
  part,
}: {
  task: GroupTask;
  run: GroupRun;
  part: readonly string[];
}): Promise<readonly string[]> {
  if (run.isRepeat || parsed.direction === "back") return part;
  const { client } = leasedDatabaseOf(input);
  const elsewhere = routedOrganizations(input.environment);
  const refused = await refusedOf({ client, organizationIds: part, elsewhere });
  for (const { id, reason } of refused) {
    run.stayed.set(id, `it may no longer move to a placement (${reason})`);
  }
  return without({ organizationIds: part, refused });
}

async function copiedBefore(task: GroupTask): Promise<readonly string[]> {
  return (await ledgerOf({ task, members: [] })).copiedMembers();
}

/** Every organization a variable names a server of its own for, whatever its state. */
function routedOrganizations(environment: MoveOrganizationInput["environment"]): string[] {
  const source = { ...environment };
  return [
    parseRoutingTable(source),
    parseStagedRoutingTable(source),
    parseRetiredRoutingTable(source),
  ].flatMap(({ variables, malformed }) => [
    ...(variables?.keys() ?? []),
    ...(malformed?.keys() ?? []),
  ]);
}

async function moveGroup({
  task,
  members,
  signal,
}: {
  task: GroupTask;
  members: readonly string[];
  signal: AbortSignal;
}): Promise<Outcome> {
  const { direction, placementId } = task.parsed;
  const destination = direction === "out" ? placementId : null;
  let outcome: Outcome = { state: "moved" };
  say(
    `Moving ${members.length} organizations ${direction === "out" ? "to" : "back from"} ${placementId}`,
  );
  await withGroup({
    task,
    members,
    use: async (group) => {
      try {
        const note = "Opened again by a new run of the move";
        await openWithoutPlacement({ group, note, signal });
        await openForAll({ group, note, signal });
        const driver = await driverOf({ task, group, signal, isPlan: false });
        await runMove({ driver, areKeysLate: () => false });
      } catch (error) {
        // Without the lease nothing may go on: an upgrade may change the same tables.
        signal.throwIfAborted();
        const isSwitched = (await labelOf(group)) === destination;
        const reason = (await group.ledger.isPlacementClosed())
          ? new PlacementStillClosedError({ placementId, reason: messageOf(error) }).message
          : messageOf(error);
        outcome = { state: isSwitched ? "unfinished" : "stayed", reason };
        say(`${isSwitched ? "Moved with work left" : "Nothing was switched"}: ${reason}`);
      }
    },
  });
  return outcome;
}

/** Where the group is served; undefined where its members are not on one server. */
async function labelOf({ ledger }: Group): Promise<string | null | undefined> {
  try {
    return (await ledger.read()).recordedLabel;
  } catch (error) {
    if (error instanceof PlacementGroupChangedError) return undefined;
    throw error;
  }
}

/**
 * Opens the group where a move closed the shared server alone, which the record in Postgres does:
 * the placement may be away. False where a way back closed the placement, which has to answer.
 */
async function openWithoutPlacement({
  group: { ledger },
  note,
  signal,
}: {
  group: Group;
  note: string;
  signal: AbortSignal;
}): Promise<boolean> {
  if (await ledger.isPlacementClosed()) return false;
  signal.throwIfAborted();
  await ledger.undo({ note });
  return true;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Gives the placement's server its writes back: others are written there, whoever moves. After a
 * switch that is due also without the lease, so only what comes before a move names its signal.
 */
async function openForAll({
  group: { ledger, open },
  note,
  signal,
}: {
  group: Group;
  note: string;
  signal?: AbortSignal;
}): Promise<void> {
  await OrganizationMove.reopen({ ledger, serving: (await open.staged()).fence, note, signal });
}

async function driverOf({
  task: { input, parsed, timing, afterStep },
  group,
  isPlan,
  signal,
}: {
  task: GroupTask;
  group: Group;
  isPlan: boolean;
  signal?: AbortSignal;
}): Promise<OrganizationMove> {
  const { placementId, direction, goneAfterMs } = parsed;
  const { members, endpoints, ledger, open } = group;
  const sides = { shared: await open.shared(), staged: await open.staged() };
  if (!isPlan && direction === "out") {
    await alignTables({ group, signal });
    const { client, database } = sides.staged.server;
    // An earlier group's copy says nothing of this one's rows.
    await new CopyBeginning({ client, database, organizationId: placementId }).drop();
  }
  return openMoveDriver({
    endpoints,
    sides,
    isPlan,
    limits: parsed,
    say,
    ledger,
    label: placementId,
    tenantIds: () => tenantsOf({ input, placementId, members }),
    timing: { ...timing, ...(goneAfterMs === undefined ? {} : { goneAfterMs }) },
    signal,
    afterStep: async (step) => {
      if (step === "switched" && direction === "back") {
        await openForAll({ group, note: "Opened for the others on the placement" });
      }
      await afterStep?.({ step, members });
    },
  });
}

/**
 * The members and their projects, archived ones included. The placement's own id is no tenant
 * and comes first: a copy names its helper tables and statements by the first one.
 */
async function tenantsOf({
  input,
  placementId,
  members,
}: {
  input: MoveOrganizationInput;
  placementId: string;
  members: readonly string[];
}): Promise<string[]> {
  const projects = await databaseOf(input).client.project.findMany({
    where: { team: { organizationId: { in: [...members] } } },
    select: { id: true },
  });
  return [placementId, ...members, ...projects.map(({ id }) => id)];
}
