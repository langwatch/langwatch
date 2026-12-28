/**
 * The PostgreSQL login of a managed ClickHouse: a named collection the upgrade writes, since a
 * managed service mounts no config file, and proves on every replica before a table reads it.
 * @see specs/private-dataplane/clickhouse-managed-server.feature
 */
import type {
  LangWatchQLProvisioningRepository,
  LwqlPostgresCredentials,
} from "../../../repositories/langwatch-ql-provisioning.repository.ts";
import { LangWatchQLAccessModelDefinitionService } from "../../../services/langwatch-ql-access-model-definition.service.ts";
import { LWQL_PROJECT_KEYS_VIEW, LWQL_SCOPED_SCHEMA } from "../rules/lwql-scoped-view.rules.ts";

const accessModelDefinition = LangWatchQLAccessModelDefinitionService.create();

/**
 * `absent`: none set and none held. `refused`: tried, not accepted. `unwritten`: the server's own
 * configuration holds the collection, which no statement changes. `unproven`: not on each replica.
 */
export type LwqlManagedPostgresLoginGap = "absent" | "refused" | "unwritten" | "unproven";

/** A managed server that cannot read LangWatch's PostgreSQL yet: its tables are not written. */
export class LwqlManagedPostgresLoginError extends Error {
  readonly gap: LwqlManagedPostgresLoginGap;
  readonly collection: string;

  constructor({
    gap,
    collection,
    cause,
  }: {
    gap: LwqlManagedPostgresLoginGap;
    collection: string;
    cause: unknown;
  }) {
    super(`the PostgreSQL login of the managed server is ${gap}: ${collection}`, { cause });
    this.name = "LwqlManagedPostgresLoginError";
    this.gap = gap;
    this.collection = collection;
  }
}

/** One server's collection, the login to hold in it, and the cluster that reaches each replica. */
export interface ManagedPostgresLoginTarget {
  readonly repository: Pick<
    LangWatchQLProvisioningRepository,
    "probePostgresCollection" | "probePostgresCredentials" | "runStatements"
  >;
  readonly collection: string;
  /** Undefined keeps what the server holds. */
  readonly login: LwqlPostgresCredentials | undefined;
  /** Undefined on a server of one replica. */
  readonly cluster: string | undefined;
}

const ATTEMPTS = 20;
const ATTEMPT_INTERVAL_MS = 250;

/** The scoped project keys: every private login may read them, and every query needs them. */
const PROVEN_VIEW = { relation: LWQL_PROJECT_KEYS_VIEW, schema: LWQL_SCOPED_SCHEMA } as const;

export class LangWatchQLManagedPostgresLoginService {
  static create({
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  }: {
    sleep?: (ms: number) => Promise<void>;
  } = {}): LangWatchQLManagedPostgresLoginService {
    return new LangWatchQLManagedPostgresLoginService(sleep);
  }

  private constructor(private readonly sleep: (ms: number) => Promise<void>) {}

  /** Tries the login on every replica, or the one the server holds, and writes nothing. */
  async assertAccepted({
    repository,
    collection,
    login,
    cluster,
  }: ManagedPostgresLoginTarget): Promise<void> {
    const probe = () =>
      login === undefined
        ? repository.probePostgresCollection({ ...PROVEN_VIEW, collection, cluster })
        : repository.probePostgresCredentials({ ...PROVEN_VIEW, credentials: login, cluster });
    const gap = login === undefined ? "absent" : "refused";
    await this.prove({ probe, gap, collection });
  }

  /** Writes the login where one is given, then reads through it until every replica answers. */
  async install({
    repository,
    collection,
    login,
    cluster,
  }: ManagedPostgresLoginTarget): Promise<void> {
    if (login !== undefined) {
      const namedCollection = { collection, ...login };
      const statements = accessModelDefinition.renderNamedCollectionDdl({ namedCollection });
      const { skipped } = await repository.runStatements({ statements, failureLevel: "error" });
      if (skipped.length > 0) {
        const cause = new Error("the collection is defined in the server's configuration");
        throw new LwqlManagedPostgresLoginError({ gap: "unwritten", collection, cause });
      }
    }
    const probe = () => repository.probePostgresCollection({ ...PROVEN_VIEW, collection, cluster });
    await this.prove({ probe, gap: "unproven", collection });
  }

  /** Retried: a login at its connection limit is refused for a moment, and a replica can lag. */
  private async prove({
    probe,
    gap,
    collection,
  }: {
    probe: () => Promise<unknown>;
    gap: LwqlManagedPostgresLoginGap;
    collection: string;
  }): Promise<void> {
    let cause: unknown;
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      if (attempt > 0) await this.sleep(ATTEMPT_INTERVAL_MS);
      try {
        await probe();
        return;
      } catch (error) {
        cause = error;
      }
    }
    throw new LwqlManagedPostgresLoginError({ gap, collection, cause });
  }
}
