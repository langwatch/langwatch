import type { Named } from "@langwatch/module";
import { z } from "zod";

/**
 * `ApiKeyApi.revokeForSuspension` (ADR-209): the suspended person, whose own keys die in every
 * organization, and the organizations only they belong to, whose every key dies too.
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
