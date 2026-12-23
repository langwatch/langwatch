/**
 * Acme's grants ledger as several processes write to it: the real services over one set of memory
 * rows, a projection the test can hold back, and a step it can put behind any read of the holders.
 */
import type { LedgerActor } from "@langwatch/authorization";
import { createTenantId } from "@langwatch/eventing";
import { Temporal } from "@langwatch/time";

import { repositoriesOver } from "../../../app/__tests__/authz-braid-world.fixture.ts";
import {
  AttachGrantCommand,
  ChangeGrantRoleCommand,
  ChangeRolePermissionsCommand,
  DefineRoleCommand,
  DeleteRoleCommand,
  RevokeGrantCommand,
} from "../../../eventing/authz-grant.commands.ts";
import { AuthzGrantProjection } from "../../../eventing/authz-grant.projection.ts";
import { EventingAuthzLedgerAdapter } from "../../../eventing/authz-grant.store.ts";
import { EventingAuthzGrantRepository } from "../../../repositories/eventing/eventing.authz-grant.repository.ts";
import { AuthzMemoryStore } from "../../../repositories/memory/authz-memory.store.ts";
import { MemoryAuthzGrantProjectionRepository } from "../../../repositories/memory/memory.authz-grant-projection.repository.ts";
import {
  AuthzGrantsCommandDispatcher,
  type AuthzGrantsCommandSenders,
} from "../../authz-grants-command-dispatcher.service.ts";
import { AuthzGrantsService } from "../../authz-grants.service.ts";
import { AuthzRoleWritesService } from "../../authz-role-writes.service.ts";
import { permissiveGrantGuards } from "./grant-guards.stub.ts";

export const ORG = "org_acme";
export const TEAM = "team_shop";
export const VERA = "user_vera";
export const GROUP = "group_support";
export const KEY = "key_reporting";
/** The role under test, and another one Vera holds for the doors that swap it. */
export const ROLE = "role_support";
export const READER = "role_reader";
export const READER_GRANT = "grant_reader";
export const ADAM: LedgerActor = { type: "user", id: "user_adam" };
export const RIGHT = "personalProjects:view";

const HANDLERS = {
  attachGrant: new AttachGrantCommand(),
  changeGrantRole: new ChangeGrantRoleCommand(),
  revokeGrant: new RevokeGrantCommand(),
  defineRole: new DefineRoleCommand(),
  changeRolePermissions: new ChangeRolePermissionsCommand(),
  deleteRole: new DeleteRoleCommand(),
};
type Verb = keyof typeof HANDLERS;
type HoldersRead = "findGrantHeads" | "findLiveGrantIds";

export async function roleWritesWorld({ permissions }: { permissions: string[] }) {
  const memory = AuthzMemoryStore.create();
  const repositories = repositoriesOver(memory);
  // Every write's business time. It stands still until a test moves it, so no order is by chance.
  let nowMs = 1_700_000_000_000;
  const at = Temporal.Instant.fromEpochMilliseconds(nowMs);
  memory.organizations.set(ORG, { name: "Acme", createdAt: at });
  memory.teams.push({
    id: TEAM,
    organizationId: ORG,
    name: "Shop",
    isPersonal: false,
    ownerUserId: null,
  });
  memory.memberships.set(memory.membershipKey(ORG, VERA), {
    role: "MEMBER",
    disabled: false,
    membershipStamp: "stamp_vera",
    pendingSsoGrantId: null,
    createdAt: at,
  });
  memory.groups.push({
    id: GROUP,
    organizationId: ORG,
    name: "Support",
    slug: GROUP,
    scimSource: null,
  });
  memory.apiKeys.push({
    id: KEY,
    name: "Reporting",
    organizationId: ORG,
    userId: null,
    revokedAt: null,
  });

  const holders = () =>
    memory.grants
      .filter((row) => row.revokedAt === null && row.roleKey === `custom:${ROLE}`)
      .map((row) => row.principalId);
  const store = MemoryAuthzGrantProjectionRepository.create({ memory });
  const projection = AuthzGrantProjection.create(store);
  const waiting: (() => Promise<void>)[] = [];
  const stalled = new Map<Verb, Promise<void>>();
  const holdersAtSave: (string | null)[][] = [];
  let isHeld = false;
  let step: { behind: HoldersRead; run: () => Promise<void> } | undefined;

  const send = async (verb: Verb, data: { organizationId: string }) => {
    if (verb === "defineRole") holdersAtSave.push(holders());
    await stalled.get(verb);
    const command = { tenantId: createTenantId(data.organizationId), data };
    for (const event of HANDLERS[verb].handle(command as never)) {
      const land = () => store.append(projection.map(event));
      if (isHeld) waiting.push(land);
      else await land();
    }
  };
  class QueueDispatcher extends AuthzGrantsCommandDispatcher {
    async commands(): Promise<{ commands: AuthzGrantsCommandSenders }> {
      return {
        commands: {
          attachGrant: { send: (data) => send("attachGrant", data) },
          changeGrantRole: { send: (data) => send("changeGrantRole", data) },
          revokeGrant: { send: (data) => send("revokeGrant", data) },
          defineRole: { send: (data) => send("defineRole", data) },
          changeRolePermissions: { send: (data) => send("changeRolePermissions", data) },
          deleteRole: { send: (data) => send("deleteRole", data) },
        },
      };
    }
  }

  /** Answers as the rows were, and only then runs the step: what it does, this read missed. */
  const reads = repositories.ledgerReads;
  const runStep = async (read: HoldersRead) => {
    if (step?.behind !== read) return;
    const { run } = step;
    step = undefined;
    await run();
  };
  const findGrantHeads = reads.findGrantHeads.bind(reads);
  reads.findGrantHeads = async (input) => {
    const answer = await findGrantHeads(input);
    await runStep("findGrantHeads");
    return answer;
  };
  const findLiveGrantIds = reads.findLiveGrantIds.bind(reads);
  reads.findLiveGrantIds = async (input) => {
    const answer = await findLiveGrantIds(input);
    await runStep("findLiveGrantIds");
    return answer;
  };

  /** One process's own services; the rows, the lock and the queue are everybody's. */
  const startProcess = (): AuthzGrantsService => {
    const roleWrites = AuthzRoleWritesService.create({
      locks: repositories.braidLocks,
      writes: repositories.roleWrites,
      reads,
    });
    const ledger = EventingAuthzLedgerAdapter.create({
      reads,
      lineage: repositories.read,
      dispatcher: new QueueDispatcher(),
      epoch: repositories.epoch,
      revocation: repositories.revocation,
      membershipStamps: repositories.membershipStamps,
      roleWrites,
      now: () => nowMs,
      poll: { intervalMs: 1, timeoutMs: 5 },
    });
    let minted = 0;
    return AuthzGrantsService.create({
      repository: EventingAuthzGrantRepository.create({
        reads,
        lineage: repositories.read,
        writer: ledger,
      }),
      epoch: repositories.epoch,
      newBindingId: () => `grant_minted_${++minted}`,
      ledger,
      bindings: repositories.bindings,
      permissions: permissiveGrantGuards,
      roleWrites,
      policies: repositories.organizationPolicies,
    });
  };

  const editing = startProcess();
  /** Adam saves the role with these permissions, on a process that gives nobody anything. */
  const save = (wanted: string[], { roleId = ROLE, name = "Support" } = {}) =>
    editing.defineRole({
      organizationId: ORG,
      roleId,
      name,
      permissions: wanted,
      kind: "custom",
      actor: ADAM,
    });
  await save(permissions);
  await save(["traces:view"], { roleId: READER, name: "Reader" });
  holdersAtSave.length = 0;
  // A save in the very millisecond of the one before loses to it.
  nowMs += 1;

  return {
    memory,
    repositories,
    save,
    giving: startProcess(),
    holders,
    /** Who held the role at the moment each save of a role was sent. */
    holdersAtSave,
    rolePermissions: () => memory.roleHeads.find(({ id }) => id === ROLE)?.permissions,
    advance: (ms: number) => void (nowMs += ms),
    /** From now on what is sent waits in the queue. */
    hold: () => void (isHeld = true),
    /** What is sent from now on lands at once; what waits still does. */
    unhold: () => void (isHeld = false),
    waiting: () => waiting.length,
    landNext: async () => waiting.shift()?.(),
    /** A command of this kind is not taken by the queue until the answer is called. */
    stall: (verb: Verb): (() => void) => {
      let release = () => {};
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      stalled.set(verb, released);
      return () => release();
    },
    behindRead: (behind: HoldersRead, run: () => Promise<void>) => void (step = { behind, run }),
  };
}
