import type { Named } from "@langwatch/module";
import { z } from "zod";

/** A request's standing changed; an operator's overview refetches on this fact (§10 hints). */
export const STAFF_ACCESS_REQUEST_CHANGED_EVENT_TYPE = "lw.staff_access.request_changed" as const;

/** Ids and the step only, once per step and reader; the tenant is the operator who reads it. */
const staffAccessRequestChangedEventDataSchemaDefinition = z.object({
  requestId: z.string().min(1),
  change: z.enum(["requested", "withdrawn", "approved", "denied", "redeemed", "ended"]),
  occurredAt: z.number().int().nonnegative(),
});
export interface StaffAccessRequestChangedEventDataSchema extends Named<
  typeof staffAccessRequestChangedEventDataSchemaDefinition
> {}
export const staffAccessRequestChangedEventDataSchema: StaffAccessRequestChangedEventDataSchema =
  staffAccessRequestChangedEventDataSchemaDefinition;
export type StaffAccessRequestChangedEventData = z.infer<
  typeof staffAccessRequestChangedEventDataSchema
>;
