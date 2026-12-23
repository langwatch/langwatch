/** One gift or edit of a custom role, recorded before its command is sent (ADR-272). */
export type AuthzRoleWrite = Readonly<{
  organizationId: string;
  roleId: string;
  /** A swap gives the role to a grant that stands already; a give makes the grant. */
  kind: "give" | "swap" | "edit";
  /** The head the write lands on: the grant's id for a give or a swap, the role's for an edit. */
  id: string;
  occurredAtMs: number;
}>;

/**
 * The role writes no process has seen land yet. A command waits in a queue before its event is in
 * the log, so neither the log nor the projection can say that one is on its way; this can.
 */
export abstract class AuthzRoleWriteRepository {
  /** Records the writes; the same write recorded twice is one. */
  abstract record(input: { writes: readonly AuthzRoleWrite[] }): Promise<void>;

  abstract findByRole(input: { organizationId: string; roleId: string }): Promise<AuthzRoleWrite[]>;

  abstract delete(input: { writes: readonly AuthzRoleWrite[] }): Promise<void>;
}
