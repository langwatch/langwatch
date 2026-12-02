import type { Named } from "@langwatch/module";
import { z } from "zod";

/** `AuthzApi.getStanding` (ADR-210): one person in one organisation, or the organisation alone. */
const authzStandingInputSchemaDefinition = z
  .object({
    organizationId: z.string().min(1),
    userId: z.string().min(1).nullable(),
  })
  .strict();
export interface AuthzStandingInputSchema extends Named<
  typeof authzStandingInputSchemaDefinition
> {}
export const authzStandingInputSchema: AuthzStandingInputSchema =
  authzStandingInputSchemaDefinition;
export type AuthzStandingInput = z.infer<typeof authzStandingInputSchema>;

/**
 * `person`: not deactivated or erased, and not holding a disabled membership of the organisation
 * (true when no person was asked). `organization`: no members at all, or one enabled member who
 * stands; an organisation where nobody stands is suspended for credential creation.
 */
const authzStandingSchemaDefinition = z.object({ person: z.boolean(), organization: z.boolean() });
export interface AuthzStandingSchema extends Named<typeof authzStandingSchemaDefinition> {}
export const authzStandingSchema: AuthzStandingSchema = authzStandingSchemaDefinition;
export type AuthzStanding = Readonly<z.infer<typeof authzStandingSchema>>;
