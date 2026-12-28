/**
 * The fence of a managed server, whose default role holds the app's write rights. A move gives its
 * writes a role of its own, takes the default role's rights away and closes by dropping its role.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";
import {
  isMoveFenceRefusal,
  isMoveNameOf,
  MOVE_NAME_PREFIX,
  moveNameOf,
} from "@langwatch/clickhouse-client";

import { MANAGED_APP_WRITE_RIGHTS, managedAppWriteRoleOf } from "./managed-server.app-user.ts";
import {
  assertCanRead,
  messageOf,
  pause,
  rowsOf,
  rowsOfReplicas,
} from "./organization-copy.replicas.ts";
import { quoted } from "./organization-copy.sql.ts";
import type { MoveFence, MoveWay } from "./organization-move.fence.ts";
import {
  MoveServerNotClosedError,
  type OrganizationMoveServer,
} from "./organization-move.server.ts";

const POLL_MS = 100;
/** Rights that change nothing, which the user itself may hold. */
const READ_RIGHTS = ["SELECT", "SHOW", "SHOW DATABASES", "SHOW TABLES", "SHOW COLUMNS", "dictGet"];
/** What the fence asks each replica, some of it only once writes wait. */
const READ_BY_THE_FENCE = [
  "system.roles",
  "system.role_grants",
  "system.grants",
  "system.processes",
];
/** New connections a refused write is tried on: the service spreads them over its nodes. */
const REFUSALS = 6;

/** The user's rights are not the ones the fence is built on, so it would not close the server. */
export class MoveRightsError extends Error {
  readonly code = "move_rights";

  constructor({ user, reason }: { user: string; reason: string }) {
    super(`The user "${user}" of the managed server cannot be closed for a move: ${reason}`);
    this.name = "MoveRightsError";
  }
}

export class RoleFence implements MoveFence {
  readonly refusesDirectWrites = true;
  readonly staysClosed: boolean;

  private constructor(
    private readonly options: {
      server: OrganizationMoveServer;
      app: ClickHouseClient;
      user: string;
      label: string;
      writer: string;
      hasOthers: boolean;
    },
  ) {
    // The writes of others need the user's rights again right after the switch.
    this.staysClosed = !options.hasOthers;
  }

  /** `server` is reached as the administrator, `app` as the user itself. */
  static create({
    server,
    app,
    user,
    label,
    hasOthers = false,
  }: {
    server: OrganizationMoveServer;
    app: ClickHouseClient;
    user: string;
    label: string;
    /** Whether organizations that do not move write on this server too, as on a placement. */
    hasOthers?: boolean;
  }): RoleFence {
    const writer = managedAppWriteRoleOf({ user });
    return new RoleFence({ server, app, user, label, writer, hasOthers });
  }

  /** Every right to write must be on the one role the move takes them from. */
  private async assertOneRole(): Promise<void> {
    const { server, user, writer } = this.options;
    const roles = await rowsOf<{ name: string; isDefault: number }>({
      client: server.client,
      query: `SELECT granted_role_name AS name, granted_role_is_default AS isDefault
        FROM system.role_grants WHERE user_name = {user:String}`,
      params: { user },
    });
    const own = roles.filter(({ name }) => !name.startsWith(MOVE_NAME_PREFIX));
    const [only, ...others] = own;
    if (only?.name !== writer || others.length > 0 || only.isDefault !== 1) {
      throw new MoveRightsError({
        user,
        reason: `it needs exactly one role, ${writer}, as its default one, and has ${own.map(({ name }) => name).join(", ") || "none"}`,
      });
    }
  }

  async assertReady(): Promise<void> {
    const { server, app, user } = this.options;
    for (const from of READ_BY_THE_FENCE) {
      await assertCanRead({
        what: from,
        read: () => server.countPerReplica({ from, counted: "0", params: {} }),
      });
    }
    await this.assertOneRole();
    const rights = await rowsOf<{ right: string }>({
      client: server.client,
      query: `SELECT DISTINCT toString(access_type) AS right FROM system.grants
        WHERE user_name = {user:String} AND NOT is_partial_revoke
          AND NOT has({reads:Array(String)}, right)`,
      params: { user, reads: READ_RIGHTS },
    });
    if (rights.length > 0) {
      throw new MoveRightsError({
        user,
        reason: `it holds ${rights.map(({ right }) => right).join(", ")} itself, outside its role`,
      });
    }
    const [setting] = await rowsOf<{ value: string }>({
      client: app,
      query: "SELECT value FROM system.settings WHERE name = 'wait_for_async_insert'",
      params: {},
    });
    if (setting?.value !== "1") {
      throw new MoveRightsError({
        user,
        reason: "its inserts are answered before they are stored (wait_for_async_insert)",
      });
    }
    await this.assertStores();
  }

  /** Every write here is the app's, those of others on a placement included, so any counts. */
  async assertStores(): Promise<void> {
    const { server } = this.options;
    await server.assertAnswersAfterStoring({ database: server.database });
  }

  /** Two roles: one the move closes, and one for writes to return by if its driver dies. */
  async open({ number, timeoutMs }: { number: number; timeoutMs: number }): Promise<MoveWay> {
    const { server, user, label } = this.options;
    const writeRole = moveNameOf({ label, number });
    const returnRole = `${writeRole}_return`;
    for (const role of [writeRole, returnRole]) {
      const named = quoted({ identifier: role });
      await server.client.command({ query: `CREATE ROLE ${named}` });
      await this.grantTo({ role });
      // Not a default role: only a write that names it runs with it.
      await server.client.command({ query: `GRANT ${named} TO ${quoted({ identifier: user })}` });
    }
    for (const role of [writeRole, returnRole]) {
      await this.untilRights({ role, hold: true, timeoutMs });
      await this.untilEveryReplica({
        what: `${user} may use ${role}`,
        from: "system.role_grants",
        counted: "user_name = {user:String} AND granted_role_name = {name:String}",
        params: { user, name: role },
        accepts: (found) => found === 1,
        timeoutMs,
      });
    }
    return { writeDatabase: null, writeRole, returnRole };
  }

  async closeDirect({ timeoutMs }: { timeoutMs: number }): Promise<void> {
    const { server, writer } = this.options;
    const rights = MANAGED_APP_WRITE_RIGHTS.join(", ");
    // Rows a write before the move left in a buffer are stored while its user still may.
    await server.flushInserts();
    await server.client.command({
      query: `REVOKE ${rights} ON ${this.tables()} FROM ${quoted({ identifier: writer })}`,
    });
    await this.untilRights({ role: writer, hold: false, timeoutMs });
  }

  async openDirect({ timeoutMs }: { timeoutMs: number }): Promise<void> {
    await this.grantTo({ role: this.options.writer });
    await this.untilRights({ role: this.options.writer, hold: true, timeoutMs });
  }

  async close({ way, timeoutMs }: { way: MoveWay; timeoutMs: number }): Promise<void> {
    const { server, user, hasOthers } = this.options;
    const name = way.writeRole;
    if (name === null) throw new Error("The move has no role to close");
    const deadline = performance.now() + timeoutMs;
    const left = () => deadline - performance.now();
    try {
      await server.client.command({ query: `DROP ROLE IF EXISTS ${quoted({ identifier: name })}` });
      await this.untilEveryReplica({
        what: `${name} is gone`,
        from: "system.roles",
        counted: "name = {name:String}",
        params: { name },
        accepts: (found) => found === 0,
        timeoutMs: left(),
      });
      // A write that began before the drop runs on: it is waited for, and copied after it ended.
      // Where others write too, theirs keep coming, so only those from before the drop count.
      const goneAt = performance.now();
      await this.untilEveryReplica({
        what: `no write of ${user} from before runs`,
        from: "system.processes",
        counted: `user = {user:String} AND query_kind NOT IN ('Select', 'Show', 'Describe')
          AND elapsed >= {sinceGone:Float64}`,
        params: () => ({
          user,
          sinceGone: hasOthers ? Math.max(0, performance.now() - goneAt) / 1_000 : 0,
        }),
        accepts: (found) => found === 0,
        timeoutMs: left(),
      });
    } catch (error) {
      throw error instanceof MoveServerNotClosedError
        ? error
        : new MoveServerNotClosedError(messageOf(error));
    }
    await this.assertRefused({ name });
  }

  async dropAll(): Promise<void> {
    const { server, label } = this.options;
    const roles = await rowsOfReplicas<{ name: string }>({
      client: server.client,
      query: `SELECT DISTINCT name FROM ${server.everywhere("system.roles")}
        WHERE startsWith(name, {prefix:String}) ORDER BY name`,
      params: { prefix: MOVE_NAME_PREFIX },
    });
    for (const { name } of roles) {
      if (!isMoveNameOf({ label, name })) continue;
      await server.client.command({ query: `DROP ROLE IF EXISTS ${quoted({ identifier: name })}` });
    }
  }

  private tables(): string {
    return `${quoted({ identifier: this.options.server.database })}.*`;
  }

  private async grantTo({ role }: { role: string }): Promise<void> {
    await this.options.server.client.command({
      query: `GRANT ${MANAGED_APP_WRITE_RIGHTS.join(", ")} ON ${this.tables()} TO ${quoted({ identifier: role })}`,
    });
  }

  /** Waits until every replica lists all of the write rights of a role, or none of them. */
  private untilRights({
    role,
    hold,
    timeoutMs,
  }: {
    role: string;
    hold: boolean;
    timeoutMs: number;
  }): Promise<void> {
    const wanted = hold ? MANAGED_APP_WRITE_RIGHTS.length : 0;
    return this.untilEveryReplica({
      what: `${role} ${hold ? "may" : "may not"} write`,
      from: "system.grants",
      counted: "role_name = {role:String} AND has({rights:Array(String)}, toString(access_type))",
      params: { role, rights: [...MANAGED_APP_WRITE_RIGHTS] },
      accepts: (found) => found === wanted,
      timeoutMs,
    });
  }

  /** Each replica answers from its own memory, which is what it decides a write with. */
  private async untilEveryReplica({
    what,
    from,
    counted,
    params,
    accepts,
    timeoutMs,
  }: {
    what: string;
    from: string;
    counted: string;
    /** Asked again for each look where they depend on the time. */
    params: Record<string, unknown> | (() => Record<string, unknown>);
    accepts: (found: number) => boolean;
    timeoutMs: number;
  }): Promise<void> {
    const { server } = this.options;
    const deadline = performance.now() + timeoutMs;
    for (;;) {
      const now = typeof params === "function" ? params() : params;
      const counts = await server.countPerReplica({ from, counted, params: now });
      if (counts.length === server.replicas && counts.every(({ found }) => accepts(found))) return;
      if (performance.now() > deadline) {
        const said = counts.map(({ replica, found }) => `${replica} ${found}`).join(", ");
        throw new MoveServerNotClosedError(
          `not every one of ${server.replicas} replicas says that ${what}: ${said}`,
        );
      }
      await pause(POLL_MS);
    }
  }

  private async assertRefused({ name }: { name: string }): Promise<void> {
    const { server, app } = this.options;
    const [table = "event_log"] = await server.tables();
    const attempts = await Promise.allSettled(
      Array.from({ length: REFUSALS }, () =>
        app.command({
          query: `INSERT INTO ${server.named(table)} SELECT * FROM ${server.named(table)} WHERE 0`,
          role: name,
        }),
      ),
    );
    const isRefused = attempts.every(
      (attempt) =>
        attempt.status === "rejected" && isMoveFenceRefusal({ error: attempt.reason, name }),
    );
    if (!isRefused) throw new MoveServerNotClosedError(`a write as ${name} was not refused`);
  }
}
