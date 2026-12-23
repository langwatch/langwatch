import { AuthzMemoryStore } from "../../../repositories/memory/authz-memory.store.ts";
import { MemoryAuthzBraidLockRepository } from "../../../repositories/memory/memory.authz-braid-lock.repository.ts";
import { MemoryAuthzLedgerReadRepository } from "../../../repositories/memory/memory.authz-ledger-read.repository.ts";
import { MemoryAuthzRoleWriteRepository } from "../../../repositories/memory/memory.authz-role-write.repository.ts";
import { AuthzRoleWritesService } from "../../authz-role-writes.service.ts";

/** The real service over memory rows, for a suite whose subject is not the role's holders. */
export function roleWritesOver(
  memory: AuthzMemoryStore = AuthzMemoryStore.create(),
): AuthzRoleWritesService {
  return AuthzRoleWritesService.create({
    locks: MemoryAuthzBraidLockRepository.create(),
    writes: MemoryAuthzRoleWriteRepository.create(),
    reads: MemoryAuthzLedgerReadRepository.create({ memory }),
  });
}
