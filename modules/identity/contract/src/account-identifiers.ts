import type { Named } from "@langwatch/module";
/** The account's own sign-in addresses (D01).
 *  Spec: specs/identity/authentication-settings.feature */
import { z } from "zod";

import { identifierProviderSchema } from "./vocabulary.ts";

/** One row of the authentication settings page's address list. */
const accountIdentifierSchemaDefinition = z
  .object({
    identifierId: z.string(),
    /** The better-auth `Account` row this mirrors, where one exists. */
    accountId: z.string().nullable(),
    provider: identifierProviderSchema,
    /** The address, or the provider's own name for a federated identifier. */
    value: z.string().nullable(),
    isPrimary: z.boolean(),
    confirmed: z.boolean(),
    resendable: z.boolean(),
    removable: z.boolean(),
    /** The detach guard's refusal code; the words come from the presentation registry. */
    refusalCode: z.string().nullable(),
    demotesFirst: z.boolean(),
  })
  .strict();
export interface AccountIdentifierSchema extends Named<typeof accountIdentifierSchemaDefinition> {}
export const accountIdentifierSchema: AccountIdentifierSchema = accountIdentifierSchemaDefinition;
export type AccountIdentifier = z.infer<typeof accountIdentifierSchema>;

/** RFC 7636 §4.2: the S256 challenge, base64url of a SHA-256 digest (43 characters, no padding). */
export const identifierCodeChallengeSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

const emailIdentifierAddedSchemaDefinition = z.object({ identifierId: z.string() }).strict();
export interface EmailIdentifierAddedSchema extends Named<
  typeof emailIdentifierAddedSchemaDefinition
> {}
export const emailIdentifierAddedSchema: EmailIdentifierAddedSchema =
  emailIdentifierAddedSchemaDefinition;
export type EmailIdentifierAdded = z.infer<typeof emailIdentifierAddedSchema>;

/** When each sign-in method last minted a session, and the newest second-factor sign-in. */
const methodsLastUsedSchemaDefinition = z
  .object({
    byIdentifier: z.record(z.string(), z.string()),
    secondFactorAt: z.string().nullable(),
  })
  .strict();
export interface MethodsLastUsedSchema extends Named<typeof methodsLastUsedSchemaDefinition> {}
export const methodsLastUsedSchema: MethodsLastUsedSchema = methodsLastUsedSchemaDefinition;
export type MethodsLastUsed = z.infer<typeof methodsLastUsedSchema>;

/**
 * The one way in a proof that adopted an account vouches for (ADR-220 decision 6): the password a
 * reset set, or the link a single sign-on came through, by better-auth's provider and account id.
 */
const adoptionKeepSchemaDefinition = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("password") }).strict(),
  z
    .object({
      kind: z.literal("link"),
      providerId: z.string().min(1),
      providerAccountId: z.string().min(1),
    })
    .strict(),
]);
export interface AdoptionKeepSchema extends Named<typeof adoptionKeepSchemaDefinition> {}
export const adoptionKeepSchema: AdoptionKeepSchema = adoptionKeepSchemaDefinition;
export type AdoptionKeep = z.infer<typeof adoptionKeepSchema>;

/** A retirement after a proof's adoption: whose, the way the proof keeps, what it removed. */
const retireWaysInAfterAdoptionInputSchemaDefinition = z.object({
  userId: z.string().min(1),
  keep: adoptionKeepSchema,
  removedAccountIds: z.array(z.string()).readonly().optional(),
});
export interface RetireWaysInAfterAdoptionInputSchema extends Named<
  typeof retireWaysInAfterAdoptionInputSchemaDefinition
> {}
export const retireWaysInAfterAdoptionInputSchema: RetireWaysInAfterAdoptionInputSchema =
  retireWaysInAfterAdoptionInputSchemaDefinition;
export type RetireWaysInAfterAdoptionInput = z.infer<typeof retireWaysInAfterAdoptionInputSchema>;

/** The last step of an adoption: whose address, and the address the proof proved. */
const verifyProvedAddressInputSchemaDefinition = z.object({
  userId: z.string().min(1),
  provedAddress: z.string().min(1),
});
export interface VerifyProvedAddressInputSchema extends Named<
  typeof verifyProvedAddressInputSchemaDefinition
> {}
export const verifyProvedAddressInputSchema: VerifyProvedAddressInputSchema =
  verifyProvedAddressInputSchemaDefinition;
export type VerifyProvedAddressInput = z.infer<typeof verifyProvedAddressInputSchema>;

/**
 * What it did: how many ways in it detached, and whether none the adoption removed is left live.
 * Only after a complete retirement does the caller verify the address and confirm the account.
 */
const adoptionRetirementSchemaDefinition = z.object({
  retired: z.number().int().nonnegative(),
  complete: z.boolean(),
});
export interface AdoptionRetirementSchema extends Named<
  typeof adoptionRetirementSchemaDefinition
> {}
export const adoptionRetirementSchema: AdoptionRetirementSchema =
  adoptionRetirementSchemaDefinition;
export type AdoptionRetirement = z.infer<typeof adoptionRetirementSchema>;
