import type { Named } from "@langwatch/module";
/**
 * Overseer access: an organization's admins may look inside its personal projects (ADR-272).
 * LangWatch turns it on; an admin asks here
 * (modules/organization/specs/overseer-access-request.feature).
 */
import { z } from "zod";

/** The longest reason an admin may write. */
export const OVERSEER_ACCESS_REASON_MAX_LENGTH = 500;

/** Where an organization stands: on, asked for, or neither. */
const overseerAccessStatusSchemaDefinition = z.discriminatedUnion("status", [
  z.object({ status: z.literal("on") }),
  z.object({ status: z.literal("none") }),
  z.object({
    status: z.literal("requested"),
    /** Who asked, by name, else by email; null once their account is gone. */
    requestedBy: z.string().nullable(),
    /** Epoch milliseconds. */
    requestedAt: z.number(),
  }),
]);
export interface OverseerAccessStatusSchema extends Named<
  typeof overseerAccessStatusSchemaDefinition
> {}
export const overseerAccessStatusSchema: OverseerAccessStatusSchema =
  overseerAccessStatusSchemaDefinition;
export type OverseerAccessStatus = z.infer<typeof overseerAccessStatusSchema>;

const requestOverseerAccessInputSchemaDefinition = z.object({
  organizationId: z.string().min(1),
  reason: z.string().trim().min(1).max(OVERSEER_ACCESS_REASON_MAX_LENGTH).optional(),
});
export interface RequestOverseerAccessInputSchema extends Named<
  typeof requestOverseerAccessInputSchemaDefinition
> {}
export const requestOverseerAccessInputSchema: RequestOverseerAccessInputSchema =
  requestOverseerAccessInputSchemaDefinition;
export type RequestOverseerAccessInput = z.infer<typeof requestOverseerAccessInputSchema>;
