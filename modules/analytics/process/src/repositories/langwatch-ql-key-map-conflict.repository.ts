/**
 * Organisations whose pushed key map holds a project of another organisation (ADR-200). A marker
 * refuses the organisation's runs until an operator clears it, and the next reconcile writes it
 * again while the foreign row is still on the server.
 * @see specs/lwql/isolation.feature
 */
export abstract class LwqlKeyMapConflictRepository {
  abstract mark(input: { organizationId: string }): Promise<void>;
  /** Removes the marker; a marker never set is not an error. */
  abstract clear(input: { organizationId: string }): Promise<void>;
  /** Every marked organisation, empty when there is none. */
  abstract findMarkedOrganizationIds(): Promise<string[]>;
}
