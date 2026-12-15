/**
 * The Ops door to the plus-address allowlist (ADR-221, decision 7): the operator signs one change,
 * the domains as stored, the reason, an issued moment and a one-use nonce with their passkey.
 * Spec: modules/ops/specs/plus-address-domain-signing.feature
 */
import {
  passkeyAssertionOptionsSchema,
  passkeyAssertionResponseSchema,
} from "@langwatch/auth-contract";
import { HandledError, remediation } from "@langwatch/handled-error";
import type { Named } from "@langwatch/module";
import { plusAddressDomainDecisionSchema } from "@langwatch/organization-contract";
import { z } from "zod";

/** Who asks: the door admitted a platform operator's own session, never an impersonated one. */
export type OpsPlusAddressDomainCaller = Readonly<{
  actor: Readonly<{ type: string; id?: string; impersonatorId?: string }>;
}>;

/** How long a signed change stays good after the server issued its moment. */
export const PLUS_ADDRESS_DOMAIN_DECISION_TTL_MS = 5 * 60 * 1000;

/** The ceremony, the moment the server issued it and the nonce the signed change sends back. */
const opsPlusAddressDomainCeremonySchemaDefinition = z
  .object({
    options: passkeyAssertionOptionsSchema,
    issuedAtMs: z.number().int().nonnegative(),
    nonce: z.string().min(1),
  })
  .strict();
export interface OpsPlusAddressDomainCeremonySchema extends Named<
  typeof opsPlusAddressDomainCeremonySchemaDefinition
> {}
export const opsPlusAddressDomainCeremonySchema: OpsPlusAddressDomainCeremonySchema =
  opsPlusAddressDomainCeremonySchemaDefinition;
export type OpsPlusAddressDomainCeremony = z.infer<typeof opsPlusAddressDomainCeremonySchema>;

/** The change as signed, with the moment and nonce the ceremony issued and the signature. */
const opsPlusAddressDomainSignedDecisionSchemaDefinition = z
  .object({
    ...plusAddressDomainDecisionSchema.shape,
    issuedAtMs: z.number().int().nonnegative(),
    nonce: z.string().min(1).max(200),
    assertion: passkeyAssertionResponseSchema,
  })
  .strict();
export interface OpsPlusAddressDomainSignedDecisionSchema extends Named<
  typeof opsPlusAddressDomainSignedDecisionSchemaDefinition
> {}
export const opsPlusAddressDomainSignedDecisionSchema: OpsPlusAddressDomainSignedDecisionSchema =
  opsPlusAddressDomainSignedDecisionSchemaDefinition;
export type OpsPlusAddressDomainSignedDecision = z.infer<
  typeof opsPlusAddressDomainSignedDecisionSchema
>;

/** The signature is older than five minutes from the moment the server issued. */
export class PlusAddressDomainDecisionExpiredError extends HandledError {
  declare readonly code: "plus_address_domain_decision_expired";

  constructor() {
    super("plus_address_domain_decision_expired", "This confirmation ran out. Sign again.", {
      httpStatus: 409,
      fault: "customer",
      ...remediation("plus_address_domain_decision_expired"),
    });
    this.name = "PlusAddressDomainDecisionExpiredError";
  }
}
