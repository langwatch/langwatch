/**
 * What closes one server for an organization's writes. A self-run server drops the database of
 * aliases they go through; a managed one has no alias tables and takes their rights away.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import { createHash } from "node:crypto";

import { isMoveNameOf, MOVE_NAME_PREFIX, moveNameOf } from "@langwatch/clickhouse-client";

import type { OrganizationMoveServer } from "./organization-move.server.ts";

/** What the organization's writes go through while a move is prepared, as Postgres records it. */
export interface MoveWay {
  readonly writeDatabase: string | null;
  readonly writeRole: string | null;
  readonly returnRole: string | null;
}

/** The label in the names of one organization's ways: a second one can have the same label. */
export function fenceLabelOf({
  label,
  organizationId,
}: {
  label: string;
  organizationId: string;
}): string {
  return `${label}_${createHash("sha256").update(organizationId).digest("hex").slice(0, 12)}`;
}

export interface MoveFence {
  /**
   * Whether the server itself refuses a write that goes around the move while the move runs.
   */
  readonly refusesDirectWrites: boolean;
  /**
   * Whether it goes on refusing them after the switch. A server that others write to opens again,
   * so a process that fell silent could then store rows there.
   */
  readonly staysClosed: boolean;
  /** Throws, before anything is copied, where a write could be lost or get past the fence. */
  assertReady(): Promise<void>;
  /** Makes the way of move `number` on every replica. */
  open(input: { number: number; timeoutMs: number }): Promise<MoveWay>;
  /** Refuses writes that go around the move, once every process follows it. */
  closeDirect(input: { timeoutMs: number }): Promise<void>;
  /** Throws where a write through the way was answered before its rows are stored. */
  assertStores(input: { way: MoveWay }): Promise<void>;
  /** Lets writes run that name no move, on a server the organization is served from. */
  openDirect(input: { timeoutMs: number }): Promise<void>;
  /** Closes the way; returns once every replica said so and a write through it was refused. */
  close(input: { way: MoveWay; timeoutMs: number }): Promise<void>;
  /** Drops the ways of every run of this move. */
  dropAll(): Promise<void>;
}

/** The fence of a self-run server: a database of aliases, which waits for its inserts to drop. */
export class AliasFence implements MoveFence {
  /** The organization shares its server and its user, so a direct write cannot be told apart. */
  readonly refusesDirectWrites = false;
  readonly staysClosed = false;

  private constructor(
    private readonly server: OrganizationMoveServer,
    private readonly label: string,
  ) {}

  static create({ server, label }: { server: OrganizationMoveServer; label: string }): AliasFence {
    return new AliasFence(server, label);
  }

  async assertReady(): Promise<void> {
    // Nothing to do: the writes of others on this server go around the way a move closes.
  }

  async open({ number, timeoutMs }: { number: number; timeoutMs: number }): Promise<MoveWay> {
    const name = moveNameOf({ label: this.label, number });
    await this.server.openWrites({ name, timeoutMs });
    return { writeDatabase: name, writeRole: null, returnRole: null };
  }

  async closeDirect(): Promise<void> {
    // Nothing to do: see `refusesDirectWrites`.
  }

  async assertStores({ way }: { way: MoveWay }): Promise<void> {
    if (way.writeDatabase === null) throw new Error("The move has no database to read about");
    await this.server.assertAnswersAfterStoring({ database: way.writeDatabase });
  }

  async openDirect(): Promise<void> {
    // Always open.
  }

  async close({ way, timeoutMs }: { way: MoveWay; timeoutMs: number }): Promise<void> {
    if (way.writeDatabase === null) throw new Error("The move has no database to close");
    await this.server.closeWrites({ name: way.writeDatabase, timeoutMs });
  }

  async dropAll(): Promise<void> {
    for (const name of await this.server.databasesStartingWith({ prefix: MOVE_NAME_PREFIX })) {
      if (!isMoveNameOf({ label: this.label, name })) continue;
      await this.server.drop({ name, timeoutMs: 60_000 });
    }
  }
}
