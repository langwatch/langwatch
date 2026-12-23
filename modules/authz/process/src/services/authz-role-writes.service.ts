/**
 * Giving a custom role and editing one, each run with no other such write of that role beside it
 * (ADR-272). Whoever holds the lock also sees every write sent before it that has not landed.
 */
import { GrantValidationError } from "@langwatch/authz-contract";
import { createLogger } from "@langwatch/observability";

import type { AuthzBraidLockRepository } from "../repositories/authz-braid-lock.repository.ts";
import type {
  AuthzLedgerReadRepository,
  LedgerHead,
} from "../repositories/authz-ledger-read.repository.ts";
import type {
  AuthzRoleWrite,
  AuthzRoleWriteRepository,
} from "../repositories/authz-role-write.repository.ts";
import { carriesViewerRight, customRoleKey } from "../rules/viewer-right.rules.ts";

const logger = createLogger("langwatch:authz:role-writes");

type AuthzRoleWritesOptions = Readonly<{
  locks: Pick<AuthzBraidLockRepository, "withRoleLocks">;
  writes: AuthzRoleWriteRepository;
  reads: Pick<
    AuthzLedgerReadRepository,
    | "findGrantHeads"
    | "findRoleHeads"
    | "findLiveGrantIds"
    | "findLiveRole"
    | "findUnimportedBindingIds"
  >;
}>;

type RoleRef = Readonly<{ organizationId: string; roleId: string }>;
type StoredHead = LedgerHead & Readonly<{ roleKey?: string | null }>;
type RoleEdit = RoleRef & Readonly<{ permissions: readonly string[]; occurredAtMs: number }>;

export class AuthzRoleWritesService {
  static create(options: AuthzRoleWritesOptions): AuthzRoleWritesService {
    return new AuthzRoleWritesService(options);
  }

  private constructor(private readonly options: AuthzRoleWritesOptions) {}

  /**
   * Runs a write that gives these custom roles. It is refused while an edit that moves the right
   * is on its way, since who may give the role depends on what that edit leaves in it.
   */
  async whileGiving<T>({
    organizationId,
    roleIds,
    write,
  }: {
    organizationId: string;
    roleIds: readonly (string | null | undefined)[];
    write: () => Promise<T>;
  }): Promise<T> {
    const held = await this.withoutKeysOwn({
      organizationId,
      roleIds: roleIds.flatMap((roleId) => (roleId ? [roleId] : [])),
    });
    if (held.length === 0) return write();
    return this.options.locks.withRoleLocks({
      roleIds: held,
      write: async () => {
        for (const roleId of held) await this.assertNoEditOnItsWay({ organizationId, roleId });
        return write();
      },
    });
  }

  /** Runs an edit of a custom role: `admitEdit` decides inside it. */
  whileEditing<T>({ roleId, write }: { roleId: string; write: () => Promise<T> }): Promise<T> {
    return this.options.locks.withRoleLocks({ roleIds: [roleId], write });
  }

  /**
   * Refuses an edit that gives or takes the right to look inside personal projects while somebody
   * holds the role or is about to. Records one it lets through, and answers what it recorded.
   */
  async admitEdit(edit: RoleEdit): Promise<AuthzRoleWrite[]> {
    const { organizationId, roleId, permissions, occurredAtMs } = edit;
    const stored = await this.options.reads.findLiveRole({ roleId, organizationId });
    if (carriesViewerRight(stored?.permissions) === carriesViewerRight(permissions)) return [];
    await this.assertNobodyHolds({ organizationId, roleId });
    const writes: AuthzRoleWrite[] = [
      { organizationId, roleId, kind: "edit", id: roleId, occurredAtMs },
    ];
    await this.options.writes.record({ writes });
    return writes;
  }

  /** The legacy import states a role again from its old row: an edit, once the role is stored. */
  async restate({
    kind,
    send,
    ...edit
  }: RoleEdit & { kind: string; send: () => Promise<void> }): Promise<void> {
    const isStored = kind === "custom" && (await this.options.reads.findLiveRole(edit)) !== null;
    if (!isStored) return send();
    return this.whileEditing({
      roleId: edit.roleId,
      write: async () => {
        await this.admitEdit(edit);
        await send();
      },
    });
  }

  /**
   * Records gifts before their commands are sent, and answers what it recorded. `isSwap`: the
   * grant stands already, and only its role changes.
   */
  async recordGifts({
    organizationId,
    gifts,
    occurredAtMs,
  }: {
    organizationId: string;
    gifts: readonly { roleId: string; grantId: string; isSwap?: boolean }[];
    occurredAtMs: number;
  }): Promise<AuthzRoleWrite[]> {
    const shared = await this.withoutKeysOwn({
      organizationId,
      roleIds: gifts.map(({ roleId }) => roleId),
    });
    const writes = gifts
      .filter(({ roleId }) => shared.includes(roleId))
      .map(({ roleId, grantId, isSwap }): AuthzRoleWrite => ({
        organizationId,
        roleId,
        kind: isSwap ? "swap" : "give",
        id: grantId,
        occurredAtMs,
      }));
    if (writes.length > 0) await this.options.writes.record({ writes });
    return writes;
  }

  /** Forgets writes seen to have landed. One it fails to forget is settled by the next decision. */
  async forget(writes: readonly AuthzRoleWrite[]): Promise<void> {
    if (writes.length === 0) return;
    try {
      await this.options.writes.delete({ writes });
    } catch (error) {
      logger.warn({ error, writes: writes.length }, "landed role writes were not forgotten");
    }
  }

  private async assertNoEditOnItsWay(role: RoleRef): Promise<void> {
    if (!(await this.hasWriteOnItsWay({ ...role, kinds: ["edit"] }))) return;
    throw new GrantValidationError(
      "This role is still being changed, so it cannot be given yet. Try again in a moment.",
      { roleId: role.roleId },
    );
  }

  /** Reads in this order, so a gift that lands meanwhile is seen by one read or the next. */
  private async assertNobodyHolds({ organizationId, roleId }: RoleRef): Promise<void> {
    if (await this.hasWriteOnItsWay({ organizationId, roleId, kinds: ["give", "swap"] })) {
      throw new GrantValidationError(
        "A role on its way to somebody cannot gain or lose the right to look inside personal projects",
        { roleId },
      );
    }
    const { reads } = this.options;
    const unimported = await reads.findUnimportedBindingIds({
      organizationId,
      customRoleId: roleId,
    });
    const live = await reads.findLiveGrantIds({
      where: { organizationId, roleKey: customRoleKey(roleId) },
    });
    if (unimported.length === 0 && live.length === 0) return;
    throw new GrantValidationError(
      "A role somebody holds cannot gain or lose the right to look inside personal projects",
      { roleId },
    );
  }

  /** Whether a recorded write of these kinds has not landed; those that have are forgotten. */
  private async hasWriteOnItsWay({
    organizationId,
    roleId,
    kinds,
  }: RoleRef & Readonly<{ kinds: readonly AuthzRoleWrite["kind"][] }>): Promise<boolean> {
    const { reads, writes } = this.options;
    const recorded = (await writes.findByRole({ organizationId, roleId })).filter(({ kind }) =>
      kinds.includes(kind),
    );
    if (recorded.length === 0) return false;
    const heads: readonly StoredHead[] = kinds.includes("edit")
      ? await reads.findRoleHeads({ organizationId, roleIds: [roleId] })
      : await reads.findGrantHeads({ organizationId, grantIds: recorded.map(({ id }) => id) });
    const headById = new Map(heads.map((head) => [head.id, head]));
    const landed = recorded.filter((write) => hasLanded({ write, head: headById.get(write.id) }));
    await this.forget(landed);
    return landed.length < recorded.length;
  }

  /**
   * An API key's own role is never edited to hold the right, and one is made per key: no lock. A
   * role not stored yet is taken for a shared one.
   */
  private async withoutKeysOwn({
    organizationId,
    roleIds,
  }: {
    organizationId: string;
    roleIds: readonly string[];
  }): Promise<string[]> {
    if (roleIds.length === 0) return [];
    const named = [...new Set(roleIds)];
    const heads = await this.options.reads.findRoleHeads({ organizationId, roleIds: named });
    const keysOwn = new Set(heads.flatMap(({ id, kind }) => (kind === "custom" ? [] : [id])));
    return named.filter((roleId) => !keysOwn.has(roleId));
  }
}

/**
 * Whether the write is in its head, or can no longer change it. The projection skips a write older
 * than the head and never brings an ended one back. At the head's own time it skips a give and an
 * edit, but still applies a swap: only the role the grant carries tells whether that one is in.
 */
function hasLanded({
  write,
  head,
}: {
  write: AuthzRoleWrite;
  head: StoredHead | undefined;
}): boolean {
  if (!head) return false;
  if (head.isEnded) return true;
  const headMs = head.occurredAt.epochMilliseconds;
  if (write.kind === "swap" && headMs === write.occurredAtMs) {
    return head.roleKey === customRoleKey(write.roleId);
  }
  return headMs >= write.occurredAtMs;
}
