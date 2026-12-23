import type { AuthzRepositories } from "../authz.repositories.ts";
import { PostgresAuthzRepositories } from "../prisma/prisma.authz.repositories.ts";
import {
  type AuthzEpochRedis,
  RedisAuthzEpochRepository,
} from "../redis/redis.authz-epoch.repository.ts";
import { RedisAuthzLineageEpochRepository } from "../redis/redis.authz-lineage-epoch.repository.ts";
import {
  type AuthzRoleWriteRedis,
  RedisAuthzRoleWriteRepository,
} from "../redis/redis.authz-role-write.repository.ts";
import {
  type AuthzSessionVersionRedis,
  RedisAuthzSessionVersionRepository,
} from "../redis/redis.authz-session-version.repository.ts";

/**
 * Authz's live stores: grants facts in Postgres; the permission-cache epoch, the session versions
 * and the role writes on their way in Redis. A process with no Redis refuses at boot naming this
 * module, as it did when the module read Redis itself.
 */
export class LiveAuthzRepositories {
  static readonly requires = ["prisma", "redis"] as const;

  static create({
    prisma,
    redis,
  }: Readonly<{
    prisma: Parameters<typeof PostgresAuthzRepositories.create>[0]["prisma"];
    redis: AuthzEpochRedis & AuthzRoleWriteRedis & AuthzSessionVersionRedis;
  }>): AuthzRepositories {
    return {
      ...PostgresAuthzRepositories.create({ prisma }),
      epoch: RedisAuthzEpochRepository.create({ redis }),
      lineageEpochs: RedisAuthzLineageEpochRepository.create({ redis }),
      roleWrites: RedisAuthzRoleWriteRepository.create({ redis }),
      sessionVersions: RedisAuthzSessionVersionRepository.create({ redis }),
    };
  }
}
