/**
 * The PostgreSQL login of a managed ClickHouse: a named collection the upgrade writes, since a
 * managed service mounts no config file, and proves on every replica before a table reads it.
 * @see specs/private-dataplane/clickhouse-managed-server.feature
 */
import { nowInstant } from "@langwatch/time";

import type {
  LangWatchQLProvisioningRepository,
  LwqlPostgresCredentials,
  LwqlPostgresLoginSource,
} from "../../../repositories/langwatch-ql-provisioning.repository.ts";
import { LangWatchQLAccessModelDefinitionService } from "../../../services/langwatch-ql-access-model-definition.service.ts";

const accessModelDefinition = LangWatchQLAccessModelDefinitionService.create();

/**
 * `absent`: none set and none held. `refused`: tried, not accepted. `roleless`: it works, without
 * the role its rows need. `unwritten`: the server's own configuration holds the collection, which
 * no statement changes. `unproven`: not on each replica.
 */
export type LwqlManagedPostgresLoginGap =
  | "absent"
  | "refused"
  | "roleless"
  | "unwritten"
  | "unproven";

/** One server's collection, the login to hold in it, and the cluster that reaches each replica. */
export interface ManagedPostgresLoginTarget {
  readonly repository: Pick<
    LangWatchQLProvisioningRepository,
    "readPostgresLogin" | "runStatements"
  >;
  readonly collection: string;
  /** Undefined keeps what the server holds. */
  readonly login: LwqlPostgresCredentials | undefined;
  /** The PostgreSQL role whose direct members read this server's rows; any other reads none. */
  readonly role: string;
  /** Undefined on a server of one replica. */
  readonly cluster: string | undefined;
}

/** A managed server that cannot read LangWatch's PostgreSQL yet: its tables are not written. */
export class LwqlManagedPostgresLoginError extends Error {
  readonly gap: LwqlManagedPostgresLoginGap;
  readonly collection: string;
  readonly role: string;

  constructor({
    gap,
    target: { collection, role },
    cause,
  }: {
    gap: LwqlManagedPostgresLoginGap;
    target: Pick<ManagedPostgresLoginTarget, "collection" | "role">;
    cause: unknown;
  }) {
    super(`the PostgreSQL login of the managed server is ${gap}: ${collection}`, { cause });
    this.name = "LwqlManagedPostgresLoginError";
    this.gap = gap;
    this.collection = collection;
    this.role = role;
  }
}

/** Why one read through the login did not do; `busy` is its connection limit, which passes. */
interface Refusal {
  readonly kind: "busy" | "failed" | "roleless";
  readonly cause: unknown;
}

/** How long a login at its connection limit, or a late replica, is asked again. */
const RETRY_MS = 20_000;
const RETRY_INTERVAL_MS = 250;

export class LangWatchQLManagedPostgresLoginService {
  static create({
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now = () => nowInstant().epochMilliseconds,
  }: {
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
  } = {}): LangWatchQLManagedPostgresLoginService {
    return new LangWatchQLManagedPostgresLoginService(sleep, now);
  }

  private constructor(
    private readonly sleep: (ms: number) => Promise<void>,
    private readonly now: () => number,
  ) {}

  /** Tries the login on every replica, or the one the server holds, and writes nothing. */
  async assertAccepted(target: ManagedPostgresLoginTarget): Promise<void> {
    const { login, collection } = target;
    const refusal = await this.refusalInTime({
      ask: () =>
        findRefusal({
          target,
          source: login === undefined ? { collection } : { credentials: login },
        }),
      passes: ({ kind }) => kind === "busy",
    });
    if (refusal === undefined) return;
    const { kind, cause } = refusal;
    const unusable = login === undefined ? "absent" : "refused";
    throw new LwqlManagedPostgresLoginError({
      gap: kind === "roleless" ? kind : unusable,
      target,
      cause,
    });
  }

  /**
   * Writes the login where one is given, then reads through it until every replica answers with
   * it. The trial accepted this login, so a refusal here is a replica that has yet to take it.
   */
  async install(target: ManagedPostgresLoginTarget): Promise<void> {
    const { repository, collection, login } = target;
    if (login === undefined) return;
    const namedCollection = { collection, ...login };
    const statements = accessModelDefinition.renderNamedCollectionDdl({ namedCollection });
    const { skipped } = await repository.runStatements({ statements, failureLevel: "error" });
    if (skipped.length > 0) {
      const cause = new Error("the collection is defined in the server's configuration");
      throw new LwqlManagedPostgresLoginError({ gap: "unwritten", target, cause });
    }
    const refusal = await this.refusalInTime({
      ask: () => findRefusal({ target, source: { collection } }),
      passes: () => true,
    });
    if (refusal === undefined) return;
    throw new LwqlManagedPostgresLoginError({ gap: "unproven", target, cause: refusal.cause });
  }

  /** Asks again while the refusal is one that passes and time is left; the last one, or none. */
  private async refusalInTime({
    ask,
    passes,
  }: {
    ask: () => Promise<Refusal | undefined>;
    passes: (refusal: Refusal) => boolean;
  }): Promise<Refusal | undefined> {
    const lastPause = this.now() + RETRY_MS - RETRY_INTERVAL_MS;
    let refusal = await ask();
    while (refusal !== undefined && passes(refusal) && this.now() <= lastPause) {
      await this.sleep(RETRY_INTERVAL_MS);
      refusal = await ask();
    }
    return refusal;
  }
}

/**
 * One read of the scoped project keys through the login, on every replica. A login that is no
 * direct member of the role reads without an error and gets no row, so its membership is read too.
 */
async function findRefusal({
  target: { repository, login, role, cluster },
  source,
}: {
  target: ManagedPostgresLoginTarget;
  source: LwqlPostgresLoginSource;
}): Promise<Refusal | undefined> {
  try {
    const member = login?.user;
    const read = await repository.readPostgresLogin({ source, role, member, cluster });
    if (read.kind === "busy") return read;
    if (read.members >= read.replicas) return undefined;
    const cause = new Error(`${read.members} of ${read.replicas} replicas read as a member`);
    return { kind: "roleless", cause };
  } catch (cause) {
    return { kind: "failed", cause };
  }
}
