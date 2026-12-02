import type { Named } from "@langwatch/module";
import { z } from "zod";

/** `ApiKeyApi.revokeSystemManagedKey`: a platform-minted key, named with its organization. */
const revokeSystemManagedKeyInputSchemaDefinition = z
  .object({ apiKeyId: z.string().min(1), organizationId: z.string().min(1) })
  .strict();
export interface RevokeSystemManagedKeyInputSchema extends Named<
  typeof revokeSystemManagedKeyInputSchemaDefinition
> {}
export const revokeSystemManagedKeyInputSchema: RevokeSystemManagedKeyInputSchema =
  revokeSystemManagedKeyInputSchemaDefinition;
export type RevokeSystemManagedKeyInput = z.infer<typeof revokeSystemManagedKeyInputSchema>;
