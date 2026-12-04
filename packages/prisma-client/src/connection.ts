import type { Logger } from "@langwatch/observability";
import type { PrismaPg } from "@prisma/adapter-pg";
import type { Pool } from "pg";

import type { PrismaConfiguration } from "./config.ts";
import { PrismaDriverAdapterService, type PrismaDriverAdapterFactory } from "./driver-adapter.ts";
import { type Prisma, PrismaClient } from "./generated/client.ts";
import { skipTenantCheck } from "./multi-tenancy-guard.ts";
import { OperatorReadGuard, type OperatorReadMint } from "./operator-read.ts";

/**
 * A short constant name per Prisma log level, used as the pino `msg` so a
 * filtered console reads the event kind without opening the line.
 */
const PRISMA_EVENT_MESSAGE: Record<Prisma.LogLevel, string> = {
  error: "prisma error",
  warn: "prisma warning",
  info: "prisma info",
  query: "prisma query",
};

/** Prisma's `query` level has no logger counterpart, so it lands as debug. */
function prismaLoggerLevel(level: Prisma.LogLevel): "error" | "warn" | "info" | "debug" {
  return level === "query" ? "debug" : level;
}

const SCHEMA_BEHIND_CODE = /\b(?:P2021|P2022|42P01|42703)\b/;
const SCHEMA_BEHIND_SUBJECT = /\b(?:table|column|relation)\b/i;

/** P2021/P2022, 42P01/42703 and Postgres wording: the schema is behind mid-upgrade, as expected. */
function isSchemaBehind(message: string): boolean {
  if (SCHEMA_BEHIND_CODE.test(message)) return true;
  return message.toLowerCase().includes("does not exist") && SCHEMA_BEHIND_SUBJECT.test(message);
}

const LOST_SERIALIZABLE_RACE = /\bP2034\b|write conflict or a deadlock|could not serialize access/i;

/** A lost SERIALIZABLE race: its caller retries it, or reports the failure that is final. */
function isLostSerializableRace(message: string): boolean {
  return LOST_SERIALIZABLE_RACE.test(message);
}

const UNIQUE_CONSTRAINT_RACE = /Unique constraint failed/i;
/** P2002 wording: a unique-constraint race. The event cannot tell whether the caller retried it. */
function isUniqueConstraintRace(message: string): boolean {
  return UNIQUE_CONSTRAINT_RACE.test(message);
}

/** An error event the process expects and handles, so it lands at warn rather than paging. */
function isExpectedError(message: string): boolean {
  return (
    isSchemaBehind(message) || isLostSerializableRace(message) || isUniqueConstraintRace(message)
  );
}

/** A query event carries `query` where a log event carries `message`. */
function prismaEventMessage(event: Prisma.LogEvent | Prisma.QueryEvent): string {
  return "query" in event ? event.query : event.message;
}

/** Forwards one Prisma client event to the process logger as one structured line. */
export function forwardPrismaEvent({
  logger,
  level,
  event,
}: {
  logger: Logger;
  level: Prisma.LogLevel;
  event: Prisma.LogEvent | Prisma.QueryEvent;
}): void {
  const message = prismaEventMessage(event);
  const loggerLevel =
    level === "error" && isExpectedError(message) ? "warn" : prismaLoggerLevel(level);
  logger[loggerLevel](
    { target: event.target, message, timestamp: event.timestamp },
    PRISMA_EVENT_MESSAGE[loggerLevel === "warn" ? "warn" : level],
  );
}

export interface PrismaQueryContext {
  model?: string | undefined;
  action: string;
  args: unknown;
}

export type PrismaQueryExecutor = (args: unknown) => Promise<unknown>;

/**
 * Tenancy policy port that prevents unguarded client construction.
 * Centralized here so all processes use the same rules.
 */
export abstract class PrismaQueryGuard {
  abstract execute(context: PrismaQueryContext, next: PrismaQueryExecutor): Promise<unknown>;
}

export interface PrismaClientFactoryInput {
  adapter: PrismaPg;
  log: Prisma.LogLevel[];
  logger: Logger;
}

export abstract class PrismaClientFactory {
  abstract create(input: PrismaClientFactoryInput): PrismaClient;
}

class GeneratedPrismaClientFactory extends PrismaClientFactory {
  create(input: PrismaClientFactoryInput): PrismaClient {
    const client = new PrismaClient({
      adapter: input.adapter,
      log: input.log.map((level) => ({ level, emit: "event" as const })),
    });
    for (const level of input.log) {
      client.$on(level, (event) => forwardPrismaEvent({ logger: input.logger, level, event }));
    }
    return client;
  }
}

export interface PrismaConnectionServiceOptions {
  guard: PrismaQueryGuard;
  logger: Logger;
  driverAdapter?: PrismaDriverAdapterFactory | undefined;
  clientFactory?: PrismaClientFactory | undefined;
}

/** The resources returned together to their process composition root. */
export class PrismaConnection {
  private closePromise: Promise<void> | undefined;

  private constructor(
    readonly client: PrismaClient,
    readonly pool: Pool,
    /** Builds a declared operator read's client; held by the stores owner only. */
    readonly operatorReads: OperatorReadMint | undefined,
  ) {}

  static create(input: {
    client: PrismaClient;
    pool: Pool;
    operatorReads?: OperatorReadMint;
  }): PrismaConnection {
    return new PrismaConnection(input.client, input.pool, input.operatorReads);
  }

  /** @internal Prefer PrismaShutdownService from composition code. */
  closeOnce(): Promise<void> {
    this.closePromise ??= (async () => {
      try {
        await this.client.$disconnect();
      } finally {
        await this.pool.end();
      }
    })();
    return this.closePromise;
  }
}

/** Explicit, side-effect-free-until-called Prisma/Postgres construction. */
export class PrismaConnectionService {
  private readonly guard: PrismaQueryGuard;
  private readonly driverAdapter: PrismaDriverAdapterFactory;
  private readonly clientFactory: PrismaClientFactory;
  private readonly logger: Logger;

  private constructor({
    guard,
    driverAdapter,
    clientFactory,
    logger,
  }: {
    guard: PrismaQueryGuard;
    driverAdapter: PrismaDriverAdapterFactory;
    clientFactory: PrismaClientFactory;
    logger: Logger;
  }) {
    this.guard = guard;
    this.driverAdapter = driverAdapter;
    this.clientFactory = clientFactory;
    this.logger = logger;
  }

  static create(options: PrismaConnectionServiceOptions): PrismaConnectionService {
    return new PrismaConnectionService({
      guard: options.guard,
      driverAdapter: options.driverAdapter ?? PrismaDriverAdapterService.create(),
      clientFactory: options.clientFactory ?? new GeneratedPrismaClientFactory(),
      logger: options.logger,
    });
  }

  connect(configuration: PrismaConfiguration): PrismaConnection {
    const { adapter, pool } = this.driverAdapter.create(configuration.databaseUrl);
    const client = this.clientFactory.create({
      adapter,
      log: configuration.log,
      logger: this.logger,
    });
    const guarded = guardedClient({ client, guard: this.guard });
    const logger = this.logger;
    const operatorReads: OperatorReadMint = ({ owner, handle }) =>
      guardedClient({ client, guard: OperatorReadGuard.create({ owner, handle, logger }) });

    return PrismaConnection.create({ client: guarded, pool, operatorReads });
  }
}

/** Routes every model operation and raw statement of one client through a guard. */
function guardedClient({
  client,
  guard,
}: {
  client: PrismaClient;
  guard: Pick<PrismaQueryGuard, "execute">;
}): PrismaClient {
  return client.$extends({
    query: {
      $allModels: {
        $allOperations({ model, operation, args, query }) {
          return guard.execute({ model, action: operation, args }, (guardedArgs) =>
            query(guardedArgs as typeof args),
          );
        },
      },
      $queryRaw({ args, query }) {
        return guard.execute({ action: "queryRaw", args }, (guardedArgs) =>
          query(guardedArgs as typeof args),
        );
      },
      $queryRawUnsafe({ args, query }) {
        return guard.execute({ action: "queryRaw", args }, (guardedArgs) =>
          query(guardedArgs as typeof args),
        );
      },
      $executeRaw({ args, query }) {
        return guard.execute({ action: "executeRaw", args }, (guardedArgs) =>
          query(guardedArgs as typeof args),
        );
      },
      $executeRawUnsafe({ args, query }) {
        return guard.execute({ action: "executeRaw", args }, (guardedArgs) =>
          query(guardedArgs as typeof args),
        );
      },
    },
  }) as unknown as PrismaClient;
}

export interface PrismaReadinessOptions {
  connection: PrismaConnection;
}

/** A guarded readiness probe; callers decide whether a failure stops boot. */
export class PrismaReadinessService {
  private constructor() {}

  static create(): PrismaReadinessService {
    return new PrismaReadinessService();
  }

  async check(options: PrismaReadinessOptions): Promise<void> {
    await options.connection.client.$queryRawUnsafe(
      `${
        skipTenantCheck({
          // A readiness probe asks whether the server answers; it reads no tenant's rows.
          SKIP_TENANT_CHECK: true,
        }).sql
      }SELECT 1 AS ready`,
    );
  }
}

/** Product-owned seed behavior; this package owns only its execution mechanics. */
export abstract class PrismaSeed {
  abstract run(client: PrismaClient): Promise<void>;
}

export class PrismaSeedService {
  private constructor() {}

  static create(): PrismaSeedService {
    return new PrismaSeedService();
  }

  run(input: { connection: PrismaConnection; seed: PrismaSeed }): Promise<void> {
    return input.seed.run(input.connection.client);
  }
}

/** Idempotent shutdown of the Prisma client followed by its explicit pg pool. */
export class PrismaShutdownService {
  private constructor() {}

  static create(): PrismaShutdownService {
    return new PrismaShutdownService();
  }

  shutdown(connection: PrismaConnection): Promise<void> {
    return connection.closeOnce();
  }
}
