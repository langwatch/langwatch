/** A managed ClickHouse's own copy of its PostgreSQL key rows, written as the route's user. */
export abstract class LwqlLocalKeyMapRepository {
  /** Copies the named projects' rows; one PostgreSQL does not show copies nothing. */
  abstract copyProjects(input: { database: string; projectIds: readonly string[] }): Promise<void>;
  /**
   * Makes the copy equal to what PostgreSQL shows this server: copies each row that is missing or
   * has another key, and removes the rows of projects that are gone. A PostgreSQL it cannot read
   * throws and removes nothing.
   */
  abstract reconcile(input: { database: string }): Promise<{ removed: number }>;
}

/** One run on a server with a local key map, sent again once its projects' rows are copied. */
export interface LwqlLocalKeyMapRun<T> {
  readonly organizationId: string;
  /** The route URL, whose user writes the copy. */
  readonly url: string;
  readonly database: string;
  readonly projectIds: readonly string[];
  readonly send: () => Promise<T>;
  /** Whether a refusal says that the key map does not cover the run. */
  readonly isUncovered: (error: unknown) => boolean;
}

/** What the router needs of the local key map: a run that finds a row missing gets it copied. */
export interface LwqlLocalKeyMapRuns {
  run<T>(input: LwqlLocalKeyMapRun<T>): Promise<T>;
}
