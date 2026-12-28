/** Refusals of an organization that is moving between ClickHouse servers. */

/**
 * A statement that waits until its organization's server is known. Nothing was stored, so the same
 * work runs again as it is: a planned wait for a queue or an outbox, never a failed attempt.
 */
export class ClickHouseWritesHeldError extends Error {
  readonly waiting = true;
  /** Long enough not to spin, short beside a switch of some seconds. */
  readonly retryAfterMs = 1_000;

  constructor(readonly organizationId: string) {
    super(`Statements of organisation "${organizationId}" wait until its server is known.`);
    this.name = "ClickHouseWritesHeldError";
  }
}

/** This process did not read in time which server serves the organization, so it guesses none. */
export class OrganizationMoveUnknownError extends Error {
  constructor(readonly organizationId: string) {
    super(
      `Cannot route ClickHouse statement: which server serves organisation "${organizationId}" ` +
        "has not been read from the database in time.",
    );
    this.name = "OrganizationMoveUnknownError";
  }
}
