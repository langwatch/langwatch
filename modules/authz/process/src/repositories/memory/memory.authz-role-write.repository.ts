import { type AuthzRoleWrite, AuthzRoleWriteRepository } from "../authz-role-write.repository.ts";

/** The role writes a process without Redis keeps, whose queue also ends with it. */
export class MemoryAuthzRoleWriteRepository extends AuthzRoleWriteRepository {
  readonly #writes = new Map<string, AuthzRoleWrite>();

  static create(): MemoryAuthzRoleWriteRepository {
    return new MemoryAuthzRoleWriteRepository();
  }

  async record({ writes }: { writes: readonly AuthzRoleWrite[] }): Promise<void> {
    for (const write of writes) this.#writes.set(keyOf(write), write);
  }

  async findByRole({
    organizationId,
    roleId,
  }: {
    organizationId: string;
    roleId: string;
  }): Promise<AuthzRoleWrite[]> {
    return [...this.#writes.values()].filter(
      (write) => write.organizationId === organizationId && write.roleId === roleId,
    );
  }

  async delete({ writes }: { writes: readonly AuthzRoleWrite[] }): Promise<void> {
    for (const write of writes) this.#writes.delete(keyOf(write));
  }
}

function keyOf({ organizationId, roleId, kind, id, occurredAtMs }: AuthzRoleWrite): string {
  return JSON.stringify([organizationId, roleId, kind, id, occurredAtMs]);
}
