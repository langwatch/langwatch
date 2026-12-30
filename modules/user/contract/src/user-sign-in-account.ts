import type { Named } from "@langwatch/module";
import { z } from "zod";

/** A sign-in method as a fixed code, never a provider's configured id. */
export const userSignInMethodSchema = z.enum([
  "password",
  "google",
  "github",
  "gitlab",
  "microsoft",
  "claude",
  "sso",
]);
export type UserSignInMethod = z.infer<typeof userSignInMethodSchema>;

/**
 * One account behind an address as a staff investigation reads it (ADR-202, ops functions):
 * ids, codes, flags and epoch-millisecond times. Never a name, an address or a credential.
 */
const userSignInAccountSchemaDefinition = z
  .object({
    userId: z.string(),
    createdAt: z.number().int().nonnegative(),
    lastSignInAt: z.number().int().nonnegative().nullable(),
    methods: z.array(userSignInMethodSchema),
    twoStepEnabled: z.boolean(),
    deactivated: z.boolean(),
  })
  .strict();
export interface UserSignInAccountSchema extends Named<typeof userSignInAccountSchemaDefinition> {}
export const userSignInAccountSchema: UserSignInAccountSchema = userSignInAccountSchemaDefinition;
export type UserSignInAccount = z.infer<typeof userSignInAccountSchema>;

/** Where a walk over accounts stands: the last change time (epoch ms) and id it read. */
const userEmailVerificationPositionSchemaDefinition = z
  .object({ updatedAt: z.number().int().nonnegative(), userId: z.string() })
  .strict();
export interface UserEmailVerificationPositionSchema extends Named<
  typeof userEmailVerificationPositionSchemaDefinition
> {}
export const userEmailVerificationPositionSchema: UserEmailVerificationPositionSchema =
  userEmailVerificationPositionSchemaDefinition;
export type UserEmailVerificationPosition = z.infer<typeof userEmailVerificationPositionSchema>;

/**
 * One active account's address confirmation as nurturing's sync reads it: an id, the flag, its
 * sign-in method codes and the row's last change (epoch ms). Never a name or an address.
 */
const userEmailVerificationSchemaDefinition = z
  .object({
    userId: z.string(),
    updatedAt: z.number().int().nonnegative(),
    emailVerified: z.boolean(),
    methods: z.array(userSignInMethodSchema),
  })
  .strict();
export interface UserEmailVerificationSchema extends Named<
  typeof userEmailVerificationSchemaDefinition
> {}
export const userEmailVerificationSchema: UserEmailVerificationSchema =
  userEmailVerificationSchemaDefinition;
export type UserEmailVerification = z.infer<typeof userEmailVerificationSchema>;

/** One page of that read: strictly after `after`, changed at or before `upTo` (epoch ms). */
const userEmailVerificationsInputSchemaDefinition = z
  .object({
    after: userEmailVerificationPositionSchema.optional(),
    upTo: z.number().int(),
    limit: z.number().int(),
    userIds: z.array(z.string()).readonly().optional(),
  })
  .strict();
export interface UserEmailVerificationsInputSchema extends Named<
  typeof userEmailVerificationsInputSchemaDefinition
> {}
export const userEmailVerificationsInputSchema: UserEmailVerificationsInputSchema =
  userEmailVerificationsInputSchemaDefinition;
export type UserEmailVerificationsInput = z.infer<typeof userEmailVerificationsInputSchema>;
