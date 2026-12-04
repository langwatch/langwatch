import type { Named } from "@langwatch/module";
import { z } from "zod";

/**
 * `ApiKeyApi.revokeForSuspension` (ADR-209): the suspended person, whose own keys and the keys
 * descending from them (ADR-210 lineage) die in every organisation, and the organisations only
 * they belong to, whose every key dies too.
 */
const revokeForSuspensionInputSchemaDefinition = z
  .object({
    userId: z.string().min(1),
    organizationIds: z.array(z.string().min(1)).readonly(),
  })
  .strict();
export interface RevokeForSuspensionInputSchema extends Named<
  typeof revokeForSuspensionInputSchemaDefinition
> {}
export const revokeForSuspensionInputSchema: RevokeForSuspensionInputSchema =
  revokeForSuspensionInputSchemaDefinition;
export type RevokeForSuspensionInput = z.infer<typeof revokeForSuspensionInputSchema>;

/** How many live keys this call revoked; a rerun answers 0. */
export type SuspensionKeysRevoked = Readonly<{ revoked: number }>;

/** `ApiKeyApi.revokeLegacyProjectKeys` (ADR-209): the projects whose key dies, and the operator. */
const revokeLegacyProjectKeysInputSchemaDefinition = z
  .object({
    projectIds: z.array(z.string().min(1)).readonly(),
    actorUserId: z.string().min(1),
  })
  .strict();
export interface RevokeLegacyProjectKeysInputSchema extends Named<
  typeof revokeLegacyProjectKeysInputSchemaDefinition
> {}
export const revokeLegacyProjectKeysInputSchema: RevokeLegacyProjectKeysInputSchema =
  revokeLegacyProjectKeysInputSchemaDefinition;
export type RevokeLegacyProjectKeysInput = z.infer<typeof revokeLegacyProjectKeysInputSchema>;
