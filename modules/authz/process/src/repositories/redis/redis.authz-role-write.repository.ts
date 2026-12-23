import type { RedisConnection } from "@langwatch/redis-client";
import { z } from "zod";

import { type AuthzRoleWrite, AuthzRoleWriteRepository } from "../authz-role-write.repository.ts";

const ROLE_WRITES_KEY_PREFIX = "authz:role-writes:";

const storedWriteSchema = z.object({
  kind: z.enum(["give", "swap", "edit"]),
  id: z.string(),
  occurredAtMs: z.number(),
});

export type AuthzRoleWriteRedis = Pick<RedisConnection, "hset" | "hgetall" | "hdel">;

/**
 * One hash per role, beside the queue its commands wait in, so a record lives as long as they do.
 * No expiry: a write that never lands counts at any age. Every failure reaches the caller.
 */
export class RedisAuthzRoleWriteRepository extends AuthzRoleWriteRepository {
  static create(options: { redis: AuthzRoleWriteRedis }): RedisAuthzRoleWriteRepository {
    return new RedisAuthzRoleWriteRepository(options.redis);
  }

  private constructor(private readonly redis: AuthzRoleWriteRedis) {
    super();
  }

  async record({ writes }: { writes: readonly AuthzRoleWrite[] }): Promise<void> {
    await Promise.all(
      writes.map(({ organizationId, roleId, kind, id, occurredAtMs }) => {
        const field = JSON.stringify({ kind, id, occurredAtMs });
        return this.redis.hset(keyOf({ organizationId, roleId }), field, "1");
      }),
    );
  }

  async findByRole(role: { organizationId: string; roleId: string }): Promise<AuthzRoleWrite[]> {
    const stored = await this.redis.hgetall(keyOf(role));
    return Object.keys(stored).map((field) => ({
      ...storedWriteSchema.parse(JSON.parse(field)),
      organizationId: role.organizationId,
      roleId: role.roleId,
    }));
  }

  async delete({ writes }: { writes: readonly AuthzRoleWrite[] }): Promise<void> {
    await Promise.all(
      writes.map(({ organizationId, roleId, kind, id, occurredAtMs }) => {
        const field = JSON.stringify({ kind, id, occurredAtMs });
        return this.redis.hdel(keyOf({ organizationId, roleId }), field);
      }),
    );
  }
}

function keyOf({ organizationId, roleId }: { organizationId: string; roleId: string }): string {
  return `${ROLE_WRITES_KEY_PREFIX}${organizationId}:${roleId}`;
}
