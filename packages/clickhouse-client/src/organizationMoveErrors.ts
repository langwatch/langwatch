/** Refusals of an organization that is moving between ClickHouse servers. */

/**
 * A write that waits for its organization's other server. Nothing was stored, so the same work
 * runs again as it is: a planned wait for a queue or an outbox, never a failed attempt.
 */
export class ClickHouseWritesHeldError extends Error {
  readonly waiting = true;
  /** Long enough not to spin, short beside a switch of some seconds. */
  readonly retryAfterMs = 1_000;

  constructor(readonly organizationId: string) {
    super(`Writes of organisation "${organizationId}" wait while it moves between servers.`);
    this.name = "ClickHouseWritesHeldError";
  }
}

/** This process has not read yet which server serves the organization, so it guesses none. */
export class OrganizationMoveUnknownError extends Error {
  constructor(readonly organizationId: string) {
    super(
      `Cannot route ClickHouse statement: which server serves organisation "${organizationId}" ` +
        "has not been read from the database yet.",
    );
    this.name = "OrganizationMoveUnknownError";
  }
}
