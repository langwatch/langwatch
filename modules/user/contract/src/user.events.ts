import { ledgerActorSchema } from "@langwatch/authorization";
import type { Named } from "@langwatch/module";
import { z } from "zod";

/** A user's lifecycle facts, which peers react to from their own side (§9). */
export const USER_LIFECYCLE_PIPELINE_NAME = "user_lifecycle" as const;
export const USER_AGGREGATE_TYPE = "user_account" as const;
export const USER_DEACTIVATED_EVENT_TYPE = "lw.user.deactivated" as const;
export const USER_REACTIVATED_EVENT_TYPE = "lw.user.reactivated" as const;
/** An account somebody registered for themselves; nurturing derives the signed_up milestone. */
export const USER_REGISTERED_EVENT_TYPE = "lw.user.registered" as const;
/** Every account, however it was minted: a sign-up, a directory or SCIM mint, a seed. */
export const USER_CREATED_EVENT_TYPE = "lw.user.created" as const;
/**
 * An account's address held confirmed: recorded when it is confirmed, restated best-effort when a
 * later proof finds it already confirmed. At most one per user within the outbox retention, so
 * a peer may see it again later; the restate also covers accounts confirmed before it existed.
 */
export const USER_EMAIL_VERIFIED_EVENT_TYPE = "lw.user.email_verified" as const;
/** An account erased on request; the row and its sign-in methods are gone. */
export const USER_ERASED_EVENT_TYPE = "lw.user.erased" as const;
export const USER_LIFECYCLE_EVENT_VERSION = "2026-10-01" as const;

/**
 * `tenantId` is the user's own id, as identity keys its user facts. `actor` is who made the
 * change; facts recorded before it existed have none.
 */
const userLifecycleEventDataSchemaDefinition = z.object({
  tenantId: z.string().min(1),
  userId: z.string().min(1),
  occurredAt: z.number().int().nonnegative(),
  actor: ledgerActorSchema.optional(),
});
export interface UserLifecycleEventDataSchema extends Named<
  typeof userLifecycleEventDataSchemaDefinition
> {}
export const userLifecycleEventDataSchema: UserLifecycleEventDataSchema =
  userLifecycleEventDataSchemaDefinition;
export type UserLifecycleEventData = z.infer<typeof userLifecycleEventDataSchema>;

/**
 * A registration also names the credential row it opened, so identity can state its
 * identifier against that row. Optional: facts recorded before 2026-10-06 carry none.
 */
const userRegisteredEventDataSchemaDefinition = z.object({
  ...userLifecycleEventDataSchema.shape,
  accountId: z.string().min(1).optional(),
  createdAtMs: z.number().int().nonnegative().optional(),
  email: z.string().min(1).optional(),
});
export interface UserRegisteredEventDataSchema extends Named<
  typeof userRegisteredEventDataSchemaDefinition
> {}
export const userRegisteredEventDataSchema: UserRegisteredEventDataSchema =
  userRegisteredEventDataSchemaDefinition;
export type UserRegisteredEventData = z.infer<typeof userRegisteredEventDataSchema>;

/** `backfilled` marks a fact the seed step recorded for an account older than the fact. */
const userCreatedEventDataSchemaDefinition = z.object({
  ...userLifecycleEventDataSchema.shape,
  backfilled: z.boolean().optional(),
});
export interface UserCreatedEventDataSchema extends Named<
  typeof userCreatedEventDataSchemaDefinition
> {}
export const userCreatedEventDataSchema: UserCreatedEventDataSchema =
  userCreatedEventDataSchemaDefinition;
export type UserCreatedEventData = z.infer<typeof userCreatedEventDataSchema>;

/**
 * `organizationIds` names the organisations whose seat the erasure took; sole-owned ones went
 * with it and are not named. Optional: facts recorded before 2026-10-09 carry none.
 * `fullSeatOrganizationIds` is the subset where the person held a full seat; absent on older facts.
 */
const userErasedEventDataSchemaDefinition = z.object({
  ...userLifecycleEventDataSchema.shape,
  organizationIds: z.array(z.string().min(1)).optional(),
  fullSeatOrganizationIds: z.array(z.string().min(1)).optional(),
});
export interface UserErasedEventDataSchema extends Named<
  typeof userErasedEventDataSchemaDefinition
> {}
export const userErasedEventDataSchema: UserErasedEventDataSchema =
  userErasedEventDataSchemaDefinition;
export type UserErasedEventData = z.infer<typeof userErasedEventDataSchema>;
