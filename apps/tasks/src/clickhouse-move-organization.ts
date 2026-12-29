/**
 * Moves one organization to its staged ClickHouse server, or back, while the platform runs.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import process from "node:process";

import {
  alignShapes,
  describeEstimate,
  fenceLabelOf,
  migrateClickHouseEndpoint,
  type MoveStep,
  type MoveTiming,
  OrganizationMove,
  type OrganizationMoveEndpoints,
  resolveOrganizationMoveEndpoints,
} from "@langwatch/clickhouse-migrations";
import {
  OrganizationMoveLedger,
  type OrganizationMoveClient,
} from "@langwatch/process-stores/organization-move-ledger";
import { ledgerTables, type UpgradePostgres } from "@langwatch/upgrade";

import {
  type CopyOrganizationInput,
  databaseOf,
  sharedPasswordOf,
  tenantIdsOf,
} from "./clickhouse-copy-organization.ts";
import {
  type MoveOrganizationArguments,
  parseMoveOrganizationArguments,
} from "./clickhouse-move-organization.arguments.ts";
import { type OpenSides, openMoveDriver, withMoveSides } from "./clickhouse-move-servers.ts";
import type { TaskInput } from "./config.ts";
import { type LwqlProvisioningDatabase, openStagedLwql } from "./lwql-provision.ts";
import type { LeasedRun } from "./migration-lock.ts";

export interface MoveOrganizationInput extends CopyOrganizationInput {
  readonly config?: Pick<TaskInput["config"], "skipLwqlProvision">;
  /** The secrets the app boots with, so LangWatchQL's reader gets the password the app sends. */
  readonly chain?: Pick<TaskInput["chain"], "fetch" | "fetchFamily">;
  readonly connections: {
    readonly database?:
      | (NonNullable<CopyOrganizationInput["connections"]["database"]> & {
          readonly client: OrganizationMoveClient & LwqlProvisioningDatabase;
          /** Where the upgrade ledger, and the roster of serving processes in it, are found. */
          readonly sql: UpgradePostgres;
          /** The upgrade lease: migrations and a move change the same tables, so one runs. */
          readonly hold: (run: LeasedRun) => Promise<void>;
        })
      | null;
  };
}

/** Projects made since the copy began: most before writes wait, the rest once they run again. */
const KEYS_ARE_FILLED_AFTER: ReadonlySet<MoveStep> = new Set(["prepared", "switched"]);

/** The task, with the timing, the steps and the LangWatchQL a test may change. */
export async function clickhouseMoveOrganization({
  input,
  args,
  timing = {},
  afterStep,
  openLwql = openStagedLwql,
}: {
  input: MoveOrganizationInput;
  args: readonly string[];
  timing?: Partial<MoveTiming>;
  afterStep?: (step: MoveStep) => Promise<void>;
  openLwql?: typeof openStagedLwql;
}): Promise<void> {
  const parsed = parseMoveOrganizationArguments(args);
  const { database } = input.connections;
  if (!database) throw new Error("This task needs DATABASE_URL to read and record the move");
  const run = ({ signal }: { signal?: AbortSignal }) =>
    withServers({
      input,
      parsed,
      use: (servers) =>
        parsed.action === "undo"
          ? undoMove({ servers, parsed })
          : move({ servers, input, parsed, timing, afterStep, openLwql, signal }),
    });
  // A plan writes nothing, so it runs beside a deploy.
  if (parsed.action === "plan") await run({});
  else await database.hold(run);
}

/** The two servers of a move, each reached only once it is asked for. */
interface Servers {
  readonly endpoints: OrganizationMoveEndpoints;
  readonly ledger: OrganizationMoveLedger;
  readonly open: OpenSides;
}

const say = (line: string) => void process.stdout.write(`${line}\n`);

async function withServers({
  input,
  parsed,
  use,
}: {
  input: MoveOrganizationInput;
  parsed: MoveOrganizationArguments;
  use: (servers: Servers) => Promise<void>;
}): Promise<void> {
  const { organizationId, label, direction } = parsed;
  const ways = fenceLabelOf({ label, organizationId });
  const { database } = input.connections;
  if (!database) throw new Error("This task needs DATABASE_URL to read and record the move");
  const environment = { ...input.environment };
  const sharedPassword = await sharedPasswordOf({ environment });
  const endpoints = resolveOrganizationMoveEndpoints({
    source: environment,
    organizationId,
    label,
    direction,
    isUndo: parsed.action === "undo",
    sharedPassword,
  });
  await withMoveSides({
    endpoints,
    fenceLabel: ways,
    sharedPassword,
    environment,
    limits: parsed,
    use: async (open) => {
      const ledger = OrganizationMoveLedger.create({
        prisma: database.client,
        organizationId,
        label,
        rosterTable: (await ledgerTables({ postgres: database.sql })).roster,
      });
      await use({ endpoints, ledger, open });
    },
  });
}

/** Opens the organization with the server that serves it first: the other one may be down. */
async function undoMove({
  servers: { ledger, open },
  parsed: { label },
}: {
  servers: Servers;
  parsed: MoveOrganizationArguments;
}): Promise<void> {
  const { recordedLabel } = await ledger.read();
  const [servedBy, other] =
    recordedLabel === label ? (["staged", "shared"] as const) : (["shared", "staged"] as const);
  const { fence: serving } = await open[servedBy]();
  await OrganizationMove.reopen({ ledger, serving, note: "Undone by the operator" });
  say("Opened on the server that serves the organization now");
  await OrganizationMove.dropWays({ fence: serving });
  try {
    await OrganizationMove.dropWays({ fence: (await open[other]()).fence });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    say(
      `The ${other} server may keep leftovers of the move, undo again once it answers: ${reason}`,
    );
  }
}

async function move({
  servers: { endpoints, ledger, open },
  input,
  parsed,
  timing,
  afterStep,
  openLwql,
  signal,
}: {
  servers: Servers;
  input: MoveOrganizationInput;
  parsed: MoveOrganizationArguments;
  timing: Partial<MoveTiming>;
  afterStep: ((step: MoveStep) => Promise<void>) | undefined;
  openLwql: typeof openStagedLwql;
  signal: AbortSignal | undefined;
}): Promise<void> {
  const { organizationId, label, direction, goneAfterMs, action } = parsed;
  const lwql =
    action === "run" && direction === "out"
      ? await makeStagedReady({ servers: { endpoints, open }, input, organizationId, openLwql })
      : undefined;
  let areKeysLate = false;
  const driver = await openMoveDriver({
    endpoints,
    sides: { shared: await open.shared(), staged: await open.staged() },
    isPlan: action === "plan",
    limits: parsed,
    say,
    ledger,
    label,
    tenantIds: () => tenantIdsOf({ database: databaseOf(input), organizationId }),
    copyBeganAt: parsed.copyBeganAt,
    timing: { ...timing, ...(goneAfterMs === undefined ? {} : { goneAfterMs }) },
    signal,
    afterStep: async (step) => {
      if (KEYS_ARE_FILLED_AFTER.has(step)) {
        areKeysLate = false;
        await lwql?.fillProjectKeys().catch((error: unknown) => {
          areKeysLate = true;
          sayKeysAreLate(error);
        });
      }
      await afterStep?.(step);
    },
  });
  if (action === "plan") await planMove({ driver, ledger });
  else await runMove({ driver, areKeysLate: () => areKeysLate });
}

/**
 * What the staged server needs before anything is copied there: the shared server's schema, the
 * app's own user of a managed server, and LangWatchQL, which it returns where that is turned on.
 */
async function makeStagedReady({
  servers: {
    endpoints: { staged, isStagedManaged },
    open,
  },
  input,
  organizationId,
  openLwql,
}: {
  servers: Pick<Servers, "endpoints" | "open">;
  input: MoveOrganizationInput;
  organizationId: string;
  openLwql: typeof openStagedLwql;
}): ReturnType<typeof openStagedLwql> {
  const client = input.connections.database?.client;
  const lwql = await openLwql({ ...input, client, organizationId });
  await migrateClickHouseEndpoint({
    url: staged.url,
    appUrl: staged.appUrl,
    source: { ...input.environment },
    serverKind: isStagedManaged ? "managed" : "self-run",
  });
  const { server: source } = await open.shared();
  const { server: target } = await open.staged();
  await alignShapes({ source, target, say });
  if (lwql === undefined) {
    say("LangWatchQL is not provisioned on the staged server: SKIP_LWQL_PROVISION is set");
    return undefined;
  }
  // An upgrade waits for the lease this move holds, so no other run provisions the server in time.
  await lwql.provision();
  say(`LangWatchQL is ready there; ${await lwql.fillProjectKeys()} project keys written`);
  return lwql;
}

/** The app writes the keys that are missing here some minutes later. */
function sayKeysAreLate(error: unknown): void {
  const reason = error instanceof Error ? error.name : "unknown error";
  say(
    `LangWatchQL refuses projects made since the copy began until the app writes keys: ${reason}`,
  );
}

async function planMove({
  driver,
  ledger,
}: {
  driver: OrganizationMove;
  ledger: OrganizationMoveLedger;
}): Promise<void> {
  const record = await ledger.read();
  say(`Now: ${record.recordedLabel ?? "shared"}, ${record.phase}, change ${record.number}`);
  if (record.note !== null) say(`Last change: ${record.note}`);
  say(describeEstimate(await driver.estimate()));
  say("dry run: nothing was written");
}

/** Runs a move to its end, and throws where rows of the old server were not brought over. */
export async function runMove({
  driver,
  areKeysLate,
}: {
  driver: Pick<OrganizationMove, "run">;
  /** Whether the keys LangWatchQL reads were not written after the last step that writes them. */
  areKeysLate: () => boolean;
}): Promise<void> {
  const { late, missing, unchecked, isLateWatched } = await driver.run();
  if (areKeysLate()) say("LangWatchQL still waits for the app to write the keys of new projects");
  if (missing.length > 0) throw new MissingRowsError(missing);
  if (late.length > 0) throw new LateRowsError(late);
  if (!isLateWatched)
    say("The organization is switched, and late rows were not looked for: its record has no time");
  else if (unchecked.length === 0) say("The move has ended");
  else say(`The move has ended; late changes are not known for ${unchecked.join(", ")}`);
}

/** The switch is done, and the new server lacks rows that the old one has. */
export class MissingRowsError extends Error {
  readonly code = "rows_missing_on_the_new_server";

  constructor(missing: readonly { readonly table: string; readonly rows: number }[]) {
    const tables = missing.map(({ table, rows }) => `${table} ${rows}`).join(", ");
    super(
      `The switch is done, but the new server lacks rows that the old one still has: ${tables}. Run the move again for the same organizations to bring them over`,
    );
    this.name = "MissingRowsError";
  }
}

/** The switch is done, and the old server changed in a way that no added row brings over. */
export class LateRowsError extends Error {
  readonly code = "late_rows_on_the_old_server";

  constructor(late: readonly { readonly table: string }[]) {
    const tables = [...new Set(late.map(({ table }) => table))].join(", ");
    super(
      `The switch is done, but ${late.length} partitions of the old server changed after it and were not brought over, in ${tables}`,
    );
    this.name = "LateRowsError";
  }
}
