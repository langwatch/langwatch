/**
 * An edit or a delete of a role lands after the definition it replaces, whatever the writing
 * server's clock reads: the fold keeps a role's later business time and drops the rest. The real
 * adapter, commands and projection run over the memory repositories.
 * @see specs/rbac/authz-grants.feature
 */
import type { LedgerActor } from "@langwatch/authorization";
import type { DefineRoleCommandData, DeleteRoleCommandData } from "@langwatch/authz-contract";
import { createTenantId } from "@langwatch/eventing";
import { describe, expect, it } from "vitest";

import { AuthzMemoryStore } from "../../repositories/memory/authz-memory.store.ts";
import { MemoryAuthzGrantProjectionRepository } from "../../repositories/memory/memory.authz-grant-projection.repository.ts";
import { MemoryAuthzLedgerReadRepository } from "../../repositories/memory/memory.authz-ledger-read.repository.ts";
import { MemoryAuthzMembershipStampRepository } from "../../repositories/memory/memory.authz-membership-stamp.repository.ts";
import { MemoryAuthzRevocationRepository } from "../../repositories/memory/memory.authz-revocation.repository.ts";
import { MemoryAuthzEpochRepository } from "../../repositories/memory/memory.authz.repositories.ts";
import {
  AuthzGrantsCommandDispatcher,
  type AuthzGrantsCommandSenders,
} from "../../services/authz-grants-command-dispatcher.service.ts";
import { DefineRoleCommand, DeleteRoleCommand } from "../authz-grant.commands.ts";
import { AuthzGrantProjection } from "../authz-grant.projection.ts";
import { EventingAuthzLedgerAdapter } from "../authz-grant.store.ts";

const ACTOR: LedgerActor = { type: "user", id: "user_admin" };
const T0 = Date.parse("2026-11-01T00:00:00.000Z");
const ROLE = {
  organizationId: "org_role_edits",
  roleId: "role_reviewer",
  name: "Reviewer",
  kind: "custom" as const,
  actor: ACTOR,
};

/** Folds each role command as it is sent, or `behind` the next one. */
class FoldingDispatcher extends AuthzGrantsCommandDispatcher {
  behind = false;
  private readonly waiting: Parameters<AuthzGrantProjection["map"]>[0][] = [];

  constructor(private readonly projection: AuthzGrantProjection) {
    super();
  }

  private async fold(events: readonly Parameters<AuthzGrantProjection["map"]>[0][]) {
    this.waiting.push(...events);
    if (this.behind) return;
    for (const event of this.waiting.splice(0)) {
      await this.projection.store.append(this.projection.map(event), {} as never);
    }
  }

  async commands(): Promise<{ commands: AuthzGrantsCommandSenders }> {
    const unused = { send: async () => Promise.reject(new Error("not used by this test")) };
    return {
      commands: {
        attachGrant: unused,
        changeGrantRole: unused,
        revokeGrant: unused,
        changeRolePermissions: unused,
        defineRole: {
          send: (data: DefineRoleCommandData) =>
            this.fold(
              new DefineRoleCommand().handle({
                tenantId: createTenantId(data.tenantId),
                data,
              } as never),
            ),
        },
        deleteRole: {
          send: (data: DeleteRoleCommandData) =>
            this.fold(
              new DeleteRoleCommand().handle({
                tenantId: createTenantId(data.tenantId),
                data,
              } as never),
            ),
        },
      },
    };
  }
}

/** A ledger whose clock reads each of `clock` in turn, then stays on the last. */
function ledgerWithClock(...clock: number[]) {
  const memory = AuthzMemoryStore.create();
  const dispatcher = new FoldingDispatcher(
    AuthzGrantProjection.create(MemoryAuthzGrantProjectionRepository.create({ memory })),
  );
  const ledger = EventingAuthzLedgerAdapter.create({
    reads: MemoryAuthzLedgerReadRepository.create({ memory }),
    dispatcher,
    lineage: { findProjectLineage: async () => null },
    epoch: MemoryAuthzEpochRepository.create({ memory }),
    revocation: MemoryAuthzRevocationRepository.create({ memory }),
    membershipStamps: MemoryAuthzMembershipStampRepository.create({ memory }),
    now: () => (clock.length > 1 ? clock.shift()! : clock[0]!),
    poll: { intervalMs: 1, timeoutMs: 5 },
  });
  return { ledger, memory, dispatcher };
}

describe.each([
  { clock: "in the millisecond of the last write", later: T0 },
  { clock: "on a server whose clock runs 5 ms behind", later: T0 - 5 },
])("given a stored role and a write $clock", ({ later }) => {
  describe("when the role is edited", () => {
    /** @scenario "A role edited in the millisecond it was last written keeps the edit" */
    it("stores and confirms every edit", async () => {
      const { ledger, memory } = ledgerWithClock(T0, later);
      await ledger.defineRole({ ...ROLE, permissions: ["traces:view"] });

      await ledger.defineRole({ ...ROLE, permissions: ["datasets:view"] });
      await ledger.defineRole({ ...ROLE, permissions: ["annotations:view"] });

      expect(memory.roleHeads[0]?.permissions).toEqual(["annotations:view"]);
    });
  });

  describe("when the role is edited and then deleted", () => {
    /** @scenario "A role deleted in the millisecond it was last written is deleted" */
    it("deletes the role", async () => {
      const { ledger, memory } = ledgerWithClock(T0, later);
      await ledger.defineRole({ ...ROLE, permissions: ["traces:view"] });
      await ledger.defineRole({ ...ROLE, permissions: ["datasets:view"] });

      await ledger.deleteRole({
        organizationId: ROLE.organizationId,
        roleId: ROLE.roleId,
        actor: ACTOR,
      });

      expect(memory.roleHeads[0]?.deletedAt).not.toBeNull();
    });
  });
});

describe("given a stored role saved again as it is, on a server whose clock runs behind", () => {
  describe("when it is edited a millisecond after its stored time, before the save folds", () => {
    /** @scenario "A save that changes nothing never costs the edit after it" */
    it("stores and confirms the edit", async () => {
      const { ledger, memory, dispatcher } = ledgerWithClock(T0, T0 - 5, T0 + 1);
      await ledger.defineRole({ ...ROLE, permissions: ["traces:view"] });
      dispatcher.behind = true;
      await ledger.defineRole({ ...ROLE, permissions: ["traces:view"] });
      dispatcher.behind = false;

      await ledger.defineRole({ ...ROLE, permissions: ["datasets:view"] });

      expect(memory.roleHeads[0]?.permissions).toEqual(["datasets:view"]);
    });
  });
});
